-- =====================================================================
-- One True · Correos transaccionales (Resend)
-- Va después de 0008_conciliacion.sql. Se puede correr varias veces.
--
-- Un correo por pedido y tipo, nunca dos: el pago puede llegar a la vez por webhook, por la
-- pantalla de resultado y por la conciliación; solo el primero que "reclama" el correo lo envía.
--
--   mail_claim(pedido, tipo)     reserva el envío y devuelve los datos para la plantilla (o null)
--   mail_done(id, proveedor, error)   resultado del envío
--   mail_retry_candidates()      fallidos para reintentar (máx. 5 intentos) y envíos colgados
--
-- Tipos: order_paid (comprador) · sale_notice (One True) · order_shipped (comprador)
-- =====================================================================
set search_path = onetrue, public;

create table if not exists mail_log (
  id          bigint generated always as identity primary key,
  order_id    uuid not null references orders(id) on delete cascade,
  kind        text not null check (kind in ('order_paid', 'sale_notice', 'order_shipped')),
  status      text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
  attempts    int not null default 1,
  provider_id text,
  error       text,
  claimed_at  timestamptz not null default now(),
  sent_at     timestamptz,
  unique (order_id, kind)
);
alter table mail_log enable row level security;
revoke all on mail_log from anon, authenticated;

-- Datos de un pedido para las plantillas (con datos personales: solo los usa el Worker)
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
    'preorder', exists (select 1 from order_items oi join product_variants v on v.id = oi.variant_id join products p on p.id = v.product_id
                        where oi.order_id = o.id and p.sale_mode = 'preorder')
  )
  from orders o where o.id = p_order
$$;

-- Reserva el envío. Devuelve {id, data} si este llamado debe enviarlo; null si ya se envió o se está enviando.
-- Un fallido se puede volver a reclamar pasados 5 min (máx. 5 intentos); uno colgado en "sending", pasados 15.
create or replace function public.mail_claim(p_order uuid, p_kind text)
returns jsonb
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare
  v_id bigint;
  o    orders%rowtype;
begin
  select * into o from orders where id = p_order;
  if not found or o.kind <> 'shop' then return null; end if;
  -- Solo pedidos pagados (o devueltos después, para no reenviar nada) generan correos
  if p_kind in ('order_paid', 'sale_notice') and o.status <> 'paid' then return null; end if;
  if p_kind = 'order_shipped' and (o.status <> 'paid' or o.fulfillment <> 'shipped' or o.tracking is null) then return null; end if;

  insert into mail_log (order_id, kind) values (p_order, p_kind)
  on conflict (order_id, kind) do update
    set attempts = mail_log.attempts + 1, status = 'sending', claimed_at = now(), error = null
    where (mail_log.status = 'failed' and mail_log.attempts < 5 and mail_log.claimed_at < now() - interval '5 minutes')
       or (mail_log.status = 'sending' and mail_log.claimed_at < now() - interval '15 minutes')
  returning id into v_id;
  if v_id is null then return null; end if;
  return jsonb_build_object('id', v_id, 'kind', p_kind, 'data', mail_order_data(p_order));
end $$;

create or replace function public.mail_done(p_id bigint, p_provider_id text, p_error text)
returns void
language sql
security definer
set search_path = onetrue, public
as $$
  update mail_log set
    status = case when p_error is null then 'sent' else 'failed' end,
    provider_id = coalesce(left(p_provider_id, 100), provider_id),
    error = left(p_error, 500),
    sent_at = case when p_error is null then now() else sent_at end
  where id = p_id
$$;

-- Para el cron: correos que conviene reintentar
create or replace function public.mail_retry_candidates()
returns jsonb
language sql
stable
security definer
set search_path = onetrue, public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('order_id', order_id, 'kind', kind, 'attempts', attempts)), '[]'::jsonb)
  from (select order_id, kind, attempts from mail_log
        where (status = 'failed' and attempts < 5 and claimed_at < now() - interval '5 minutes')
           or (status = 'sending' and claimed_at < now() - interval '15 minutes')
        order by claimed_at limit 20) x
$$;

revoke all on function onetrue.mail_order_data(uuid) from public;
do $$
declare f text;
begin
  foreach f in array array['public.mail_claim(uuid, text)', 'public.mail_done(bigint, text, text)', 'public.mail_retry_candidates()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
