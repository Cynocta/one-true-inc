-- =====================================================================
-- One True · Correos en el panel: copia de cada envío y eventos de entrega (Resend)
-- Va después de 0009_correos.sql. Se puede correr varias veces.
--
--   mail_content(id, …)          guarda la copia exacta del correo antes de enviarlo
--   mail_event(proveedor_id, …)  aplica un evento del webhook de Resend (entregado, rebotado, spam, abierto…)
--   admin_mails(…)               lista para el panel (ops+), sin el cuerpo del correo
--   admin_mail(id)               detalle con el contenido (ops+, queda en la bitácora)
-- =====================================================================
set search_path = onetrue, public;

alter table mail_log add column if not exists to_email text;
alter table mail_log add column if not exists original_to text;     -- en pruebas: a quién iba antes de redirigir
alter table mail_log add column if not exists from_email text;
alter table mail_log add column if not exists subject text;
alter table mail_log add column if not exists html text;
alter table mail_log add column if not exists text_body text;
alter table mail_log add column if not exists last_event text;
alter table mail_log add column if not exists last_event_at timestamptz;
alter table mail_log add column if not exists events jsonb not null default '[]'::jsonb;
create index if not exists mail_log_provider on mail_log (provider_id);
create index if not exists mail_log_recent on mail_log (claimed_at desc);

-- Copia del correo tal como se va a enviar (la escribe el Worker justo antes de llamar a Resend)
create or replace function public.mail_content(p_id bigint, p_to text, p_original_to text, p_from text, p_subject text, p_html text, p_text text)
returns void
language sql
security definer
set search_path = onetrue, public
as $$
  update mail_log set to_email = left(p_to, 254), original_to = left(p_original_to, 254), from_email = left(p_from, 254),
                      subject = left(p_subject, 300), html = left(p_html, 200000), text_body = left(p_text, 50000)
  where id = p_id
$$;

-- Evento de Resend. Devuelve lo necesario para alertar (o null si el correo no es nuestro).
-- El estado "más fuerte" gana: un rebote no se pisa con un "abierto" que llegue después.
create or replace function public.mail_event(p_provider_id text, p_type text, p_at timestamptz, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare
  m     mail_log%rowtype;
  v_ev  text := replace(coalesce(p_type, ''), 'email.', '');
  rank  jsonb := '{"sent":1,"delivery_delayed":2,"delivered":3,"opened":4,"clicked":5,"complained":8,"bounced":9}';
begin
  if v_ev not in ('sent', 'delivered', 'delivery_delayed', 'opened', 'clicked', 'bounced', 'complained') then return null; end if;
  select * into m from mail_log where provider_id = p_provider_id for update;
  if not found then return null; end if;
  -- Mismo evento repetido (Resend reintenta): no se duplica en el historial
  if m.events @> jsonb_build_array(jsonb_build_object('type', v_ev, 'at', p_at)) then
    return jsonb_build_object('order_id', m.order_id, 'kind', m.kind, 'event', v_ev, 'repeated', true);
  end if;
  update mail_log set
    events = events || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('type', v_ev, 'at', p_at, 'detail', p_data))),
    last_event = case when coalesce((rank ->> v_ev)::int, 0) >= coalesce((rank ->> last_event)::int, 0) then v_ev else last_event end,
    last_event_at = case when coalesce((rank ->> v_ev)::int, 0) >= coalesce((rank ->> last_event)::int, 0) then p_at else last_event_at end
  where id = m.id;
  return jsonb_build_object('order_id', m.order_id, 'kind', m.kind, 'event', v_ev, 'to', m.to_email,
                            'number', (select number from orders where id = m.order_id), 'repeated', false);
end $$;

-- ---------------------------------------------------------------------
-- Panel. p_filter: todos | fallidos | rebotados | pendientes
-- ---------------------------------------------------------------------
create or replace function public.admin_mails(p_session text, p_filter text default 'todos', p_search text default null, p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare v_q text := nullif(trim(p_search), '');
begin
  perform require_staff(p_session, 'ops');
  return jsonb_build_object(
    'counts', (select jsonb_build_object(
        'fallidos', count(*) filter (where status = 'failed'),
        'rebotados', count(*) filter (where last_event in ('bounced', 'complained')),
        'pendientes', count(*) filter (where status = 'sending'))
      from mail_log),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'kind', m.kind, 'status', m.status, 'to', m.to_email, 'original_to', m.original_to,
        'subject', m.subject, 'attempts', m.attempts, 'error', m.error, 'sent_at', m.sent_at, 'claimed_at', m.claimed_at,
        'last_event', m.last_event, 'last_event_at', m.last_event_at, 'order', o.number, 'order_id', m.order_id)
        order by m.claimed_at desc)
      from (
        select m.* from mail_log m join orders o on o.id = m.order_id
        where case coalesce(p_filter, 'todos')
                when 'fallidos' then m.status = 'failed'
                when 'rebotados' then m.last_event in ('bounced', 'complained')
                when 'pendientes' then m.status = 'sending'
                else true end
          and (v_q is null or o.number ilike '%' || v_q || '%' or m.to_email ilike '%' || v_q || '%'
               or m.original_to ilike '%' || v_q || '%' or m.subject ilike '%' || v_q || '%')
        order by m.claimed_at desc
        limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
      ) m join orders o on o.id = m.order_id), '[]'::jsonb)
  );
end $$;

create or replace function public.admin_mail(p_session text, p_id bigint)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare
  st staff%rowtype;
  m  mail_log%rowtype;
begin
  st := require_staff(p_session, 'ops');
  select * into m from mail_log where id = p_id;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  perform audit(st.user_id, 'mail.view', 'order', m.order_id, jsonb_build_object('mail', m.id, 'kind', m.kind));
  return jsonb_build_object(
    'id', m.id, 'kind', m.kind, 'status', m.status, 'to', m.to_email, 'original_to', m.original_to, 'from', m.from_email,
    'subject', m.subject, 'html', m.html, 'text', m.text_body, 'attempts', m.attempts, 'error', m.error,
    'provider_id', m.provider_id, 'sent_at', m.sent_at, 'claimed_at', m.claimed_at,
    'last_event', m.last_event, 'last_event_at', m.last_event_at, 'events', m.events,
    'order', (select number from orders where id = m.order_id), 'order_id', m.order_id);
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.mail_content(bigint, text, text, text, text, text, text)', 'public.mail_event(text, text, timestamptz, jsonb)',
    'public.admin_mails(text, text, text, int, int)', 'public.admin_mail(text, bigint)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
