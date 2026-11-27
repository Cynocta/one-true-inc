-- =====================================================================
-- One True · Tienda en línea (etapa 1 del plan de pagos, docs/plan-pagos-wompi.md)
-- Va después de 0002_ordenes.sql. Se puede correr varias veces.
--
-- Tienda y boletería comparten `orders`, `payments` y el panel: `orders.kind` las separa
-- (la participación de Cynocta excluye solo las boletas). El pedido de la tienda guarda
-- envío y despacho; el stock se reserva mientras el pedido está pendiente de pago.
--
--   shop_catalog()               productos, tallas, precio, disponibles, preventa y envíos
--   shop_create_order(...)       valida, calcula precio y envío, reserva stock y crea el pedido
--   checkout_get_order(id)       (actualizada) sirve para tienda y boletería
--
-- Errores nuevos (los traduce el Worker): items, sku, out_of_stock, preorder_full, shipping, address.
-- Stock: `product_variants.stock` = unidades físicas disponibles. Un pedido pendiente las
-- reserva; al confirmarse el pago (etapa 3, confirm_payment) se descuentan de `stock`.
-- =====================================================================
set search_path = onetrue, public;

-- ---------- Pedidos de tienda en la misma tabla ----------
alter table orders add column if not exists kind text not null default 'tickets';
do $$ begin
  alter table orders add constraint orders_kind_check check (kind in ('tickets', 'shop'));
exception when duplicate_object then null; end $$;
alter table orders alter column event_id drop not null;
do $$ begin
  alter table orders add constraint orders_event_required check (kind = 'shop' or event_id is not null);
exception when duplicate_object then null; end $$;

alter table orders add column if not exists shipping_method text;
alter table orders add column if not exists shipping_cop int not null default 0;
alter table orders add column if not exists ship_to jsonb;               -- nombre, celular, dirección, ciudad, departamento
alter table orders add column if not exists fulfillment text;            -- solo tienda
do $$ begin
  alter table orders add constraint orders_fulfillment_check
    check (fulfillment is null or fulfillment in ('unfulfilled', 'preparing', 'shipped', 'delivered', 'returned'));
exception when duplicate_object then null; end $$;
alter table orders add column if not exists carrier text;
alter table orders add column if not exists tracking text;
alter table orders add column if not exists shipped_at timestamptz;
alter table orders add column if not exists delivered_at timestamptz;
create index if not exists orders_kind_status on orders (kind, status, created_at desc);
create index if not exists order_items_variant on order_items (variant_id);

-- ---------- Preventa ----------
alter table products add column if not exists preorder_limit int check (preorder_limit is null or preorder_limit >= 0);
alter table products add column if not exists preorder_note l10n;      -- "Entrega estimada: …"

-- ---------- Métodos de envío ----------
create table if not exists shipping_methods (
  code          text primary key,
  name          l10n not null,
  note          l10n,
  price_cop     int not null check (price_cop >= 0),
  free_over_cop int,                            -- envío gratis desde este subtotal (null = nunca)
  needs_address boolean not null default true,  -- false = recoger
  active        boolean not null default true,
  sort          int not null default 0
);
alter table shipping_methods enable row level security;

-- Unidades de una variante reservadas por pedidos pendientes vivos.
create or replace function onetrue.variant_reserved(p_variant uuid, p_except uuid default null)
returns int language sql stable as $$
  select coalesce(sum(oi.qty), 0)::int
  from order_items oi join orders o on o.id = oi.order_id
  where oi.variant_id = p_variant and o.status = 'pending' and o.expires_at > now()
    and o.id is distinct from p_except
$$;

-- Unidades de un producto en preventa ya comprometidas (pagadas + reservas vivas).
create or replace function onetrue.preorder_taken(p_product uuid)
returns int language sql stable as $$
  select coalesce(sum(oi.qty), 0)::int
  from order_items oi
  join orders o on o.id = oi.order_id
  join product_variants v on v.id = oi.variant_id
  where v.product_id = p_product
    and (o.status = 'paid' or (o.status = 'pending' and o.expires_at > now()))
$$;

-- Comprador: misma regla para tienda y boletería. Lanza 'consent' o 'buyer'.
create or replace function onetrue.check_buyer(p_buyer jsonb)
returns void language plpgsql immutable as $$
declare
  v_email text := lower(trim(p_buyer ->> 'email'));
  v_name  text := regexp_replace(trim(coalesce(p_buyer ->> 'name', '')), '\s+', ' ', 'g');
begin
  if (p_buyer ->> 'consent')::boolean is not true or (p_buyer ->> 'terms')::boolean is not true then
    raise exception 'consent' using errcode = 'P0001';
  end if;
  if v_email is null or char_length(v_email) > 254 or v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$'
     or char_length(v_name) not between 3 and 80 or array_length(string_to_array(v_name, ' '), 1) < 2
     or coalesce(p_buyer ->> 'phone', '') !~ '^\+573[0-9]{9}$'
     or coalesce(p_buyer ->> 'doc_type', '') not in ('CC', 'CE', 'PA', 'TI', 'NIT')
     or coalesce(p_buyer ->> 'doc', '') !~ '^[0-9A-Za-z]{5,12}$' then
    raise exception 'buyer' using errcode = 'P0001';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Catálogo vivo: lo que la página necesita para precio, tallas agotadas y envío.
-- ---------------------------------------------------------------------
create or replace function public.shop_catalog()
returns jsonb
language sql
stable
security definer
set search_path = onetrue, public
as $$
  select jsonb_build_object(
    'products', coalesce((
      select jsonb_agg(jsonb_build_object(
        'code', p.code,
        'sale_mode', p.sale_mode,
        'preorder_left', case when p.sale_mode = 'preorder' and p.preorder_limit is not null
                              then greatest(p.preorder_limit - preorder_taken(p.id), 0) end,
        'variants', (
          select jsonb_agg(jsonb_build_object(
            'sku', v.sku, 'size', v.size, 'color', v.color,
            'price_cop', v.price_cop, 'compare_at_cop', v.compare_at_cop, 'max', v.max_per_order,
            'available', case when v.stock is null then null else greatest(v.stock - variant_reserved(v.id), 0) end
          ) order by array_position(array['XS','S','M','L','XL','XXL','XXXL'], v.size), v.sku)
          from product_variants v where v.product_id = p.id)
      ) order by p.featured desc, p.code)
      from products p where p.kind = 'merch' and p.active), '[]'::jsonb),
    'shipping', coalesce((
      select jsonb_agg(jsonb_build_object(
        'code', m.code, 'name', m.name, 'note', m.note, 'price_cop', m.price_cop,
        'free_over_cop', m.free_over_cop, 'needs_address', m.needs_address) order by m.sort)
      from shipping_methods m where m.active), '[]'::jsonb),
    'hold_minutes', 15
  )
$$;

-- ---------------------------------------------------------------------
-- Crear el pedido de la tienda. Todo o nada.
--   p_items    [{"sku": "CT2A2026-NEG-M", "qty": 1}, ...]
--   p_buyer    {"name","email","phone","doc_type","doc","consent","terms","news"}
--   p_shipping {"method","address","details","city","department"}
--   p_replace  pedido anterior del mismo navegador: se cancela y libera su stock
-- ---------------------------------------------------------------------
create or replace function public.shop_create_order(
  p_items    jsonb,
  p_buyer    jsonb,
  p_shipping jsonb,
  p_replace  uuid default null,
  p_utm      jsonb default null,
  p_ip_hash  text default null
)
returns jsonb
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare
  c_hold    constant interval := interval '15 minutes';
  c_ip_max  constant int := 5;
  c_units_max constant int := 20;
  v_order   uuid;
  v_number  text;
  v_customer uuid;
  v_subtotal int := 0;
  v_units   int := 0;
  v_method  shipping_methods%rowtype;
  v_ship    int;
  v_ship_to jsonb;
  v_email   text := lower(trim(p_buyer ->> 'email'));
  v_name    text := regexp_replace(trim(coalesce(p_buyer ->> 'name', '')), '\s+', ' ', 'g');
  it        record;
  v         product_variants%rowtype;
  p         products%rowtype;
begin
  perform check_buyer(p_buyer);

  if p_ip_hash is not null and (
       select count(*) from orders
       where ip_hash = p_ip_hash and status = 'pending' and expires_at > now()
         and created_at > now() - interval '10 minutes'
         and id is distinct from p_replace) >= c_ip_max then
    raise exception 'rate' using errcode = 'P0001';
  end if;

  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 10 then
    raise exception 'items' using errcode = 'P0001';
  end if;

  -- Envío
  select * into v_method from shipping_methods where code = p_shipping ->> 'method' and active;
  if not found then raise exception 'shipping' using errcode = 'P0001'; end if;
  if v_method.needs_address then
    v_ship_to := jsonb_build_object(
      'address',    nullif(trim(p_shipping ->> 'address'), ''),
      'details',    nullif(trim(p_shipping ->> 'details'), ''),
      'city',       nullif(trim(p_shipping ->> 'city'), ''),
      'department', nullif(trim(p_shipping ->> 'department'), ''));
    if char_length(coalesce(v_ship_to ->> 'address', '')) not between 5 and 120
       or char_length(coalesce(v_ship_to ->> 'details', '')) > 120
       or char_length(coalesce(v_ship_to ->> 'city', '')) not between 2 and 60
       or char_length(coalesce(v_ship_to ->> 'department', '')) not between 2 and 60 then
      raise exception 'address' using errcode = 'P0001';
    end if;
  end if;

  -- El pedido anterior del mismo comprador se cancela antes de contar el stock
  if p_replace is not null then
    update orders set status = 'cancelled' where id = p_replace and status = 'pending' and kind = 'shop';
  end if;

  insert into customers (email, full_name, phone, doc_type, doc_number, marketing_opt_in, privacy_accepted_at)
  values (v_email, v_name, p_buyer ->> 'phone', p_buyer ->> 'doc_type', p_buyer ->> 'doc',
          coalesce((p_buyer ->> 'news')::boolean, false), now())
  on conflict (email) do update set privacy_accepted_at = now(),
    marketing_opt_in = customers.marketing_opt_in or excluded.marketing_opt_in
  returning id into v_customer;

  loop
    v_number := 'OT-' || to_char(now() at time zone 'America/Bogota', 'YYYY') || '-' || lpad((floor(random() * 1000000))::int::text, 6, '0');
    exit when not exists (select 1 from orders where number = v_number);
  end loop;

  insert into orders (number, kind, event_id, customer_id, status, channel, utm, subtotal_cop, fees_cop, total_cop,
                      expires_at, buyer, ip_hash, shipping_method, ship_to, fulfillment)
  values (v_number, 'shop', null, v_customer, 'pending', 'web', p_utm, 0, 0, 0, now() + c_hold,
          jsonb_build_object('name', v_name, 'email', v_email, 'phone', p_buyer ->> 'phone',
                             'doc_type', p_buyer ->> 'doc_type', 'doc', p_buyer ->> 'doc'),
          p_ip_hash, v_method.code, v_ship_to, 'unfulfilled')
  returning id into v_order;

  -- Líneas: se agrupan por SKU y se bloquean en orden fijo (dos compras de la misma talla
  -- se atienden una detrás de otra; el orden evita bloqueos cruzados)
  for it in
    select x.sku, sum(x.qty)::int as qty
    from jsonb_to_recordset(p_items) as x(sku text, qty int)
    group by x.sku
    order by x.sku
  loop
    if it.sku is null or it.qty is null or it.qty < 1 then raise exception 'items' using errcode = 'P0001'; end if;
    select * into v from product_variants where sku = it.sku for update;
    if not found then raise exception 'sku' using errcode = 'P0001'; end if;
    select * into p from products where id = v.product_id and kind = 'merch' and active for update;
    if not found then raise exception 'sku' using errcode = 'P0001'; end if;
    if it.qty > v.max_per_order then raise exception 'max' using errcode = 'P0001'; end if;

    if v.stock is not null and v.stock - variant_reserved(v.id, v_order) < it.qty then
      raise exception 'out_of_stock' using errcode = 'P0001', detail = it.sku;
    end if;
    if p.sale_mode = 'preorder' and p.preorder_limit is not null
       and p.preorder_limit - preorder_taken(p.id) < it.qty then
      raise exception 'preorder_full' using errcode = 'P0001', detail = it.sku;
    end if;

    insert into order_items (order_id, variant_id, qty, unit_price_cop) values (v_order, v.id, it.qty, v.price_cop);
    v_subtotal := v_subtotal + v.price_cop * it.qty;
    v_units := v_units + it.qty;
  end loop;
  if v_units > c_units_max then raise exception 'max' using errcode = 'P0001'; end if;

  v_ship := case when v_method.free_over_cop is not null and v_subtotal >= v_method.free_over_cop then 0 else v_method.price_cop end;

  -- Comisión de la pasarela: por decidir (docs/plan-pagos-wompi.md, decisiones abiertas). Hoy 0.
  update orders set subtotal_cop = v_subtotal, shipping_cop = v_ship, fees_cop = 0, total_cop = v_subtotal + v_ship
  where id = v_order;

  return public.checkout_get_order(v_order);
end $$;

-- ---------------------------------------------------------------------
-- Estado de un pedido (tienda o boletería) para la pantalla del comprador.
-- Sin documento, correo, teléfono ni dirección.
-- ---------------------------------------------------------------------
create or replace function public.checkout_get_order(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = onetrue, public
as $$
  select jsonb_build_object(
    'id', o.id,
    'number', o.number,
    'kind', o.kind,
    'event', e.slug,
    'status', case when o.status = 'pending' and o.expires_at <= now() then 'expired' else o.status end,
    'fulfillment', o.fulfillment,
    'expires_at', o.expires_at,
    'paid_at', o.paid_at,
    'subtotal_cop', o.subtotal_cop,
    'shipping_method', o.shipping_method,
    'shipping_cop', o.shipping_cop,
    'fees_cop', o.fees_cop,
    'total_cop', o.total_cop,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'zone', z.code, 'unit', u.code, 'addon', case when p.kind = 'addon' then p.code end,
               'product', case when p.kind = 'merch' then p.code end, 'sku', v.sku, 'size', v.size,
               'qty', oi.qty, 'unit_price_cop', oi.unit_price_cop) order by z.code nulls last, u.code, p.code, v.sku)
      from order_items oi
      left join event_zones z on z.id = oi.zone_id
      left join venue_units u on u.id = oi.unit_id
      left join product_variants v on v.id = oi.variant_id
      left join products p on p.id = v.product_id
      where oi.order_id = o.id), '[]'::jsonb)
  )
  from orders o left join events e on e.id = o.event_id
  where o.id = p_id
$$;

-- Las funciones internas no se llaman desde la API
revoke all on function onetrue.variant_reserved(uuid, uuid) from public;
revoke all on function onetrue.preorder_taken(uuid) from public;
revoke all on function onetrue.check_buyer(jsonb) from public;

revoke all on function public.shop_catalog() from public, anon, authenticated;
revoke all on function public.shop_create_order(jsonb, jsonb, jsonb, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.checkout_get_order(uuid) from public, anon, authenticated;
grant execute on function public.shop_catalog() to service_role;
grant execute on function public.shop_create_order(jsonb, jsonb, jsonb, uuid, jsonb, text) to service_role;
grant execute on function public.checkout_get_order(uuid) to service_role;
