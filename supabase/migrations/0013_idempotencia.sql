-- =====================================================================
-- One True · Pedidos idempotentes (docs/plan-contingencia.md §4.4, bloque C3)
-- Va después de 0012_timeouts.sql. Se puede correr varias veces.
--
-- El navegador manda una llave (UUID) por cada intento de compra y, si la red se corta, reintenta
-- con la MISMA llave. Si el servidor ya había creado el pedido, se devuelve ese pedido (su estado
-- actual) en vez de crear otro y reservar el stock dos veces.
--
-- No se tocan shop_create_order ni checkout_create_order: estas funciones las envuelven.
-- Concurrencia: dos peticiones con la misma llave se ponen en fila (pg_advisory_xact_lock), así
-- que nunca hay dos pedidos para una llave. Un error (agotado, datos malos) no guarda nada: el
-- comprador puede reintentar con la misma llave.
-- =====================================================================
set search_path = onetrue, public;

create table if not exists order_requests (
  key        uuid primary key,
  order_id   uuid not null references orders(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists order_requests_created on order_requests (created_at);
alter table order_requests enable row level security;   -- sin políticas: solo service_role (0011)
revoke all on order_requests from public, anon, authenticated;

-- Pedido ya creado con esta llave, o null. Bloquea la llave hasta el fin de la transacción.
create or replace function onetrue.order_request_take(p_key uuid)
returns uuid
language plpgsql
set search_path = onetrue, public
as $$
declare v uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('order_request:' || p_key::text, 0));
  select order_id into v from order_requests where key = p_key;
  -- Limpieza barata (índice por fecha): las llaves solo sirven para reintentos de segundos
  delete from order_requests where created_at < now() - interval '2 days';
  return v;
end $$;

create or replace function public.shop_create_order_once(
  p_key      uuid,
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
declare v_prev uuid; v_res jsonb;
begin
  if p_key is null then raise exception 'idempotency' using errcode = 'P0001'; end if;
  v_prev := order_request_take(p_key);
  if v_prev is not null then
    return public.checkout_get_order(v_prev) || jsonb_build_object('replayed', true);
  end if;
  v_res := public.shop_create_order(p_items, p_buyer, p_shipping, p_replace, p_utm, p_ip_hash);
  insert into order_requests (key, order_id) values (p_key, (v_res ->> 'id')::uuid);
  return v_res;
end $$;

create or replace function public.checkout_create_order_once(
  p_key     uuid,
  p_event   text,
  p_zone    text,
  p_units   text[] default null,
  p_qty     int default null,
  p_addons  jsonb default '{}'::jsonb,
  p_buyer   jsonb default '{}'::jsonb,
  p_replace uuid default null,
  p_utm     jsonb default null,
  p_ip_hash text default null
)
returns jsonb
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare v_prev uuid; v_res jsonb;
begin
  if p_key is null then raise exception 'idempotency' using errcode = 'P0001'; end if;
  v_prev := order_request_take(p_key);
  if v_prev is not null then
    return public.checkout_get_order(v_prev) || jsonb_build_object('replayed', true);
  end if;
  v_res := public.checkout_create_order(p_event, p_zone, p_units, p_qty, p_addons, p_buyer, p_replace, p_utm, p_ip_hash);
  insert into order_requests (key, order_id) values (p_key, (v_res ->> 'id')::uuid);
  return v_res;
end $$;

revoke all on function onetrue.order_request_take(uuid) from public;
revoke all on function public.shop_create_order_once(uuid, jsonb, jsonb, jsonb, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.checkout_create_order_once(uuid, text, text, text[], int, jsonb, jsonb, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.shop_create_order_once(uuid, jsonb, jsonb, jsonb, uuid, jsonb, text) to service_role;
grant execute on function public.checkout_create_order_once(uuid, text, text, text[], int, jsonb, jsonb, uuid, jsonb, text) to service_role;
grant select, insert, delete on order_requests to service_role;
