-- =====================================================================
-- One True · Órdenes en el servidor (etapa 1 del plan de pagos, docs/plan-pagos-wompi.md)
-- Va después de 0001_esquema_inicial.sql. Se puede correr varias veces.
--
-- El navegador ya no decide precio ni cupo: el Worker llama estas funciones con la llave
-- secreta (service_role). Viven en `public` para que la API REST de Supabase las vea sin
-- exponer el esquema `onetrue`; por dentro trabajan sobre `onetrue`.
--
--   checkout_availability(evento)   cupos por zona, precio vigente y sillas/palcos ocupados
--   checkout_create_order(...)      valida, congela el precio, reserva y crea la orden pending
--   checkout_get_order(id)          estado de una orden (sin datos personales)
--   checkout_expire_orders()        vence órdenes y libera reservas (cron del Worker)
--
-- Errores (los traduce el Worker): event_closed, zone, no_phase, units, qty, max, unit_taken,
-- sold_out, addon, addon_sold_out, buyer, consent, rate.
-- =====================================================================
set search_path = onetrue, public;

-- Datos del comprador tal como los escribió en esta compra (titular de las boletas).
alter table orders add column if not exists buyer jsonb;
-- Hash de la IP: limita cuántas reservas puede abrir una misma conexión.
alter table orders add column if not exists ip_hash text;
create index if not exists orders_ip_recent on orders (ip_hash, created_at) where status = 'pending';
create index if not exists orders_pending_expiry on orders (expires_at) where status = 'pending';
create index if not exists order_items_order on order_items (order_id);
create index if not exists order_items_zone on order_items (zone_id);

-- Unidades que ya no se pueden vender: bloqueadas, pagadas o en una reserva viva.
create or replace view taken_units as
select u.id as unit_id, u.zone_id, u.code
from venue_units u
where u.blocked
   or exists (select 1 from unit_holds h join orders o on o.id = h.order_id
              where h.unit_id = u.id
                and (o.status = 'paid' or (o.status = 'pending' and o.expires_at > now())));

-- ---------------------------------------------------------------------
-- Disponibilidad y precios vigentes de un evento.
-- ---------------------------------------------------------------------
create or replace function public.checkout_availability(p_event text)
returns jsonb
language plpgsql
stable
security definer
set search_path = onetrue, public
as $$
declare
  v_event events%rowtype;
  v_phase uuid;
  v_pos int;
begin
  select * into v_event from events where slug = p_event;
  if not found then return null; end if;
  select phase_id, position into v_phase, v_pos from current_phase where event_id = v_event.id;

  return jsonb_build_object(
    'event', v_event.slug,
    'on_sale', v_event.sales_open and v_event.status = 'on_sale' and v_phase is not null,
    'phase', v_pos,
    'hold_minutes', v_event.hold_minutes,
    'max_per_order', v_event.max_per_order,
    'zones', coalesce((
      select jsonb_agg(jsonb_build_object(
               'code', a.code, 'kind', a.kind, 'total', a.total, 'available', greatest(a.available, 0),
               'price_cop', zp.price_cop) order by z.sort)
      from zone_availability a
      join event_zones z on z.id = a.zone_id
      left join zone_prices zp on zp.zone_id = z.id and zp.phase_id = v_phase
      where a.event_id = v_event.id), '[]'::jsonb),
    'taken', coalesce((
      select jsonb_agg(t.code order by t.code)
      from taken_units t join event_zones z on z.id = t.zone_id
      where z.event_id = v_event.id), '[]'::jsonb),
    'addons', coalesce((
      select jsonb_agg(jsonb_build_object('code', p.code, 'price_cop', coalesce(ep.price_cop, v.price_cop), 'max', v.max_per_order))
      from event_products ep
      join product_variants v on v.id = ep.variant_id
      join products p on p.id = v.product_id
      where ep.event_id = v_event.id and p.kind = 'addon' and p.active), '[]'::jsonb)
  );
end $$;

-- ---------------------------------------------------------------------
-- Crear la orden. Todo o nada: si algo falla no queda reserva ni orden.
--   p_units   códigos de silla/palco (zonas seat/box)
--   p_qty     cantidad (zonas general)
--   p_addons  {"parking": 1, "photo": 2}
--   p_buyer   {"name","email","phone","doc_type","doc","consent","terms","news"}
--   p_replace orden anterior del mismo navegador (si volvió atrás): se cancela y libera
-- ---------------------------------------------------------------------
create or replace function public.checkout_create_order(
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
declare
  c_box_max constant int := 4;          -- palcos por orden (igual que el front)
  c_ip_max  constant int := 5;          -- reservas vivas por IP cada 10 min
  v_event   events%rowtype;
  v_zone    event_zones%rowtype;
  v_phase   uuid;
  v_price   int;
  v_units   uuid[];
  v_count   int;
  v_avail   int;
  v_order   uuid;
  v_number  text;
  v_customer uuid;
  v_subtotal int := 0;
  v_expires timestamptz;
  v_email   text := lower(trim(p_buyer ->> 'email'));
  v_name    text := regexp_replace(trim(coalesce(p_buyer ->> 'name', '')), '\s+', ' ', 'g');
  v_phone   text := p_buyer ->> 'phone';
  v_doc_type text := p_buyer ->> 'doc_type';
  v_doc     text := p_buyer ->> 'doc';
  a         record;
  v_variant product_variants%rowtype;
  v_aprice  int;
  v_sold    int;
begin
  -- Comprador
  if (p_buyer ->> 'consent')::boolean is not true or (p_buyer ->> 'terms')::boolean is not true then
    raise exception 'consent' using errcode = 'P0001';
  end if;
  if v_email is null or char_length(v_email) > 254 or v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$'
     or char_length(v_name) not between 3 and 80 or array_length(string_to_array(v_name, ' '), 1) < 2
     or v_phone is null or v_phone !~ '^\+573[0-9]{9}$'
     or v_doc_type is null or v_doc_type not in ('CC', 'CE', 'PA', 'TI', 'NIT')
     or v_doc is null or v_doc !~ '^[0-9A-Za-z]{5,12}$' then
    raise exception 'buyer' using errcode = 'P0001';
  end if;

  -- Límite por conexión (evita que alguien acapare sillas con reservas falsas)
  if p_ip_hash is not null and (
       select count(*) from orders
       where ip_hash = p_ip_hash and status = 'pending' and expires_at > now()
         and created_at > now() - interval '10 minutes'
         and id is distinct from p_replace) >= c_ip_max then
    raise exception 'rate' using errcode = 'P0001';
  end if;

  -- Evento abierto y etapa de precio vigente
  select * into v_event from events where slug = p_event;
  if not found or v_event.status <> 'on_sale' or not v_event.sales_open then
    raise exception 'event_closed' using errcode = 'P0001';
  end if;
  select phase_id into v_phase from current_phase where event_id = v_event.id;
  if v_phase is null then raise exception 'no_phase' using errcode = 'P0001'; end if;

  -- La zona se bloquea mientras dura esta transacción: dos compras de la misma zona
  -- se atienden una detrás de otra, así el conteo de cupos no se cruza.
  select * into v_zone from event_zones where event_id = v_event.id and code = p_zone for update;
  if not found then raise exception 'zone' using errcode = 'P0001'; end if;
  select price_cop into v_price from zone_prices where zone_id = v_zone.id and phase_id = v_phase;
  if v_price is null then raise exception 'no_phase' using errcode = 'P0001'; end if;

  -- Si el comprador volvió atrás, su orden anterior se cancela y libera lo que tenía
  if p_replace is not null then
    update orders set status = 'cancelled' where id = p_replace and status = 'pending';
    delete from unit_holds where order_id = p_replace;
  end if;

  v_expires := now() + make_interval(mins => v_event.hold_minutes);

  -- Cliente: se crea la primera vez; si ya existe no se pisan sus datos (la compra guarda su propia copia)
  insert into customers (email, full_name, phone, doc_type, doc_number, marketing_opt_in, privacy_accepted_at)
  values (v_email, v_name, v_phone, v_doc_type, v_doc, coalesce((p_buyer ->> 'news')::boolean, false), now())
  on conflict (email) do update set privacy_accepted_at = now(),
    marketing_opt_in = customers.marketing_opt_in or excluded.marketing_opt_in
  returning id into v_customer;

  -- Número visible para el cliente (no es secreto; el id de la orden sí lo es)
  loop
    v_number := 'OT-' || to_char(now() at time zone 'America/Bogota', 'YYYY') || '-' || lpad((floor(random() * 1000000))::int::text, 6, '0');
    exit when not exists (select 1 from orders where number = v_number);
  end loop;

  insert into orders (number, event_id, customer_id, phase_id, status, channel, utm, subtotal_cop, fees_cop, total_cop,
                      expires_at, buyer, ip_hash)
  values (v_number, v_event.id, v_customer, v_phase, 'pending', 'web', p_utm, 0, 0, 0, v_expires,
          jsonb_build_object('name', v_name, 'email', v_email, 'phone', v_phone, 'doc_type', v_doc_type, 'doc', v_doc),
          p_ip_hash)
  returning id into v_order;

  -- Boletas
  if v_zone.kind = 'general' then
    v_count := coalesce(p_qty, 0);
    if v_count < 1 then raise exception 'qty' using errcode = 'P0001'; end if;
    if v_count > v_event.max_per_order then raise exception 'max' using errcode = 'P0001'; end if;
    select available into v_avail from zone_availability where zone_id = v_zone.id;
    if coalesce(v_avail, 0) < v_count then raise exception 'sold_out' using errcode = 'P0001'; end if;
    insert into order_items (order_id, zone_id, qty, unit_price_cop) values (v_order, v_zone.id, v_count, v_price);
    v_subtotal := v_subtotal + v_price * v_count;
  else
    select array_agg(distinct u) into p_units from unnest(coalesce(p_units, '{}')) u where u is not null;
    v_count := coalesce(array_length(p_units, 1), 0);
    if v_count < 1 then raise exception 'units' using errcode = 'P0001'; end if;
    if v_count > least(v_event.max_per_order, case when v_zone.kind = 'box' then c_box_max else v_event.max_per_order end) then
      raise exception 'max' using errcode = 'P0001';
    end if;
    select array_agg(id) into v_units from venue_units where zone_id = v_zone.id and code = any(p_units) and not blocked;
    if coalesce(array_length(v_units, 1), 0) <> v_count then raise exception 'units' using errcode = 'P0001'; end if;

    -- Reservas viejas (vencidas, rechazadas, canceladas) de estas unidades ya no cuentan
    delete from unit_holds h using orders o
    where h.order_id = o.id and h.unit_id = any(v_units)
      and (o.status not in ('pending', 'paid') or (o.status = 'pending' and o.expires_at <= now()));
    update orders o set status = 'expired'
    where o.status = 'pending' and o.expires_at <= now()
      and not exists (select 1 from unit_holds h where h.order_id = o.id);

    begin
      insert into unit_holds (unit_id, order_id) select u, v_order from unnest(v_units) u;
    exception when unique_violation then
      raise exception 'unit_taken' using errcode = 'P0001';
    end;
    insert into order_items (order_id, zone_id, unit_id, qty, unit_price_cop)
    select v_order, v_zone.id, u, 1, v_price from unnest(v_units) u;
    v_subtotal := v_subtotal + v_price * v_count;
  end if;

  -- Adicionales del evento (parqueadero, foto, camiseta)
  for a in select key, value from jsonb_each_text(coalesce(p_addons, '{}'::jsonb)) loop
    continue when a.value !~ '^[0-9]+$' or a.value::int = 0;
    select v.* into v_variant
    from products p
    join product_variants v on v.product_id = p.id
    join event_products ep on ep.variant_id = v.id and ep.event_id = v_event.id
    where p.code = a.key and p.kind = 'addon' and p.active
    order by v.sku limit 1
    for update of v;
    if not found then raise exception 'addon' using errcode = 'P0001'; end if;
    if a.value::int > v_variant.max_per_order then raise exception 'max' using errcode = 'P0001'; end if;
    if v_variant.stock is not null then
      -- stock = unidades físicas que quedan (el pago confirmado las descuenta); aquí solo restan las reservas vivas
      select coalesce(sum(oi.qty), 0) into v_sold from order_items oi join orders o on o.id = oi.order_id
      where oi.variant_id = v_variant.id and o.status = 'pending' and o.expires_at > now();
      if v_variant.stock - v_sold < a.value::int then raise exception 'addon_sold_out' using errcode = 'P0001'; end if;
    end if;
    select coalesce(ep.price_cop, v_variant.price_cop) into v_aprice
    from event_products ep where ep.event_id = v_event.id and ep.variant_id = v_variant.id;
    insert into order_items (order_id, variant_id, qty, unit_price_cop) values (v_order, v_variant.id, a.value::int, v_aprice);
    v_subtotal := v_subtotal + v_aprice * a.value::int;
  end loop;

  -- Comisión de la pasarela: por decidir (docs/plan-pagos-wompi.md, decisiones abiertas). Hoy 0.
  update orders set subtotal_cop = v_subtotal, fees_cop = 0, total_cop = v_subtotal where id = v_order;

  return public.checkout_get_order(v_order);
end $$;

-- ---------------------------------------------------------------------
-- Estado de una orden para la pantalla del comprador. Sin documento, correo ni teléfono.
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
    'event', e.slug,
    'status', case when o.status = 'pending' and o.expires_at <= now() then 'expired' else o.status end,
    'expires_at', o.expires_at,
    'paid_at', o.paid_at,
    'subtotal_cop', o.subtotal_cop,
    'fees_cop', o.fees_cop,
    'total_cop', o.total_cop,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'zone', z.code, 'unit', u.code, 'addon', p.code,
               'qty', oi.qty, 'unit_price_cop', oi.unit_price_cop) order by z.code nulls last, u.code, p.code)
      from order_items oi
      left join event_zones z on z.id = oi.zone_id
      left join venue_units u on u.id = oi.unit_id
      left join product_variants v on v.id = oi.variant_id
      left join products p on p.id = v.product_id
      where oi.order_id = o.id), '[]'::jsonb)
  )
  from orders o join events e on e.id = o.event_id
  where o.id = p_id
$$;

-- ---------------------------------------------------------------------
-- Vencer reservas. Lo llama el cron del Worker cada 5 minutos.
-- OJO etapa 4: cuando exista Wompi, una orden con un pago PENDING (PSE, Bancolombia)
-- no se vence aquí; se concilia antes contra la API de Wompi.
-- ---------------------------------------------------------------------
create or replace function public.checkout_expire_orders()
returns int
language plpgsql
security definer
set search_path = onetrue, public
as $$
declare v_n int;
begin
  update orders set status = 'expired' where status = 'pending' and expires_at <= now();
  get diagnostics v_n = row_count;
  delete from unit_holds h using orders o where h.order_id = o.id and o.status not in ('pending', 'paid');
  return v_n;
end $$;

-- Solo el Worker (service_role) puede llamarlas.
revoke all on function public.checkout_availability(text) from public, anon, authenticated;
revoke all on function public.checkout_create_order(text, text, text[], int, jsonb, jsonb, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.checkout_get_order(uuid) from public, anon, authenticated;
revoke all on function public.checkout_expire_orders() from public, anon, authenticated;
grant execute on function public.checkout_availability(text) to service_role;
grant execute on function public.checkout_create_order(text, text, text[], int, jsonb, jsonb, uuid, jsonb, text) to service_role;
grant execute on function public.checkout_get_order(uuid) to service_role;
grant execute on function public.checkout_expire_orders() to service_role;
