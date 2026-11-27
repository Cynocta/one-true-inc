-- =====================================================================
-- One True · Monitoreo y alertas (docs/monitoreo.md, etapa M1)
-- Va después de 0004_pagos.sql. Se puede correr varias veces.
--
--   ops_record(...)            guarda un evento y decide si hay que avisar (agrupa repetidos)
--   ops_ping()                 lo usa /api/health para saber si la base responde
--   ops_pending_payments(min)  pagos que Wompi tiene en PENDING hace demasiado (lo revisa el cron)
--
-- Un evento "abierto" se identifica por (code, dedupe_key). Si se repite dentro de la ventana
-- de su nivel, solo suma al contador; cuando vence la ventana se vuelve a avisar con el total.
-- =====================================================================
set search_path = onetrue, public;

create table if not exists ops_events (
  id           bigint generated always as identity primary key,
  code         text not null,                   -- payment.amount_mismatch, api.exception…
  level        text not null check (level in ('critical', 'warning', 'info')),
  dedupe_key   text not null default '',        -- p. ej. el pedido; '' = uno solo por código
  title        text not null,
  message      text,
  data         jsonb,
  order_id     uuid references orders(id) on delete set null,
  count        int not null default 1,          -- total de veces
  unsent       int not null default 0,          -- veces desde el último aviso
  first_at     timestamptz not null default now(),
  last_at      timestamptz not null default now(),
  notified_at  timestamptz,
  resolved_at  timestamptz
);
create unique index if not exists ops_events_open on ops_events (code, dedupe_key) where resolved_at is null;
create index if not exists ops_events_recent on ops_events (last_at desc);
alter table ops_events enable row level security;

-- ---------------------------------------------------------------------
-- Guarda el evento. Devuelve {"notify": bool, "count": n_desde_el_ultimo_aviso, "id": …}.
-- Ventana sin repetir aviso: crítico 15 min, atención 60 min, info nunca (va al resumen).
-- Un evento sin novedad por más de 24 h se considera cerrado y empieza uno nuevo.
-- ---------------------------------------------------------------------
create or replace function public.ops_record(
  p_code text, p_level text, p_title text,
  p_message text default null, p_data jsonb default null, p_order uuid default null, p_key text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare
  e       ops_events%rowtype;
  v_win   interval := case p_level when 'critical' then interval '15 minutes' when 'warning' then interval '60 minutes' end;
  v_send  boolean;
begin
  update ops_events set resolved_at = now()
  where code = p_code and dedupe_key = coalesce(p_key, '') and resolved_at is null and last_at < now() - interval '24 hours';

  insert into ops_events (code, level, dedupe_key, title, message, data, order_id, unsent)
  values (p_code, p_level, coalesce(p_key, ''), left(p_title, 200), left(p_message, 2000), p_data, p_order, 1)
  on conflict (code, dedupe_key) where resolved_at is null do update
    set count = ops_events.count + 1, unsent = ops_events.unsent + 1, last_at = now(),
        level = excluded.level, message = excluded.message, data = excluded.data,
        order_id = coalesce(excluded.order_id, ops_events.order_id)
  returning * into e;

  v_send := v_win is not null and (e.notified_at is null or e.notified_at < now() - v_win);
  if v_send then
    update ops_events set notified_at = now(), unsent = 0 where id = e.id;
  end if;
  return jsonb_build_object('notify', v_send, 'count', e.unsent, 'total', e.count, 'id', e.id);
end $$;

create or replace function public.ops_ping()
returns int language sql stable security definer set search_path = onetrue, public as $$ select 1 $$;

-- Pagos en PENDING hace más de p_minutes (PSE o Bancolombia sin respuesta del banco)
create or replace function public.ops_pending_payments(p_minutes int default 60)
returns jsonb
language sql
stable
security definer
set search_path = onetrue, public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'order_id', o.id, 'number', o.number, 'reference', p.reference, 'tx', p.provider_ref,
    'method', p.method, 'since', p.created_at, 'total_cop', o.total_cop)), '[]'::jsonb)
  from payments p join orders o on o.id = p.order_id
  where p.status = 'pending' and p.created_at < now() - make_interval(mins => p_minutes)
    and o.status = 'pending'
$$;

revoke all on function public.ops_record(text, text, text, text, jsonb, uuid, text) from public, anon, authenticated;
revoke all on function public.ops_ping() from public, anon, authenticated;
revoke all on function public.ops_pending_payments(int) from public, anon, authenticated;
grant execute on function public.ops_record(text, text, text, text, jsonb, uuid, text) to service_role;
grant execute on function public.ops_ping() to service_role;
grant execute on function public.ops_pending_payments(int) to service_role;
