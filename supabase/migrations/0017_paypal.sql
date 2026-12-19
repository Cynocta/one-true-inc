-- One True · PayPal (docs/plan-paypal.md, etapas 4 y 5). Requiere 0015.
--
--   Precios en dólares (opción A del plan): product_variants.price_usd_cents y
--   shipping_methods.price_usd_cents. Null = esa talla o ese envío no se vende en USD, y el pedido no
--   se puede pagar con PayPal. El pedido sigue en pesos; el intento de PayPal congela el monto en USD
--   en payment_refs (amount_minor) y la captura se compara contra ese monto.
--
--   onetrue.payment_apply    lógica de pedido común a Wompi y PayPal (antes vivía dentro de
--                            confirm_payment): pagado, doble pago, pago tardío, stock, anulación.
--   confirm_payment          Wompi, igual que en 0015 pero llamando a payment_apply.
--   paypal_start_payment     intento de pago en USD (referencia number-N, como Wompi).
--   paypal_attach_order      guarda el id de la orden de PayPal en el intento.
--   paypal_confirm_capture   aplica una captura de PayPal (ya consultada en la API de PayPal por el Worker).
--   ops_paypal_reconcile_candidates  intentos de PayPal sin resultado, para el cron.
--   shop_catalog             + price_usd_cents en tallas y envíos.
-- Idempotente.

set search_path = onetrue, public;

-- ---------- Precios en USD ----------
alter table product_variants add column if not exists price_usd_cents int;
alter table shipping_methods add column if not exists price_usd_cents int;
alter table product_variants drop constraint if exists product_variants_price_usd_check;
alter table product_variants add constraint product_variants_price_usd_check check (price_usd_cents is null or price_usd_cents > 0);
alter table shipping_methods drop constraint if exists shipping_methods_price_usd_check;
alter table shipping_methods add constraint shipping_methods_price_usd_check check (price_usd_cents is null or price_usd_cents >= 0);

-- ---------- Intentos de pago ----------
alter table payment_refs add column if not exists amount_minor bigint;       -- lo que se cobra, en centavos de `currency`
alter table payment_refs add column if not exists provider_order text;       -- PayPal: id de la orden (Orders v2)
create unique index if not exists payment_refs_provider_order_uq on payment_refs (provider, provider_order) where provider_order is not null;

-- ---------------------------------------------------------------------
-- Lógica de pedido común. El llamador ya validó la referencia y bloqueó la orden (for update).
--   p_expected_minor / p_expected_cur  lo que se debía cobrar
--   p_review_only  anulación que no devuelve el pedido sola (contracargo, devolución parcial): queda en revisión
-- ---------------------------------------------------------------------
create or replace function onetrue.payment_apply(
  p_order uuid, p_provider text, p_provider_ref text, p_reference text, p_method text, p_status text,
  p_currency text, p_amount_minor bigint, p_expected_minor bigint, p_expected_cur text,
  p_amount_cop int, p_source text, p_raw jsonb, p_review_only boolean default false)
returns jsonb
language plpgsql
set search_path = onetrue, public
as $$
declare
  o        orders%rowtype;
  v_prev   text;
  it       record;
  v_late   boolean;
  v_alerts text[] := '{}';
begin
  select * into o from orders where id = p_order;

  select status into v_prev from payments where provider = p_provider and provider_ref = p_provider_ref;
  if v_prev is null then
    insert into payments (order_id, provider, provider_ref, reference, method, status, amount_cop, currency, amount_minor, raw)
    values (o.id, p_provider, p_provider_ref, p_reference, p_method, p_status, coalesce(p_amount_cop, 0),
            case when p_currency in ('COP', 'USD') then p_currency else 'COP' end, p_amount_minor,
            jsonb_build_object('source', p_source, 'tx', p_raw));
  elsif v_prev = p_status then
    return public.checkout_get_order(o.id) || jsonb_build_object('alerts', '[]'::jsonb, 'changed', false);
  elsif v_prev in ('approved', 'declined', 'error', 'voided') and p_status = 'pending' then
    return public.checkout_get_order(o.id) || jsonb_build_object('alerts', '[]'::jsonb, 'changed', false);
  else
    update payments set status = p_status, method = coalesce(p_method, method), updated_at = now(),
                        raw = raw || jsonb_build_object('last', jsonb_build_object('source', p_source, 'tx', p_raw))
    where provider = p_provider and provider_ref = p_provider_ref;
  end if;

  if p_status = 'approved' then
    if p_currency is distinct from p_expected_cur or p_amount_minor is distinct from p_expected_minor then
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
  elsif p_status = 'voided' and o.status = 'paid' and v_prev = 'approved'
        and not exists (select 1 from payments p where p.order_id = o.id and p.status = 'approved'
                        and not (p.provider = p_provider and p.provider_ref = p_provider_ref)) then
    -- Se anuló justo el pago que pagaba el pedido (y no hay otro aprobado)
    if p_review_only then
      update orders set needs_review = true, review_reason = 'chargeback' where id = o.id;
      v_alerts := array_append(v_alerts, 'payment.chargeback');
    elsif coalesce(o.fulfillment, 'unfulfilled') in ('unfulfilled', 'preparing') then
      perform refund_order(o.id, true, null, p_provider || '_voided');
      v_alerts := array_append(v_alerts, 'payment.refunded');
    else
      update orders set needs_review = true, review_reason = 'voided' where id = o.id;
      v_alerts := array_append(v_alerts, 'payment.voided');
    end if;
  end if;

  return public.checkout_get_order(o.id) || jsonb_build_object('alerts', to_jsonb(v_alerts), 'changed', true);
end $$;
revoke all on function onetrue.payment_apply(uuid, text, text, text, text, text, text, bigint, bigint, text, int, text, jsonb, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- confirm_payment (Wompi): mismas entradas y salidas que en 0015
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
  v_cur    text := coalesce(nullif(upper(p_tx ->> 'currency'), ''), 'COP');
  v_method text := case upper(coalesce(p_tx ->> 'payment_method_type', ''))
                     when 'CARD' then 'card' when 'PSE' then 'pse' when 'NEQUI' then 'nequi'
                     when 'BANCOLOMBIA_TRANSFER' then 'bancolombia' when 'BANCOLOMBIA_QR' then 'bancolombia'
                     when 'BANCOLOMBIA_COLLECT' then 'cash' when 'BANCOLOMBIA_BNPL' then 'bancolombia'
                     when 'DAVIPLATA' then 'daviplata' when '' then null else 'other' end;
  v_order  uuid;
  o        orders%rowtype;
begin
  if v_txid is null or v_ref is null or v_status is null then
    raise exception 'tx' using errcode = 'P0001';
  end if;
  select order_id into v_order from payment_refs where reference = v_ref and provider = 'wompi';
  if v_order is null or (p_order is not null and v_order <> p_order) then
    raise exception 'reference' using errcode = 'P0001';
  end if;
  select * into o from orders where id = v_order for update;

  return onetrue.payment_apply(
    o.id, 'wompi', v_txid, v_ref, v_method, v_status, v_cur, v_cents,
    o.total_cop::bigint * 100, 'COP',
    case when v_cur = 'COP' then coalesce(v_cents / 100, 0)::int else 0 end,
    p_source, p_tx, false);
end $$;

-- ---------------------------------------------------------------------
-- PayPal: nuevo intento de pago en USD para un pedido de la tienda pendiente y vivo.
-- Error 'usd_unavailable' si alguna talla o el envío no tienen precio en USD.
-- ---------------------------------------------------------------------
create or replace function public.paypal_start_payment(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare
  o        orders%rowtype;
  v_ref    text;
  v_items  bigint;
  v_missing int;
  v_ship   bigint;
  v_total  bigint;
begin
  select * into o from orders where id = p_id for update;
  if not found then return null; end if;
  if o.kind <> 'shop' then raise exception 'usd_unavailable' using errcode = 'P0001'; end if;
  if o.status = 'paid' then raise exception 'already_paid' using errcode = 'P0001'; end if;
  if o.status <> 'pending' or o.expires_at <= now() + interval '1 minute' then
    raise exception 'expired' using errcode = 'P0001';
  end if;
  if o.pay_attempts >= 10 then raise exception 'attempts' using errcode = 'P0001'; end if;

  select coalesce(sum(oi.qty::bigint * v.price_usd_cents), 0), count(*) filter (where v.price_usd_cents is null)
  into v_items, v_missing
  from order_items oi join product_variants v on v.id = oi.variant_id
  where oi.order_id = o.id;
  -- Envío: gratis en pesos = gratis en dólares; si no, el precio USD del método
  select case when o.shipping_cop = 0 then 0 else m.price_usd_cents end into v_ship
  from shipping_methods m where m.code = o.shipping_method;
  if o.shipping_method is null then v_ship := 0; end if;
  if v_missing > 0 or v_ship is null or v_items <= 0 then
    raise exception 'usd_unavailable' using errcode = 'P0001';
  end if;
  v_total := v_items + v_ship;

  update orders set pay_attempts = pay_attempts + 1 where id = o.id returning pay_attempts into o.pay_attempts;
  v_ref := o.number || '-' || o.pay_attempts;
  insert into payment_refs (reference, order_id, amount_cop, provider, currency, amount_minor)
  values (v_ref, o.id, o.total_cop, 'paypal', 'USD', v_total);

  return jsonb_build_object(
    'order_id', o.id, 'number', o.number, 'reference', v_ref,
    'amount_minor', v_total, 'items_minor', v_items, 'shipping_minor', v_ship,
    'currency', 'USD', 'expires_at', o.expires_at);
end $$;

create or replace function public.paypal_attach_order(p_reference text, p_paypal_order text)
returns boolean
language sql
security definer
set search_path = onetrue, public
as $$
  with u as (
    update payment_refs set provider_order = p_paypal_order
    where reference = p_reference and provider = 'paypal' and provider_order is null
    returning 1)
  select exists (select 1 from u)
$$;

-- ---------------------------------------------------------------------
-- PayPal: aplica una captura. El Worker la consultó en la API de PayPal; el navegador no la decide.
--   p_capture {id, status, value: "12.34", currency, reference (custom_id), paypal_order}
--   status de PayPal: COMPLETED · PENDING · DECLINED · FAILED · REFUNDED · PARTIALLY_REFUNDED · REVERSED
-- ---------------------------------------------------------------------
create or replace function public.paypal_confirm_capture(p_capture jsonb, p_source text default 'capture', p_order uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare
  v_ref    text := p_capture ->> 'reference';
  v_id     text := p_capture ->> 'id';
  v_raw_st text := upper(coalesce(p_capture ->> 'status', ''));
  v_status text := case v_raw_st
                     when 'COMPLETED' then 'approved' when 'PENDING' then 'pending'
                     when 'DECLINED' then 'declined' when 'FAILED' then 'error'
                     when 'REFUNDED' then 'voided' when 'PARTIALLY_REFUNDED' then 'voided' when 'REVERSED' then 'voided' end;
  v_cur    text := upper(coalesce(p_capture ->> 'currency', ''));
  v_minor  bigint;
  pr       payment_refs%rowtype;
  o        orders%rowtype;
begin
  if v_id is null or v_ref is null or v_status is null then
    raise exception 'tx' using errcode = 'P0001';
  end if;
  begin
    v_minor := round((p_capture ->> 'value')::numeric * 100)::bigint;
  exception when others then
    raise exception 'tx' using errcode = 'P0001';
  end;
  select * into pr from payment_refs where reference = v_ref and provider = 'paypal';
  if pr.reference is null or (p_order is not null and pr.order_id <> p_order)
     or (p_capture ? 'paypal_order' and pr.provider_order is not null and pr.provider_order <> p_capture ->> 'paypal_order') then
    raise exception 'reference' using errcode = 'P0001';
  end if;
  select * into o from orders where id = pr.order_id for update;

  return onetrue.payment_apply(
    o.id, 'paypal', v_id, v_ref, 'paypal', v_status, v_cur, v_minor,
    pr.amount_minor, 'USD', o.total_cop, p_source, p_capture,
    v_raw_st in ('PARTIALLY_REFUNDED', 'REVERSED'));
end $$;

-- ---------------------------------------------------------------------
-- Conciliación de PayPal: intentos con orden de PayPal creada y sin resultado conocido
-- ---------------------------------------------------------------------
create or replace function public.ops_paypal_reconcile_candidates(p_limit int default 20)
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
    where pr.provider = 'paypal' and pr.provider_order is not null
      and pr.created_at < now() - interval '5 minutes'
      and pr.created_at > now() - interval '72 hours'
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
    returning pr.reference, pr.order_id, pr.provider_order
  )
  select coalesce(jsonb_agg(jsonb_build_object('reference', u.reference, 'order_id', u.order_id,
                  'paypal_order', u.provider_order, 'number', o.number, 'status', o.status)), '[]'::jsonb)
  into v
  from u join orders o on o.id = u.order_id;
  return v;
end $$;

-- ---------------------------------------------------------------------
-- Catálogo: igual que en 0003, más los precios en USD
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
            'price_cop', v.price_cop, 'compare_at_cop', v.compare_at_cop, 'price_usd_cents', v.price_usd_cents,
            'max', v.max_per_order,
            'available', case when v.stock is null then null else greatest(v.stock - variant_reserved(v.id), 0) end
          ) order by array_position(array['XS','S','M','L','XL','XXL','XXXL'], v.size), v.sku)
          from product_variants v where v.product_id = p.id)
      ) order by p.featured desc, p.code)
      from products p where p.kind = 'merch' and p.active), '[]'::jsonb),
    'shipping', coalesce((
      select jsonb_agg(jsonb_build_object(
        'code', m.code, 'name', m.name, 'note', m.note, 'price_cop', m.price_cop,
        'free_over_cop', m.free_over_cop, 'price_usd_cents', m.price_usd_cents,
        'needs_address', m.needs_address) order by m.sort)
      from shipping_methods m where m.active), '[]'::jsonb),
    'hold_minutes', 15
  )
$$;

-- ---------- Permisos ----------
revoke all on function public.confirm_payment(jsonb, text, uuid) from public, anon, authenticated;
revoke all on function public.paypal_start_payment(uuid) from public, anon, authenticated;
revoke all on function public.paypal_attach_order(text, text) from public, anon, authenticated;
revoke all on function public.paypal_confirm_capture(jsonb, text, uuid) from public, anon, authenticated;
revoke all on function public.ops_paypal_reconcile_candidates(int) from public, anon, authenticated;
revoke all on function public.shop_catalog() from public, anon, authenticated;
grant execute on function public.confirm_payment(jsonb, text, uuid) to service_role;
grant execute on function public.paypal_start_payment(uuid) to service_role;
grant execute on function public.paypal_attach_order(text, text) to service_role;
grant execute on function public.paypal_confirm_capture(jsonb, text, uuid) to service_role;
grant execute on function public.ops_paypal_reconcile_candidates(int) to service_role;
grant execute on function public.shop_catalog() to service_role;
