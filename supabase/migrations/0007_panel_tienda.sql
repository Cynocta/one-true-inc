-- =====================================================================
-- One True · Panel: pedidos de la tienda, despacho, inventario y alertas
-- Va después de 0006_panel.sql. Se puede correr varias veces.
-- Toda función valida sesión y rol con onetrue.require_staff (docs/panel-seguridad.md).
--
--   admin_shop_orders(...)            lista con filtros (ops+)
--   admin_shop_order(id)              detalle con datos del comprador (ops+, queda en bitácora)
--   admin_shop_fulfill(...)           preparar / enviar (transportadora + guía) / entregar / devolver (ops+)
--   admin_order_resolve(id, nota)     cerrar una revisión (admin+)
--   admin_shop_export()               todos los pedidos pagados para Excel (admin+, queda en bitácora)
--   admin_inventory()                 stock por talla, reservado, vendido, preventa (readonly+)
--   admin_inventory_set(...)          fijar stock o cupo de preventa (ops+ stock, admin+ preventa)
--   admin_alerts(abiertas) / admin_alert_resolve(id)   alertas de ops_events (admin+)
-- =====================================================================
set search_path = onetrue, public;

alter table orders add column if not exists fulfillment_note text;
alter table ops_events add column if not exists resolved_by uuid;

-- Resumen de una orden de tienda para listas (sin documento ni teléfono)
create or replace function onetrue.shop_order_row(o orders) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', o.id, 'number', o.number, 'created_at', o.created_at, 'paid_at', o.paid_at,
    'status', case when o.status = 'pending' and o.expires_at <= now() then 'expired' else o.status end,
    'fulfillment', o.fulfillment, 'total_cop', o.total_cop, 'shipping_method', o.shipping_method,
    'buyer', o.buyer ->> 'name', 'city', o.ship_to ->> 'city',
    'needs_review', o.needs_review, 'review_reason', o.review_reason, 'tracking', o.tracking,
    'units', (select coalesce(sum(qty), 0) from order_items where order_id = o.id),
    'items', (select string_agg(coalesce(v.size, '') || ' ×' || oi.qty, ', ' order by v.sku)
              from order_items oi join product_variants v on v.id = oi.variant_id where oi.order_id = o.id),
    'payment', (select jsonb_build_object('status', p.status, 'method', p.method) from payments p
                where p.order_id = o.id order by p.updated_at desc limit 1)
  )
$$;

-- ---------------------------------------------------------------------
-- Lista. p_filter: despachar | enviados | revision | pendientes | todos
-- ---------------------------------------------------------------------
create or replace function public.admin_shop_orders(p_session text, p_filter text default 'despachar', p_search text default null, p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare v_q text := nullif(trim(p_search), '');
begin
  perform require_staff(p_session, 'ops');
  return jsonb_build_object(
    'counts', (select jsonb_build_object(
        'despachar', count(*) filter (where status = 'paid' and fulfillment in ('unfulfilled', 'preparing')),
        'revision', count(*) filter (where needs_review),
        'pendientes', count(*) filter (where status = 'pending' and expires_at > now()))
      from orders where kind = 'shop'),
    'rows', coalesce((
      select jsonb_agg(shop_order_row(o) order by o.created_at desc)
      from (
        select * from orders o
        where o.kind = 'shop'
          and case coalesce(p_filter, 'despachar')
                when 'despachar' then o.status = 'paid' and o.fulfillment in ('unfulfilled', 'preparing')
                when 'enviados'  then o.fulfillment in ('shipped', 'delivered', 'returned')
                when 'revision'  then o.needs_review
                when 'pendientes' then o.status = 'pending'
                else o.status in ('paid', 'pending', 'refunded') end
          and (v_q is null or o.number ilike '%' || v_q || '%' or (o.buyer ->> 'name') ilike '%' || v_q || '%'
               or (o.buyer ->> 'email') ilike '%' || v_q || '%' or o.tracking ilike '%' || v_q || '%')
        order by o.created_at desc
        limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
      ) o), '[]'::jsonb)
  );
end $$;

-- ---------------------------------------------------------------------
-- Detalle (con datos personales: queda en la bitácora quién lo abrió)
-- ---------------------------------------------------------------------
create or replace function public.admin_shop_order(p_session text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare
  st staff%rowtype;
  o  orders%rowtype;
begin
  st := require_staff(p_session, 'ops');
  select * into o from orders where id = p_id and kind = 'shop';
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  perform audit(st.user_id, 'order.view', 'order', o.id);
  return shop_order_row(o) || jsonb_build_object(
    'buyer_detail', o.buyer, 'ship_to', o.ship_to, 'shipping_cop', o.shipping_cop, 'subtotal_cop', o.subtotal_cop,
    'carrier', o.carrier, 'shipped_at', o.shipped_at, 'delivered_at', o.delivered_at, 'fulfillment_note', o.fulfillment_note,
    'lines', (select jsonb_agg(jsonb_build_object('sku', v.sku, 'size', v.size, 'product', p.code, 'qty', oi.qty, 'unit_price_cop', oi.unit_price_cop) order by v.sku)
              from order_items oi join product_variants v on v.id = oi.variant_id join products p on p.id = v.product_id where oi.order_id = o.id),
    'payments', (select jsonb_agg(jsonb_build_object('tx', provider_ref, 'reference', reference, 'status', status, 'method', method, 'amount_cop', amount_cop, 'at', updated_at) order by created_at)
                 from payments where order_id = o.id),
    'history', (select jsonb_agg(jsonb_build_object('at', a.at, 'action', a.action, 'by', s.name, 'data', a.data) order by a.at desc)
                from audit_log a left join staff s on s.user_id = a.staff_id
                where a.entity = 'order' and a.entity_id = o.id and a.action <> 'order.view')
  );
end $$;

-- ---------------------------------------------------------------------
-- Despacho: unfulfilled → preparing → shipped (transportadora + guía) → delivered; returned desde shipped/delivered
-- ---------------------------------------------------------------------
create or replace function public.admin_shop_fulfill(p_session text, p_id uuid, p_status text, p_carrier text default null, p_tracking text default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare
  st staff%rowtype;
  o  orders%rowtype;
begin
  st := require_staff(p_session, 'ops');
  select * into o from orders where id = p_id and kind = 'shop' for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if o.status <> 'paid' then raise exception 'not_paid' using errcode = 'P0001'; end if;
  if o.needs_review and p_status in ('shipped', 'delivered') then raise exception 'in_review' using errcode = 'P0001'; end if;
  if not (
       (p_status = 'preparing' and o.fulfillment = 'unfulfilled')
    or (p_status = 'shipped'   and o.fulfillment in ('unfulfilled', 'preparing'))
    or (p_status = 'delivered' and o.fulfillment = 'shipped')
    or (p_status = 'returned'  and o.fulfillment in ('shipped', 'delivered'))
    or (p_status = 'unfulfilled' and o.fulfillment = 'preparing')
  ) then
    raise exception 'transition' using errcode = 'P0001';
  end if;
  if p_status = 'shipped' and (char_length(trim(coalesce(p_carrier, ''))) < 2 or char_length(trim(coalesce(p_tracking, ''))) < 3) then
    raise exception 'tracking' using errcode = 'P0001';
  end if;

  update orders set
    fulfillment = p_status,
    carrier = case when p_status = 'shipped' then left(trim(p_carrier), 60) else carrier end,
    tracking = case when p_status = 'shipped' then left(trim(p_tracking), 80) else tracking end,
    shipped_at = case when p_status = 'shipped' then now() else shipped_at end,
    delivered_at = case when p_status = 'delivered' then now() else delivered_at end,
    fulfillment_note = coalesce(left(nullif(trim(p_note), ''), 500), fulfillment_note)
  where id = o.id;
  perform audit(st.user_id, 'order.fulfillment', 'order', o.id,
                jsonb_strip_nulls(jsonb_build_object('from', o.fulfillment, 'to', p_status, 'carrier', p_carrier, 'tracking', p_tracking, 'note', nullif(trim(p_note), ''))));
  return jsonb_build_object('id', o.id, 'number', o.number, 'fulfillment', p_status);
end $$;

-- Cerrar una revisión (monto distinto, pago tardío, cobro doble…) con una nota de qué se hizo
create or replace function public.admin_order_resolve(p_session text, p_id uuid, p_note text)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare
  st staff%rowtype;
  o  orders%rowtype;
begin
  st := require_staff(p_session, 'admin');
  if char_length(trim(coalesce(p_note, ''))) < 5 then raise exception 'note' using errcode = 'P0001'; end if;
  select * into o from orders where id = p_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if not o.needs_review then raise exception 'not_in_review' using errcode = 'P0001'; end if;
  update orders set needs_review = false where id = o.id;
  perform audit(st.user_id, 'order.review_resolved', 'order', o.id, jsonb_build_object('reason', o.review_reason, 'note', left(trim(p_note), 500)));
  return jsonb_build_object('id', o.id, 'number', o.number);
end $$;

-- Exportar (Excel/CSV): pedidos pagados de la tienda con lo necesario para despachar y liquidar
create or replace function public.admin_shop_export(p_session text)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare st staff%rowtype;
begin
  st := require_staff(p_session, 'admin');
  perform audit(st.user_id, 'order.export', 'order', null, jsonb_build_object('kind', 'shop'));
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'pedido', o.number, 'pagado', o.paid_at, 'comprador', o.buyer ->> 'name', 'correo', o.buyer ->> 'email',
      'celular', o.buyer ->> 'phone', 'ciudad', o.ship_to ->> 'city', 'departamento', o.ship_to ->> 'department',
      'direccion', concat_ws(' · ', o.ship_to ->> 'address', o.ship_to ->> 'details'),
      'productos', (select string_agg(v.sku || ' ×' || oi.qty, ', ') from order_items oi join product_variants v on v.id = oi.variant_id where oi.order_id = o.id),
      'subtotal', o.subtotal_cop, 'envio', o.shipping_cop, 'total', o.total_cop,
      'medio', (select p.method from payments p where p.order_id = o.id and p.status = 'approved' limit 1),
      'despacho', o.fulfillment, 'transportadora', o.carrier, 'guia', o.tracking) order by o.paid_at)
    from orders o where o.kind = 'shop' and o.status in ('paid', 'refunded')), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- Inventario de la tienda
-- ---------------------------------------------------------------------
create or replace function public.admin_inventory(p_session text)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
begin
  perform require_staff(p_session, 'readonly');
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'code', p.code, 'name', p.name ->> 'es', 'sale_mode', p.sale_mode, 'active', p.active,
      'preorder_limit', p.preorder_limit, 'preorder_taken', preorder_taken(p.id),
      'variants', (select jsonb_agg(jsonb_build_object(
          'sku', v.sku, 'size', v.size, 'color', v.color, 'price_cop', v.price_cop, 'stock', v.stock,
          'reserved', variant_reserved(v.id),
          'sold', (select coalesce(sum(oi.qty), 0) from order_items oi join orders o on o.id = oi.order_id where oi.variant_id = v.id and o.status = 'paid'))
        order by array_position(array['XS','S','M','L','XL','XXL','XXXL'], v.size), v.sku)
        from product_variants v where v.product_id = p.id)
    ) order by p.code)
    from products p where p.kind = 'merch'), '[]'::jsonb);
end $$;

-- p_stock: unidades físicas que hay (null = sin control de stock). p_preorder_limit: cupo de preventa (admin+).
create or replace function public.admin_inventory_set(p_session text, p_sku text, p_stock int default null, p_clear_stock boolean default false, p_preorder_limit int default null)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare
  st staff%rowtype;
  v  product_variants%rowtype;
  p  products%rowtype;
begin
  st := require_staff(p_session, 'ops');
  select * into v from product_variants where sku = p_sku for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  select * into p from products where id = v.product_id for update;

  if p_stock is not null or p_clear_stock then
    if p_stock is not null and (p_stock < 0 or p_stock > 100000) then raise exception 'stock' using errcode = 'P0001'; end if;
    update product_variants set stock = case when p_clear_stock then null else p_stock end where id = v.id;
    perform audit(st.user_id, 'inventory.stock', 'variant', v.id, jsonb_build_object('sku', v.sku, 'from', v.stock, 'to', case when p_clear_stock then null else p_stock end));
  end if;
  if p_preorder_limit is not null then
    if role_rank(st.role) < role_rank('admin') then raise exception 'forbidden' using errcode = 'P0001'; end if;
    if p_preorder_limit < preorder_taken(p.id) then raise exception 'below_taken' using errcode = 'P0001'; end if;
    update products set preorder_limit = p_preorder_limit where id = p.id;
    perform audit(st.user_id, 'inventory.preorder_limit', 'product', p.id, jsonb_build_object('code', p.code, 'from', p.preorder_limit, 'to', p_preorder_limit));
  end if;
  return jsonb_build_object('sku', v.sku);
end $$;

-- ---------------------------------------------------------------------
-- Alertas (las mismas de Telegram)
-- ---------------------------------------------------------------------
create or replace function public.admin_alerts(p_session text, p_open_only boolean default true)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
begin
  perform require_staff(p_session, 'admin');
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', e.id, 'code', e.code, 'level', e.level, 'title', e.title, 'message', e.message, 'count', e.count,
      'first_at', e.first_at, 'last_at', e.last_at, 'resolved_at', e.resolved_at, 'order', o.number, 'order_id', e.order_id)
      order by (e.resolved_at is null) desc, case e.level when 'critical' then 0 when 'warning' then 1 else 2 end, e.last_at desc)
    from (select * from ops_events where (not coalesce(p_open_only, true) or resolved_at is null) and level <> 'info'
          order by last_at desc limit 200) e
    left join orders o on o.id = e.order_id), '[]'::jsonb);
end $$;

create or replace function public.admin_alert_resolve(p_session text, p_id bigint)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare st staff%rowtype;
begin
  st := require_staff(p_session, 'admin');
  update ops_events set resolved_at = now(), resolved_by = st.user_id where id = p_id and resolved_at is null;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  perform audit(st.user_id, 'alert.resolved', 'ops_event', null, jsonb_build_object('id', p_id));
  return jsonb_build_object('id', p_id);
end $$;

-- ---------- Permisos ----------
revoke all on function onetrue.shop_order_row(orders) from public;
do $$
declare f text;
begin
  foreach f in array array[
    'public.admin_shop_orders(text, text, text, int, int)', 'public.admin_shop_order(text, uuid)',
    'public.admin_shop_fulfill(text, uuid, text, text, text, text)', 'public.admin_order_resolve(text, uuid, text)',
    'public.admin_shop_export(text)', 'public.admin_inventory(text)',
    'public.admin_inventory_set(text, text, int, boolean, int)',
    'public.admin_alerts(text, boolean)', 'public.admin_alert_resolve(text, bigint)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
