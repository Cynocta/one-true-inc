-- =====================================================================
-- One True · Acceso al panel (docs/panel-seguridad.md)
-- Va después de 0005_monitoreo.sql. Se puede correr varias veces.
--
-- Supabase Auth verifica contraseña y TOTP; el Worker crea una sesión propia del panel.
-- El navegador solo tiene una cookie con un token aleatorio; aquí se guarda su SHA-256.
-- TODA función del panel recibe ese hash y lo valida con onetrue.require_staff(): aunque el
-- Worker olvidara una revisión, la base no responde sin sesión válida y rol suficiente.
--
-- Roles (de más a menos): owner (Cynocta) > admin (One True) > ops (despacho, inventario)
--                         > door (puerta) > readonly
-- =====================================================================
set search_path = onetrue, public;

-- ---------- Personal ----------
alter table staff add column if not exists email citext;
alter table staff add column if not exists active boolean not null default true;
alter table staff add column if not exists allow_mfa_enroll boolean not null default false;
alter table staff add column if not exists mfa_enrolled_at timestamptz;
alter table staff add column if not exists last_login_at timestamptz;
alter table staff add column if not exists created_at timestamptz not null default now();
alter table staff add column if not exists created_by uuid;
alter table staff drop constraint if exists staff_role_check;
do $$ begin
  alter table staff add constraint staff_role_check check (role in ('owner', 'admin', 'ops', 'door', 'fighter', 'readonly'));
exception when duplicate_object then null; end $$;
create unique index if not exists staff_email on staff (email);
-- El usuario de Supabase Auth: si se borra allá, se borra el acceso aquí
do $$ begin
  alter table staff add constraint staff_user_fk foreign key (user_id) references auth.users(id) on delete cascade;
exception when duplicate_object then null; end $$;
alter table staff enable row level security;
alter table audit_log enable row level security;

-- ---------- Sesiones del panel ----------
create table if not exists staff_sessions (
  id           uuid primary key default gen_random_uuid(),
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  user_id      uuid not null references staff(user_id) on delete cascade,
  ip_hash      text,
  user_agent   text,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null,
  revoked_at   timestamptz
);
create index if not exists staff_sessions_user on staff_sessions (user_id) where revoked_at is null;
alter table staff_sessions enable row level security;

-- ---------- Intentos de inicio de sesión ----------
create table if not exists login_attempts (
  id       bigint generated always as identity primary key,
  email    citext,
  ip_hash  text,
  ok       boolean not null,
  reason   text,
  at       timestamptz not null default now()
);
create index if not exists login_attempts_email on login_attempts (email, at desc);
create index if not exists login_attempts_ip on login_attempts (ip_hash, at desc);
alter table login_attempts enable row level security;

-- Nadie entra a estas tablas por la API pública
revoke all on staff, staff_sessions, login_attempts, audit_log from anon, authenticated;

-- ---------------------------------------------------------------------
-- Internas
-- ---------------------------------------------------------------------
create or replace function onetrue.role_rank(p_role text) returns int language sql immutable as $$
  select case p_role when 'owner' then 50 when 'admin' then 40 when 'ops' then 30 when 'door' then 20
                     when 'readonly' then 10 when 'fighter' then 5 else 0 end
$$;

create or replace function onetrue.audit(p_staff uuid, p_action text, p_entity text default null, p_entity_id uuid default null, p_data jsonb default null)
returns void language sql as $$
  insert into audit_log (staff_id, action, entity, entity_id, data) values (p_staff, p_action, p_entity, p_entity_id, p_data)
$$;

-- Valida la sesión y el rol. Lanza 'unauthorized' (sin sesión válida) o 'forbidden' (rol insuficiente).
-- Inactividad máxima 30 min; vida máxima la fija expires_at (12 h).
create or replace function onetrue.require_staff(p_session text, p_min_role text default 'readonly')
returns staff language plpgsql as $$
declare
  ses staff_sessions%rowtype;
  st  staff%rowtype;
begin
  if p_session is null or p_session !~ '^[0-9a-f]{64}$' then raise exception 'unauthorized' using errcode = 'P0001'; end if;
  select * into ses from staff_sessions where token_hash = p_session;
  if not found or ses.revoked_at is not null or ses.expires_at <= now() or ses.last_seen_at <= now() - interval '30 minutes' then
    raise exception 'unauthorized' using errcode = 'P0001';
  end if;
  select * into st from staff where user_id = ses.user_id;
  if not found or not st.active or st.mfa_enrolled_at is null then
    update staff_sessions set revoked_at = now() where id = ses.id;
    raise exception 'unauthorized' using errcode = 'P0001';
  end if;
  if onetrue.role_rank(st.role) < onetrue.role_rank(p_min_role) then raise exception 'forbidden' using errcode = 'P0001'; end if;
  if ses.last_seen_at < now() - interval '1 minute' then
    update staff_sessions set last_seen_at = now() where id = ses.id;
  end if;
  return st;
end $$;

-- ---------------------------------------------------------------------
-- Inicio de sesión (las llama el Worker con la llave de servicio)
-- ---------------------------------------------------------------------

-- Antes de intentar: bloquea si hubo demasiados fallos (5 por correo o 20 por conexión en 15 min)
create or replace function public.admin_login_gate(p_email text, p_ip_hash text)
returns void language plpgsql security definer set search_path = onetrue, public as $$
begin
  if (select count(*) from login_attempts where email = lower(p_email)::citext and not ok and at > now() - interval '15 minutes') >= 5
     or (select count(*) from login_attempts where ip_hash = p_ip_hash and not ok and at > now() - interval '15 minutes') >= 20 then
    raise exception 'locked' using errcode = 'P0001';
  end if;
end $$;

-- Registra el resultado. Devuelve cuántos fallos lleva ese correo en 15 min (para alertar).
create or replace function public.admin_login_record(p_email text, p_ip_hash text, p_ok boolean, p_reason text)
returns int language plpgsql security definer set search_path = onetrue, public as $$
declare v_n int;
begin
  insert into login_attempts (email, ip_hash, ok, reason) values (lower(p_email)::citext, p_ip_hash, p_ok, left(p_reason, 60));
  delete from login_attempts where at < now() - interval '90 days';
  select count(*) into v_n from login_attempts where email = lower(p_email)::citext and not ok and at > now() - interval '15 minutes';
  return v_n;
end $$;

-- ¿Este usuario de Supabase Auth es personal activo? null si no.
create or replace function public.admin_staff_for_login(p_user_id uuid)
returns jsonb language sql stable security definer set search_path = onetrue, public as $$
  select jsonb_build_object('role', role, 'name', name, 'allow_mfa_enroll', allow_mfa_enroll, 'mfa_enrolled', mfa_enrolled_at is not null)
  from staff where user_id = p_user_id and active
$$;

-- Primera vinculación de la app autenticadora: solo si un admin la habilitó
create or replace function public.admin_mfa_enrolled(p_user_id uuid)
returns void language plpgsql security definer set search_path = onetrue, public as $$
begin
  update staff set mfa_enrolled_at = now(), allow_mfa_enroll = false
  where user_id = p_user_id and active and allow_mfa_enroll;
  if not found then raise exception 'forbidden' using errcode = 'P0001'; end if;
  perform audit(p_user_id, 'mfa.enrolled', 'staff', p_user_id);
end $$;

-- Crea la sesión del panel. Solo con nivel aal2 (contraseña + TOTP verificados por Supabase Auth).
-- Máximo 5 sesiones vivas por persona (se cierran las más viejas).
create or replace function public.admin_session_create(p_user_id uuid, p_aal text, p_token_hash text, p_ip_hash text, p_user_agent text)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare
  st       staff%rowtype;
  v_new_ip boolean;
begin
  if p_aal is distinct from 'aal2' then raise exception 'mfa_required' using errcode = 'P0001'; end if;
  select * into st from staff where user_id = p_user_id and active;
  if not found or st.mfa_enrolled_at is null then raise exception 'unauthorized' using errcode = 'P0001'; end if;

  v_new_ip := not exists (select 1 from staff_sessions where user_id = p_user_id and ip_hash = p_ip_hash
                          and created_at > now() - interval '30 days');
  insert into staff_sessions (token_hash, user_id, ip_hash, user_agent, expires_at)
  values (p_token_hash, p_user_id, p_ip_hash, left(p_user_agent, 300), now() + interval '12 hours');
  update staff_sessions set revoked_at = now()
  where id in (select id from staff_sessions where user_id = p_user_id and revoked_at is null and expires_at > now()
               order by created_at desc offset 5);
  update staff set last_login_at = now() where user_id = p_user_id;
  perform audit(p_user_id, 'login', 'staff', p_user_id, jsonb_build_object('new_ip', v_new_ip));
  return jsonb_build_object('name', st.name, 'role', st.role, 'email', st.email, 'new_ip', v_new_ip);
end $$;

create or replace function public.admin_logout(p_session text)
returns void language plpgsql security definer set search_path = onetrue, public as $$
begin
  update staff_sessions set revoked_at = now() where token_hash = p_session and revoked_at is null;
end $$;

create or replace function public.admin_me(p_session text)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare st staff%rowtype;
begin
  st := require_staff(p_session);
  return jsonb_build_object('user_id', st.user_id, 'name', st.name, 'email', st.email, 'role', st.role);
end $$;

-- ---------------------------------------------------------------------
-- Personal (gestión desde el panel)
-- owner puede todo; admin puede invitar y editar ops / door / readonly; nadie se edita a sí mismo.
-- ---------------------------------------------------------------------
create or replace function onetrue.can_manage(p_actor staff, p_role text) returns boolean language sql immutable as $$
  select p_actor.role = 'owner' or (p_actor.role = 'admin' and onetrue.role_rank(p_role) < onetrue.role_rank('admin'))
$$;

create or replace function public.admin_staff_list(p_session text)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
begin
  perform require_staff(p_session, 'admin');
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', s.user_id, 'name', s.name, 'email', s.email, 'role', s.role, 'active', s.active,
      'mfa', s.mfa_enrolled_at is not null, 'pending_mfa', s.allow_mfa_enroll, 'last_login_at', s.last_login_at,
      'sessions', (select count(*) from staff_sessions x where x.user_id = s.user_id and x.revoked_at is null
                   and x.expires_at > now() and x.last_seen_at > now() - interval '30 minutes')
    ) order by role_rank(s.role) desc, s.name)
    from staff s), '[]'::jsonb);
end $$;

-- Alta: el Worker ya creó el usuario en Supabase Auth (contraseña temporal); aquí se le da acceso.
create or replace function public.admin_staff_add(p_session text, p_user_id uuid, p_email text, p_name text, p_role text)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare actor staff%rowtype;
begin
  actor := require_staff(p_session, 'admin');
  if p_role not in ('owner', 'admin', 'ops', 'door', 'readonly') or not can_manage(actor, p_role) then
    raise exception 'forbidden' using errcode = 'P0001';
  end if;
  if char_length(trim(coalesce(p_name, ''))) not between 2 and 80 then raise exception 'name' using errcode = 'P0001'; end if;
  insert into staff (user_id, name, email, role, active, allow_mfa_enroll, created_by)
  values (p_user_id, trim(p_name), lower(p_email), p_role, true, true, actor.user_id);
  perform audit(actor.user_id, 'staff.add', 'staff', p_user_id, jsonb_build_object('email', lower(p_email), 'role', p_role));
  return jsonb_build_object('user_id', p_user_id, 'role', p_role);
end $$;

-- Cambios: rol, activar/desactivar, reiniciar TOTP. Desactivar o reiniciar cierra sus sesiones.
create or replace function public.admin_staff_update(p_session text, p_user_id uuid, p_role text default null, p_active boolean default null, p_reset_mfa boolean default false)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare
  actor  staff%rowtype;
  target staff%rowtype;
begin
  actor := require_staff(p_session, 'admin');
  if p_user_id = actor.user_id then raise exception 'self' using errcode = 'P0001'; end if;
  select * into target from staff where user_id = p_user_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if not can_manage(actor, target.role) or (p_role is not null and (p_role not in ('owner', 'admin', 'ops', 'door', 'readonly') or not can_manage(actor, p_role))) then
    raise exception 'forbidden' using errcode = 'P0001';
  end if;
  -- Nunca dejar el sistema sin un owner activo
  if target.role = 'owner' and (p_role is distinct from null and p_role <> 'owner' or p_active is false)
     and (select count(*) from staff where role = 'owner' and active and user_id <> target.user_id) = 0 then
    raise exception 'last_owner' using errcode = 'P0001';
  end if;

  update staff set role = coalesce(p_role, role), active = coalesce(p_active, active),
                   allow_mfa_enroll = case when p_reset_mfa then true else allow_mfa_enroll end,
                   mfa_enrolled_at = case when p_reset_mfa then null else mfa_enrolled_at end
  where user_id = p_user_id;
  if p_active is false or p_reset_mfa or p_role is not null then
    update staff_sessions set revoked_at = now() where user_id = p_user_id and revoked_at is null;
  end if;
  perform audit(actor.user_id, 'staff.update', 'staff', p_user_id,
                jsonb_strip_nulls(jsonb_build_object('role', p_role, 'active', p_active, 'reset_mfa', nullif(p_reset_mfa, false))));
  return jsonb_build_object('user_id', p_user_id, 'email', target.email);
end $$;

-- Arranque: crea el primer owner. Solo funciona si todavía no hay ningún owner.
-- Uso (SQL Editor, una vez): select public.admin_bootstrap_owner('correo@cynocta.com', 'Nombre');
-- El usuario debe existir antes en Authentication > Users.
create or replace function public.admin_bootstrap_owner(p_email text, p_name text)
returns text language plpgsql security definer set search_path = onetrue, public as $$
declare v_user uuid;
begin
  if exists (select 1 from staff where role = 'owner') then raise exception 'ya existe un owner' using errcode = 'P0001'; end if;
  select id into v_user from auth.users where lower(email) = lower(p_email);
  if v_user is null then raise exception 'primero crea el usuario en Authentication > Users' using errcode = 'P0001'; end if;
  insert into staff (user_id, name, email, role, active, allow_mfa_enroll) values (v_user, p_name, lower(p_email), 'owner', true, true)
  on conflict (user_id) do update set role = 'owner', active = true, allow_mfa_enroll = true, mfa_enrolled_at = null;
  perform audit(v_user, 'staff.bootstrap_owner', 'staff', v_user);
  return 'listo: inicia sesión en /admin y vincula tu app autenticadora';
end $$;

-- Cambio de contraseña hecho por la misma persona: queda en la bitácora y cierra sus otras sesiones
create or replace function public.admin_password_changed(p_session text)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare st staff%rowtype;
begin
  st := require_staff(p_session);
  update staff_sessions set revoked_at = now() where user_id = st.user_id and revoked_at is null and token_hash <> p_session;
  perform audit(st.user_id, 'password.changed', 'staff', st.user_id);
  return jsonb_build_object('email', st.email, 'name', st.name);
end $$;

-- Limpieza (la llama el cron): sesiones e intentos viejos
create or replace function public.admin_cleanup()
returns void language sql security definer set search_path = onetrue, public as $$
  delete from staff_sessions where coalesce(revoked_at, expires_at) < now() - interval '30 days';
  delete from login_attempts where at < now() - interval '90 days';
$$;

-- ---------- Permisos ----------
revoke all on function onetrue.require_staff(text, text) from public;
revoke all on function onetrue.audit(uuid, text, text, uuid, jsonb) from public;
do $$
declare f text;
begin
  foreach f in array array[
    'public.admin_login_gate(text, text)', 'public.admin_login_record(text, text, boolean, text)',
    'public.admin_staff_for_login(uuid)', 'public.admin_mfa_enrolled(uuid)',
    'public.admin_session_create(uuid, text, text, text, text)', 'public.admin_logout(text)', 'public.admin_me(text)',
    'public.admin_staff_list(text)', 'public.admin_staff_add(text, uuid, text, text, text)',
    'public.admin_staff_update(text, uuid, text, boolean, boolean)', 'public.admin_cleanup()',
    'public.admin_password_changed(text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  -- El arranque solo desde el SQL Editor (postgres), nunca por la API
  revoke all on function public.admin_bootstrap_owner(text, text) from public, anon, authenticated, service_role;
end $$;
