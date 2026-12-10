-- One True · Pagos con varios proveedores y monedas (preparación para PayPal, docs/plan-paypal.md)
--
-- No cambia nada de lo que hace Wompi hoy. Solo:
--   payments       provider ∈ {wompi, paypal}; currency ∈ {COP, USD}; amount_minor (centavos en la moneda
--                  del cobro); la referencia del proveedor es única POR proveedor (dos proveedores pueden
--                  repetir ids); método 'paypal'.
--   payment_refs   provider y currency de cada intento de pago (el monto sigue en amount_cop).
--   ops_reconcile_candidates  solo intentos de Wompi (el Worker los consulta en la API de Wompi).
--   confirm_payment           sigue siendo SOLO de Wompi: busca el pago por (wompi, id) y guarda moneda y
--                             monto. PayPal tendrá su propia función de entrada (paypal_confirm_capture) que
--                             reutilice la misma lógica de pedido; se escribe en la etapa de PayPal.
--
-- amount_cop se mantiene (panel, exportes y conciliación lo usan). Para pagos en USD guardará el
-- equivalente en pesos que fije la etapa de PayPal; amount_minor + currency es lo que de verdad se cobró.
-- Idempotente: se puede correr de nuevo.

set search_path = onetrue, public;

-- ---------- payments ----------
alter table payments add column if not exists currency text not null default 'COP';
alter table payments add column if not exists amount_minor bigint;
update payments set amount_minor = amount_cop::bigint * 100 where amount_minor is null and currency = 'COP';

alter table payments drop constraint if exists payments_provider_check;
alter table payments add constraint payments_provider_check check (provider in ('wompi', 'paypal'));
alter table payments drop constraint if exists payments_currency_check;
alter table payments add constraint payments_currency_check check (currency in ('COP', 'USD'));
alter table payments drop constraint if exists payments_method_check;
alter table payments add constraint payments_method_check
  check (method is null or method in ('card', 'pse', 'nequi', 'bancolombia', 'daviplata', 'cash', 'paypal', 'other'));

-- provider_ref era única en toda la tabla; ahora por proveedor
alter table payments drop constraint if exists payments_provider_ref_key;
create unique index if not exists payments_provider_ref_uq on payments (provider, provider_ref);

-- ---------- payment_refs ----------
alter table payment_refs add column if not exists provider text not null default 'wompi';
alter table payment_refs add column if not exists currency text not null default 'COP';
alter table payment_refs drop constraint if exists payment_refs_provider_check;
alter table payment_refs add constraint payment_refs_provider_check check (provider in ('wompi', 'paypal'));
alter table payment_refs drop constraint if exists payment_refs_currency_check;
alter table payment_refs add constraint payment_refs_currency_check check (currency in ('COP', 'USD'));

-- ---------------------------------------------------------------------
-- Conciliación: igual que en 0008, solo intentos de Wompi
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
    where pr.provider = 'wompi'
      and pr.created_at < now() - interval '5 minutes'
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
-- confirm_payment (Wompi): igual que en 0008, con tres cambios:
--   1. el pago se busca por (provider = 'wompi', provider_ref) en vez de solo provider_ref
--   2. guarda currency y amount_minor
--   3. "otro pago aprobado" (anulaciones) compara por proveedor + id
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
  v_prev   text;
  it       record;
  v_late   boolean;
  v_alerts text[] := '{}';
begin
  if v_txid is null or v_ref is null or v_status is null then
    raise exception 'tx' using errcode = 'P0001';
  end if;
  select order_id into v_order from payment_refs where reference = v_ref and provider = 'wompi';
  if v_order is null or (p_order is not null and v_order <> p_order) then
    raise exception 'reference' using errcode = 'P0001';
  end if;

  select * into o from orders where id = v_order for update;

  select status into v_prev from payments where provider = 'wompi' and provider_ref = v_txid;
  if v_prev is null then
    insert into payments (order_id, provider, provider_ref, reference, method, status, amount_cop, currency, amount_minor, raw)
    values (o.id, 'wompi', v_txid, v_ref, v_method, v_status,
            case when v_cur = 'COP' then coalesce(v_cents / 100, 0)::int else 0 end,
            case when v_cur in ('COP', 'USD') then v_cur else 'COP' end, v_cents,
            jsonb_build_object('source', p_source, 'tx', p_tx));
  elsif v_prev = v_status then
    return public.checkout_get_order(o.id) || jsonb_build_object('alerts', '[]'::jsonb, 'changed', false);
  elsif v_prev in ('approved', 'declined', 'error', 'voided') and v_status = 'pending' then
    return public.checkout_get_order(o.id) || jsonb_build_object('alerts', '[]'::jsonb, 'changed', false);
  else
    update payments set status = v_status, method = coalesce(v_method, method), updated_at = now(),
                        raw = raw || jsonb_build_object('last', jsonb_build_object('source', p_source, 'tx', p_tx))
    where provider = 'wompi' and provider_ref = v_txid;
  end if;

  if v_status = 'approved' then
    if v_cur <> 'COP' or v_cents is distinct from o.total_cop::bigint * 100 then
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
        and not exists (select 1 from payments p where p.order_id = o.id and p.status = 'approved'
                        and not (p.provider = 'wompi' and p.provider_ref = v_txid)) then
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

-- ---------- Permisos (iguales a 0008) ----------
revoke all on function public.ops_reconcile_candidates(int) from public, anon, authenticated;
revoke all on function public.confirm_payment(jsonb, text, uuid) from public, anon, authenticated;
grant execute on function public.ops_reconcile_candidates(int) to service_role;
grant execute on function public.confirm_payment(jsonb, text, uuid) to service_role;
