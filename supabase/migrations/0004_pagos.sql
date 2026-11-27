-- =====================================================================
-- One True · Pagos con Wompi (etapa 2 del plan, docs/plan-pagos-wompi.md)
-- Va después de 0003_tienda.sql. Se puede correr varias veces.
--
--   checkout_start_payment(id)     nueva referencia de pago para una orden pendiente y viva
--   confirm_payment(...)           aplica el estado de una transacción de Wompi (idempotente).
--                                  La llaman: el Worker al verificar la transacción en la API de
--                                  Wompi (pantalla de resultado) y, en la etapa 3, el webhook.
--
-- Reglas:
--   - Cada intento de pago tiene su propia referencia (Wompi no acepta referencias repetidas):
--     OT-2026-123456-1, -2, … Todas quedan en payment_refs para reconocer avisos tardíos.
--   - Rechazado: la orden sigue pendiente hasta que venza la reserva, así se puede reintentar.
--   - Aprobado: orden pagada y stock descontado, una sola vez.
--   - Monto o moneda distintos: no se marca pagada; queda para revisión.
--   - Aprobado después de vencer o cancelarse: se marca pagada (el dinero ya entró) pero
--     queda para revisión (puede que ya no haya stock o silla).
--   - Una orden con un pago PENDING (PSE, Bancolombia) no se vence mientras Wompi decide.
-- =====================================================================
set search_path = onetrue, public;

alter table orders add column if not exists pay_attempts int not null default 0;
alter table orders add column if not exists needs_review boolean not null default false;
alter table orders add column if not exists review_reason text;
create index if not exists orders_review on orders (needs_review) where needs_review;

create table if not exists payment_refs (
  reference  text primary key,
  order_id   uuid not null references orders(id) on delete cascade,
  amount_cop int not null,
  created_at timestamptz not null default now()
);
create index if not exists payment_refs_order on payment_refs (order_id);
alter table payment_refs enable row level security;

-- Medios de pago de Wompi (payment_method_type) → el valor que guardamos
alter table payments drop constraint if exists payments_method_check;
do $$ begin
  alter table payments add constraint payments_method_check
    check (method is null or method in ('card', 'pse', 'nequi', 'bancolombia', 'daviplata', 'cash', 'other'));
exception when duplicate_object then null; end $$;
alter table payments add column if not exists reference text;
alter table payments add column if not exists updated_at timestamptz not null default now();

-- ---------------------------------------------------------------------
-- Inicio de un intento de pago: referencia nueva + lo que el Widget necesita.
-- Devuelve null si la orden no existe; error si ya no se puede pagar.
-- ---------------------------------------------------------------------
create or replace function public.checkout_start_payment(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare
  o   orders%rowtype;
  v_ref text;
begin
  select * into o from orders where id = p_id for update;
  if not found then return null; end if;
  if o.status = 'paid' then raise exception 'already_paid' using errcode = 'P0001'; end if;
  if o.status <> 'pending' or o.expires_at <= now() + interval '1 minute' then
    raise exception 'expired' using errcode = 'P0001';
  end if;
  if o.total_cop <= 0 then raise exception 'amount' using errcode = 'P0001'; end if;
  if o.pay_attempts >= 10 then raise exception 'attempts' using errcode = 'P0001'; end if;

  update orders set pay_attempts = pay_attempts + 1 where id = o.id returning pay_attempts into o.pay_attempts;
  v_ref := o.number || '-' || o.pay_attempts;
  insert into payment_refs (reference, order_id, amount_cop) values (v_ref, o.id, o.total_cop);

  return jsonb_build_object(
    'order_id', o.id,
    'number', o.number,
    'kind', o.kind,
    'reference', v_ref,
    'amount_in_cents', o.total_cop::bigint * 100,
    'currency', 'COP',
    'expires_at', o.expires_at,
    -- Para prellenar el Widget (solo viaja al navegador de quien está pagando su propia orden)
    'customer', jsonb_build_object(
      'email', o.buyer ->> 'email', 'full_name', o.buyer ->> 'name', 'phone', o.buyer ->> 'phone',
      'doc_type', o.buyer ->> 'doc_type', 'doc', o.buyer ->> 'doc'),
    'ship_to', o.ship_to
  );
end $$;

-- ---------------------------------------------------------------------
-- Aplicar una transacción de Wompi. Idempotente: el mismo aviso puede llegar varias veces,
-- y por dos caminos (verificación desde la pantalla de resultado y webhook).
--   p_order    si viene, la referencia debe ser de esa orden (la pantalla de resultado la manda)
--   p_tx       objeto `transaction` de Wompi tal cual (id, status, reference, amount_in_cents,
--              currency, payment_method_type, …)
--   p_source   'verify' | 'webhook' | 'reconcile'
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
  v_alerts text[] := '{}';               -- alertas para el equipo (docs/monitoreo.md)
begin
  if v_txid is null or v_ref is null or v_status is null then
    raise exception 'tx' using errcode = 'P0001';
  end if;
  select order_id into v_order from payment_refs where reference = v_ref;
  if v_order is null or (p_order is not null and v_order <> p_order) then
    raise exception 'reference' using errcode = 'P0001';
  end if;

  select * into o from orders where id = v_order for update;

  -- Registro del pago (un renglón por transacción de Wompi)
  select status into v_prev from payments where provider_ref = v_txid;
  if v_prev is null then
    insert into payments (order_id, provider, provider_ref, reference, method, status, amount_cop, raw)
    values (o.id, 'wompi', v_txid, v_ref, v_method, v_status, coalesce(v_cents / 100, 0)::int,
            jsonb_build_object('source', p_source, 'tx', p_tx));
  elsif v_prev = v_status then
    return public.checkout_get_order(o.id);           -- nada nuevo
  elsif v_prev in ('approved', 'declined', 'error', 'voided') and v_status = 'pending' then
    return public.checkout_get_order(o.id);           -- un aviso viejo no deshace un estado final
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
      -- Otra transacción aprobada sobre una orden ya pagada: cobro doble, hay que devolver uno
      update orders set needs_review = true, review_reason = 'double_payment' where id = o.id and v_prev is null;
      if v_prev is null then v_alerts := array_append(v_alerts, 'payment.double'); end if;
    else
      v_late := not (o.status = 'pending' and o.expires_at > now() - interval '2 minutes');
      update orders
      set status = 'paid', paid_at = now(),
          needs_review = needs_review or v_late,
          review_reason = case when v_late then 'late' else review_reason end
      where id = o.id;
      if v_late then v_alerts := array_append(v_alerts, 'payment.late'); end if;
      -- Stock: las unidades reservadas pasan a vendidas (stock físico baja)
      for it in select oi.variant_id, oi.qty from order_items oi where oi.order_id = o.id and oi.variant_id is not null loop
        update product_variants set stock = stock - it.qty where id = it.variant_id and stock is not null;
      end loop;
      if exists (select 1 from order_items oi join product_variants v on v.id = oi.variant_id
                 where oi.order_id = o.id and v.stock < 0) then
        v_alerts := array_append(v_alerts, 'stock.negative');
      end if;
      -- Boletería: la emisión de boletas (tickets con QR) llega con la etapa de boletería.
    end if;
  elsif v_status = 'voided' and o.status = 'paid' then
    update orders set needs_review = true, review_reason = 'voided' where id = o.id;
    v_alerts := array_append(v_alerts, 'payment.voided');
  end if;
  -- declined / error: la orden sigue pendiente hasta que venza la reserva (se puede reintentar)

  return public.checkout_get_order(o.id) || jsonb_build_object('alerts', to_jsonb(v_alerts));
end $$;

-- ---------------------------------------------------------------------
-- Vencer reservas, sin tocar órdenes con un pago que Wompi todavía está decidiendo
-- (se concilian aparte, etapa 4). Reemplaza la versión de 0002.
-- ---------------------------------------------------------------------
create or replace function public.checkout_expire_orders()
returns int
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare v_n int;
begin
  update orders o set status = 'expired'
  where o.status = 'pending' and o.expires_at <= now()
    and not exists (select 1 from payments p where p.order_id = o.id and p.status = 'pending'
                    and p.created_at > now() - interval '6 hours');
  get diagnostics v_n = row_count;
  delete from unit_holds h using orders o where h.order_id = o.id and o.status not in ('pending', 'paid');
  return v_n;
end $$;

-- ---------------------------------------------------------------------
-- Estado visible: agrega el último pago para que la pantalla de resultado sepa qué decir.
-- Una orden vencida con un pago PENDING se muestra como pendiente (Wompi aún decide).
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
    'status', case when o.status = 'pending' and o.expires_at <= now() and coalesce(lp.status, '') <> 'pending'
                   then 'expired' else o.status end,
    'payment', case when lp.status is null then null
                    else jsonb_build_object('status', lp.status, 'method', lp.method, 'at', lp.updated_at) end,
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
  from orders o
  left join events e on e.id = o.event_id
  left join lateral (select status, method, updated_at from payments where order_id = o.id
                     order by updated_at desc limit 1) lp on true
  where o.id = p_id
$$;

revoke all on function public.checkout_start_payment(uuid) from public, anon, authenticated;
revoke all on function public.confirm_payment(jsonb, text, uuid) from public, anon, authenticated;
revoke all on function public.checkout_expire_orders() from public, anon, authenticated;
revoke all on function public.checkout_get_order(uuid) from public, anon, authenticated;
grant execute on function public.checkout_start_payment(uuid) to service_role;
grant execute on function public.confirm_payment(jsonb, text, uuid) to service_role;
grant execute on function public.checkout_expire_orders() to service_role;
grant execute on function public.checkout_get_order(uuid) to service_role;
