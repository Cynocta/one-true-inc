-- One True · Tarifa de pago a cargo del comprador (Wompi y PayPal). Requiere 0015 y 0017.
--
--   One True no asume la comisión de la pasarela: al total del pedido se le suma una "tarifa de pago"
--   calculada para que, después de la comisión, llegue el valor completo del pedido. La tarifa se
--   muestra en el carrito antes de pagar (Ley 1480: precio total informado antes de la compra).
--
--   payment_fees            tasa por proveedor: % + fijo (en centavos de su moneda) + IVA sobre la comisión.
--                           Las cifras de arriba son de referencia (guías públicas, dic 2026): confirmarlas
--                           con el contrato de cada pasarela y cambiarlas con un UPDATE, sin desplegar.
--   onetrue.fee_gross       total a cobrar para que llegue p_net después de la comisión.
--   payment_refs.fee_minor  la tarifa congelada en cada intento (amount_minor ya incluye la tarifa).
--   checkout_start_payment  Wompi: pedidos de la tienda cobran total + tarifa (boletas: sin tarifa por ahora).
--   confirm_payment         Wompi: se compara contra el monto congelado del intento.
--   paypal_start_payment    PayPal: USD + tarifa.
--   checkout_get_order      el último pago trae moneda, monto y tarifa (pantalla de resultado y correo).
--   shop_catalog            + fees, para mostrar la tarifa antes de pagar.
--   mail_order_data         + paid (moneda, monto y tarifa) para el correo de confirmación.
-- Idempotente.

set search_path = onetrue, public;

create table if not exists payment_fees (
  provider    text primary key check (provider in ('wompi', 'paypal')),
  pct         numeric(6,3) not null check (pct >= 0 and pct < 50),     -- 2.650 = 2,65 %
  fixed_minor int not null default 0 check (fixed_minor >= 0),          -- centavos de la moneda del proveedor
  tax_pct     numeric(5,2) not null default 0 check (tax_pct >= 0 and tax_pct < 100), -- IVA sobre la comisión
  active      boolean not null default true,
  updated_at  timestamptz not null default now()
);
alter table payment_fees enable row level security;
revoke all on payment_fees from public, anon, authenticated;

-- Valores de referencia. on conflict do nothing: no pisa cifras ya ajustadas a mano.
insert into payment_fees (provider, pct, fixed_minor, tax_pct) values
  ('wompi', 2.650, 70000, 19),   -- 2,65 % + $700 COP + IVA 19 %
  ('paypal', 5.400, 30, 0)       -- 5,4 % + 0,30 USD
on conflict (provider) do nothing;

alter table payment_refs add column if not exists fee_minor bigint not null default 0;

-- ---------------------------------------------------------------------
-- Total a cobrar para recibir p_net después de la comisión (todo en centavos):
--   comisión(T) = (pct·T + fijo)·(1 + IVA)   y   T − comisión(T) = neto
--   T = (neto + fijo·(1+IVA)) / (1 − pct·(1+IVA)),  redondeado hacia arriba a p_step centavos
-- Sin tasa activa: T = neto.
-- ---------------------------------------------------------------------
create or replace function onetrue.fee_gross(p_provider text, p_net bigint, p_step int default 1)
returns bigint
language sql
stable
set search_path = onetrue, public
as $$
  select coalesce((
    select (ceil(((p_net + f.fixed_minor * (1 + f.tax_pct / 100))
                  / (1 - f.pct / 100 * (1 + f.tax_pct / 100))) / greatest(p_step, 1)) * greatest(p_step, 1))::bigint
    from payment_fees f where f.provider = p_provider and f.active), p_net)
$$;
revoke all on function onetrue.fee_gross(text, bigint, int) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Wompi: nuevo intento. Igual que en 0004, más la tarifa (solo tienda) congelada en el intento.
-- Los pesos se cobran enteros: la tarifa se redondea hacia arriba al peso (100 centavos).
-- ---------------------------------------------------------------------
create or replace function public.checkout_start_payment(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare
  o       orders%rowtype;
  v_ref   text;
  v_net   bigint;
  v_gross bigint;
begin
  select * into o from orders where id = p_id for update;
  if not found then return null; end if;
  if o.status = 'paid' then raise exception 'already_paid' using errcode = 'P0001'; end if;
  if o.status <> 'pending' or o.expires_at <= now() + interval '1 minute' then
    raise exception 'expired' using errcode = 'P0001';
  end if;
  if o.total_cop <= 0 then raise exception 'amount' using errcode = 'P0001'; end if;
  if o.pay_attempts >= 10 then raise exception 'attempts' using errcode = 'P0001'; end if;

  v_net := o.total_cop::bigint * 100;
  v_gross := case when o.kind = 'shop' then onetrue.fee_gross('wompi', v_net, 100) else v_net end;

  update orders set pay_attempts = pay_attempts + 1 where id = o.id returning pay_attempts into o.pay_attempts;
  v_ref := o.number || '-' || o.pay_attempts;
  insert into payment_refs (reference, order_id, amount_cop, provider, currency, amount_minor, fee_minor)
  values (v_ref, o.id, o.total_cop, 'wompi', 'COP', v_gross, v_gross - v_net);

  return jsonb_build_object(
    'order_id', o.id,
    'number', o.number,
    'kind', o.kind,
    'reference', v_ref,
    'amount_in_cents', v_gross,
    'fee_in_cents', v_gross - v_net,
    'currency', 'COP',
    'expires_at', o.expires_at,
    'customer', jsonb_build_object(
      'email', o.buyer ->> 'email', 'full_name', o.buyer ->> 'name', 'phone', o.buyer ->> 'phone',
      'doc_type', o.buyer ->> 'doc_type', 'doc', o.buyer ->> 'doc'),
    'ship_to', o.ship_to
  );
end $$;

-- ---------------------------------------------------------------------
-- Wompi: como en 0017, pero el monto esperado es el congelado en el intento (total + tarifa).
-- Intentos anteriores a 0018 no tienen amount_minor: se espera el total del pedido.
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
  pr       payment_refs%rowtype;
  o        orders%rowtype;
begin
  if v_txid is null or v_ref is null or v_status is null then
    raise exception 'tx' using errcode = 'P0001';
  end if;
  select * into pr from payment_refs where reference = v_ref and provider = 'wompi';
  if pr.reference is null or (p_order is not null and pr.order_id <> p_order) then
    raise exception 'reference' using errcode = 'P0001';
  end if;
  select * into o from orders where id = pr.order_id for update;

  return onetrue.payment_apply(
    o.id, 'wompi', v_txid, v_ref, v_method, v_status, v_cur, v_cents,
    coalesce(pr.amount_minor, o.total_cop::bigint * 100), 'COP',
    case when v_cur = 'COP' then coalesce(v_cents / 100, 0)::int else 0 end,
    p_source, p_tx, false);
end $$;

-- ---------------------------------------------------------------------
-- PayPal: como en 0017, más la tarifa. amount_minor = productos + envío + tarifa.
-- ---------------------------------------------------------------------
create or replace function public.paypal_start_payment(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare
  o         orders%rowtype;
  v_ref     text;
  v_items   bigint;
  v_missing int;
  v_ship    bigint;
  v_net     bigint;
  v_gross   bigint;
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
  select case when o.shipping_cop = 0 then 0 else m.price_usd_cents end into v_ship
  from shipping_methods m where m.code = o.shipping_method;
  if o.shipping_method is null then v_ship := 0; end if;
  if v_missing > 0 or v_ship is null or v_items <= 0 then
    raise exception 'usd_unavailable' using errcode = 'P0001';
  end if;
  v_net := v_items + v_ship;
  v_gross := onetrue.fee_gross('paypal', v_net, 1);

  update orders set pay_attempts = pay_attempts + 1 where id = o.id returning pay_attempts into o.pay_attempts;
  v_ref := o.number || '-' || o.pay_attempts;
  insert into payment_refs (reference, order_id, amount_cop, provider, currency, amount_minor, fee_minor)
  values (v_ref, o.id, o.total_cop, 'paypal', 'USD', v_gross, v_gross - v_net);

  return jsonb_build_object(
    'order_id', o.id, 'number', o.number, 'reference', v_ref,
    'amount_minor', v_gross, 'items_minor', v_items, 'shipping_minor', v_ship, 'fee_minor', v_gross - v_net,
    'currency', 'USD', 'expires_at', o.expires_at);
end $$;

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
                    else jsonb_build_object('status', lp.status, 'method', lp.method, 'at', lp.updated_at,
                                            'provider', lp.provider, 'currency', lp.currency,
                                            'amount_minor', lp.amount_minor, 'fee_minor', lp.fee_minor) end,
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
  left join lateral (select p.status, p.method, p.updated_at, p.provider, p.currency, p.amount_minor,
                            coalesce(pr.fee_minor, 0) as fee_minor
                     from payments p left join payment_refs pr on pr.reference = p.reference
                     where p.order_id = o.id
                     order by p.updated_at desc limit 1) lp on true
  where o.id = p_id
$$;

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
    'hold_minutes', 15,
    -- Tarifa de pago por medio: el carrito la muestra antes de pagar (la cifra final la fija el servidor)
    'fees', coalesce((select jsonb_object_agg(f.provider, jsonb_build_object(
              'pct', f.pct, 'fixed_minor', f.fixed_minor, 'tax_pct', f.tax_pct))
            from payment_fees f where f.active), '{}'::jsonb)
  )
$$;

create or replace function onetrue.mail_order_data(p_order uuid)
returns jsonb language sql stable set search_path = onetrue, public as $$
  select jsonb_build_object(
    'number', o.number, 'kind', o.kind, 'status', o.status, 'paid_at', o.paid_at,
    'buyer', jsonb_build_object('name', o.buyer ->> 'name', 'email', o.buyer ->> 'email', 'phone', o.buyer ->> 'phone'),
    'ship_to', o.ship_to, 'shipping_method', o.shipping_method,
    'subtotal_cop', o.subtotal_cop, 'shipping_cop', o.shipping_cop, 'total_cop', o.total_cop,
    'carrier', o.carrier, 'tracking', o.tracking, 'needs_review', o.needs_review,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('name', p.name ->> 'es', 'sku', v.sku, 'size', v.size, 'qty', oi.qty, 'unit_price_cop', oi.unit_price_cop) order by v.sku)
      from order_items oi join product_variants v on v.id = oi.variant_id join products p on p.id = v.product_id
      where oi.order_id = o.id), '[]'::jsonb),
    -- Pago aprobado: lo que se cobró de verdad (moneda, monto y tarifa de pago)
    'paid', (select jsonb_build_object('provider', p.provider, 'currency', p.currency,
                                       'amount_minor', p.amount_minor, 'fee_minor', coalesce(pr.fee_minor, 0))
             from payments p left join payment_refs pr on pr.reference = p.reference
             where p.order_id = o.id and p.status = 'approved' order by p.updated_at desc limit 1),
    'preorder', exists (select 1 from order_items oi join product_variants v on v.id = oi.variant_id join products p on p.id = v.product_id
                        where oi.order_id = o.id and p.sale_mode = 'preorder')
  )
  from orders o where o.id = p_order
$$;
revoke all on function onetrue.mail_order_data(uuid) from public, anon, authenticated;

revoke all on function public.checkout_start_payment(uuid) from public, anon, authenticated;
revoke all on function public.confirm_payment(jsonb, text, uuid) from public, anon, authenticated;
revoke all on function public.paypal_start_payment(uuid) from public, anon, authenticated;
revoke all on function public.checkout_get_order(uuid) from public, anon, authenticated;
revoke all on function public.shop_catalog() from public, anon, authenticated;
grant execute on function public.checkout_start_payment(uuid) to service_role;
grant execute on function public.confirm_payment(jsonb, text, uuid) to service_role;
grant execute on function public.paypal_start_payment(uuid) to service_role;
grant execute on function public.checkout_get_order(uuid) to service_role;
grant execute on function public.shop_catalog() to service_role;
