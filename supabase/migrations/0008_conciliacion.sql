-- =====================================================================
-- One True · Conciliación con Wompi y devoluciones (etapa 4 del plan de pagos)
-- Va después de 0007_panel_tienda.sql. Se puede correr varias veces.
--
--   ops_reconcile_candidates(n)   referencias de pago que conviene consultar en Wompi (las marca
--                                 como revisadas con espera creciente: 10 min, 20, 30… hasta 1 h)
--   onetrue.refund_order(...)     devuelve un pedido pagado: estado 'refunded' y, si se pide,
--                                 las unidades vuelven al stock. Lo usan la anulación de Wompi y el panel.
--   admin_order_refund(...)       registrar desde el panel una devolución hecha en Wompi (admin+)
--   confirm_payment               (actualizada) un pago ANULADO en Wompi devuelve el pedido solo
--                                 si aún no se despachó; si ya salió, queda para revisión.
-- =====================================================================
set search_path = onetrue, public;

alter table payment_refs add column if not exists checked_at timestamptz;
alter table payment_refs add column if not exists check_count int not null default 0;
alter table orders add column if not exists refunded_at timestamptz;

-- ---------------------------------------------------------------------
-- Candidatas a conciliar: intentos de pago de hace más de 5 min y menos de 48 h, de pedidos
-- que no quedaron pagados, sin un resultado final conocido. Se marcan al devolverlas.
-- ---------------------------------------------------------------------
create or replace function public.ops_reconcile_candidates(p_limit int default 20)
returns jsonb
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare v jsonb;
begin
  with c as (
    select pr.reference
    from payment_refs pr
    join orders o on o.id = pr.order_id
    where pr.created_at < now() - interval '5 minutes'
      and pr.created_at > now() - interval '48 hours'
      and o.status in ('pending', 'expired', 'cancelled')
      and not exists (select 1 from payments p where p.reference = pr.reference
                      and p.status in ('approved', 'declined', 'error', 'voided'))
      and (pr.checked_at is null
           or pr.checked_at < now() - least(interval '10 minutes' * (pr.check_count + 1), interval '60 minutes'))
    order by pr.checked_at nulls first, pr.created_at
    limit least(greatest(coalesce(p_limit, 20), 1), 50)
    for update of pr skip locked
  ), u as (
    update payment_refs pr set checked_at = now(), check_count = pr.check_count + 1
    from c where pr.reference = c.reference
    returning pr.reference, pr.order_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('reference', u.reference, 'order_id', u.order_id, 'number', o.number, 'status', o.status)), '[]'::jsonb)
  into v
  from u join orders o on o.id = u.order_id;
  return v;
end $$;

-- ---------------------------------------------------------------------
-- Devolución de un pedido pagado (interna). p_restock: las unidades vuelven al stock.
-- ---------------------------------------------------------------------
create or replace function onetrue.refund_order(p_order uuid, p_restock boolean, p_actor uuid, p_reason text, p_note text default null)
returns void language plpgsql as $$
declare
  o  orders%rowtype;
  it record;
begin
  select * into o from orders where id = p_order for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if o.status <> 'paid' then raise exception 'not_paid' using errcode = 'P0001'; end if;
  update orders set status = 'refunded', refunded_at = now(), needs_review = false where id = o.id;
  if p_restock then
    for it in select oi.variant_id, oi.qty from order_items oi where oi.order_id = o.id and oi.variant_id is not null loop
      update product_variants set stock = stock + it.qty where id = it.variant_id and stock is not null;
    end loop;
  end if;
  perform audit(p_actor, 'order.refunded', 'order', o.id,
                jsonb_strip_nulls(jsonb_build_object('reason', p_reason, 'restock', p_restock, 'note', nullif(trim(coalesce(p_note, '')), ''))));
end $$;

-- Panel: registrar una devolución hecha en el panel de Wompi
create or replace function public.admin_order_refund(p_session text, p_id uuid, p_note text, p_restock boolean default true)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare st staff%rowtype;
begin
  st := require_staff(p_session, 'admin');
  if char_length(trim(coalesce(p_note, ''))) < 5 then raise exception 'note' using errcode = 'P0001'; end if;
  perform refund_order(p_id, coalesce(p_restock, true), st.user_id, 'manual', left(trim(p_note), 500));
  return jsonb_build_object('id', p_id);
end $$;

-- ---------------------------------------------------------------------
-- confirm_payment: igual que en 0004, salvo el caso VOIDED (anulación en Wompi):
--   pedido pagado y sin despachar → devuelto automáticamente con stock de vuelta (alerta payment.refunded)
--   pedido ya enviado o entregado → queda para revisión (alerta payment.voided)
-- ---------------------------------------------------------------------
create or replace function public.confirm_payment(p_tx jsonb, p_source text default 'verify', p_order uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare
  v_ref    text := p_tx ->> 'reference';
  v_txid   text := p_tx ->> 'id';
  v_status text := case upper(coalesce(p_tx ->> 'status', ''))
                     when 'APPROVED' then 'approved' when 'DECLINED' then 'declined'
                     when 'VOIDED' then 'voided' when 'ERROR' then 'error' when 'PENDING' then 'pending' end;
  v_cents  bigint := nullif(p_tx ->> 'amount_in_cents', '')::bigint;
  v_method text := case upper(coalesce(p_tx ->> 'payment_method_type', ''))
                     when 'CARD' then 'card' when 'PSE' then 'pse' when 'NEQUI' then 'nequi'
                     when 'BANCOLOMBIA_TRANSFER' then 'bancolombia' when 'BANCOLOMBIA_QR' then 'bancolombia'
                     when 'BANCOLOMBIA_COLLECT' then 'cash' when 'BANCOLOMBIA_BNPL' then 'bancolombia'
                     when 'DAVIPLATA' then 'daviplata' when '' then null else 'other' end;
  v_order  uuid;
  o        orders%rowtype;
  v_prev   text;
  it       record;
  v_late   boolean;
  v_alerts text[] := '{}';
begin
  if v_txid is null or v_ref is null or v_status is null then
    raise exception 'tx' using errcode = 'P0001';
  end if;
  select order_id into v_order from payment_refs where reference = v_ref;
  if v_order is null or (p_order is not null and v_order <> p_order) then
    raise exception 'reference' using errcode = 'P0001';
  end if;

  select * into o from orders where id = v_order for update;

  select status into v_prev from payments where provider_ref = v_txid;
  if v_prev is null then
    insert into payments (order_id, provider, provider_ref, reference, method, status, amount_cop, raw)
    values (o.id, 'wompi', v_txid, v_ref, v_method, v_status, coalesce(v_cents / 100, 0)::int,
            jsonb_build_object('source', p_source, 'tx', p_tx));
  elsif v_prev = v_status then
    return public.checkout_get_order(o.id) || jsonb_build_object('alerts', '[]'::jsonb, 'changed', false);
  elsif v_prev in ('approved', 'declined', 'error', 'voided') and v_status = 'pending' then
    return public.checkout_get_order(o.id) || jsonb_build_object('alerts', '[]'::jsonb, 'changed', false);
  else
    update payments set status = v_status, method = coalesce(v_method, method), updated_at = now(),
                        raw = raw || jsonb_build_object('last', jsonb_build_object('source', p_source, 'tx', p_tx))
    where provider_ref = v_txid;
  end if;

  if v_status = 'approved' then
    if coalesce(upper(p_tx ->> 'currency'), '') <> 'COP' or v_cents is distinct from o.total_cop::bigint * 100 then
      update orders set needs_review = true, review_reason = 'amount' where id = o.id;
      v_alerts := array_append(v_alerts, 'payment.amount_mismatch');
    elsif o.status = 'paid' then
      update orders set needs_review = true, review_reason = 'double_payment' where id = o.id and v_prev is null;
      if v_prev is null then v_alerts := array_append(v_alerts, 'payment.double'); end if;
    elsif o.status = 'refunded' then
      update orders set needs_review = true, review_reason = 'paid_after_refund' where id = o.id;
      v_alerts := array_append(v_alerts, 'payment.double');
    else
      v_late := not (o.status = 'pending' and o.expires_at > now() - interval '2 minutes');
      update orders
      set status = 'paid', paid_at = now(),
          needs_review = needs_review or v_late,
          review_reason = case when v_late then 'late' else review_reason end
      where id = o.id;
      if v_late then v_alerts := array_append(v_alerts, 'payment.late'); end if;
      for it in select oi.variant_id, oi.qty from order_items oi where oi.order_id = o.id and oi.variant_id is not null loop
        update product_variants set stock = stock - it.qty where id = it.variant_id and stock is not null;
      end loop;
      if exists (select 1 from order_items oi join product_variants v on v.id = oi.variant_id
                 where oi.order_id = o.id and v.stock < 0) then
        v_alerts := array_append(v_alerts, 'stock.negative');
      end if;
    end if;
  elsif v_status = 'voided' and o.status = 'paid' and v_prev = 'approved'
        and not exists (select 1 from payments p where p.order_id = o.id and p.status = 'approved' and p.provider_ref <> v_txid) then
    -- Se anuló justo el pago que pagaba el pedido (y no hay otro aprobado)
    if coalesce(o.fulfillment, 'unfulfilled') in ('unfulfilled', 'preparing') then
      perform refund_order(o.id, true, null, 'wompi_voided');
      v_alerts := array_append(v_alerts, 'payment.refunded');
    else
      update orders set needs_review = true, review_reason = 'voided' where id = o.id;
      v_alerts := array_append(v_alerts, 'payment.voided');
    end if;
  end if;

  return public.checkout_get_order(o.id) || jsonb_build_object('alerts', to_jsonb(v_alerts), 'changed', true);
end $$;

-- ---------- Permisos ----------
revoke all on function onetrue.refund_order(uuid, boolean, uuid, text, text) from public;
revoke all on function public.ops_reconcile_candidates(int) from public, anon, authenticated;
revoke all on function public.admin_order_refund(text, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.confirm_payment(jsonb, text, uuid) from public, anon, authenticated;
grant execute on function public.ops_reconcile_candidates(int) to service_role;
grant execute on function public.admin_order_refund(text, uuid, text, boolean) to service_role;
grant execute on function public.confirm_payment(jsonb, text, uuid) to service_role;

-- ---------------------------------------------------------------------
-- Endurecimiento: las funciones auxiliares fijan su propio search_path (no dependen del de quien
-- las llama). Evita que alguien suplante tablas con otro esquema y apaga la advertencia
-- "function_search_path_mutable" del linter de seguridad de Supabase.
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'onetrue.touch_updated_at()', 'onetrue.variant_reserved(uuid, uuid)', 'onetrue.preorder_taken(uuid)',
    'onetrue.check_buyer(jsonb)', 'onetrue.role_rank(text)', 'onetrue.audit(uuid, text, text, uuid, jsonb)',
    'onetrue.require_staff(text, text)', 'onetrue.can_manage(onetrue.staff, text)', 'onetrue.shop_order_row(onetrue.orders)',
    'onetrue.refund_order(uuid, boolean, uuid, text, text)'
  ] loop
    execute format('alter function %s set search_path = onetrue, public', f);
  end loop;
end $$;
