-- =====================================================================
-- Datos de EJEMPLO para probar la venta en sandbox (no son datos reales de One True).
-- Replica lo que hoy muestra el sitio estático: TrueBoxing 5 (src/data/events.ts),
-- zonas y precios por etapa (src/data/site.ts), sillas y palcos del mapa (tickets/venue.ts)
-- y los adicionales del checkout (checkout/demo.ts).
-- Orden: 0001 → seed.sql → 0002 → este archivo. Se puede correr varias veces.
-- =====================================================================
set search_path = onetrue, public;

insert into venues (slug, name, city) values ('distrito-palmas', 'Distrito Palmas', 'Medellín')
on conflict (slug) do nothing;

insert into events (slug, brand, name, starts_at, venue_id, tagline, status, sales_open, max_per_order, hold_minutes)
select 'trueboxing-5', 'trueboxing', 'TrueBoxing 5', '2026-12-12T20:00:00-05:00', v.id,
       '{"es":"La noche de los campeones","en":"Night of champions"}', 'on_sale', true, 10, 10
from venues v where v.slug = 'distrito-palmas'
on conflict (slug) do update set status = 'on_sale', sales_open = true;

-- Etapas de precio
insert into price_phases (event_id, position, name, ends_at)
select e.id, p.position, p.name::l10n, p.ends_at::timestamptz
from events e, (values
  (1, '{"es":"Etapa 1","en":"Phase 1"}', '2026-10-31T23:59:59-05:00'),
  (2, '{"es":"Etapa 2","en":"Phase 2"}', '2026-11-25T23:59:59-05:00'),
  (3, '{"es":"Full","en":"Full"}', null)
) as p(position, name, ends_at)
where e.slug = 'trueboxing-5'
on conflict (event_id, position) do update set ends_at = excluded.ends_at;

-- Zonas (code = id de TICKETS en el front)
insert into event_zones (event_id, code, name, kind, persons, capacity, color, featured, sort)
select e.id, z.code, z.name::l10n, z.kind, z.persons, z.capacity, z.color, z.featured, z.sort
from events e, (values
  ('palco-platino', '{"es":"Palco Platino","en":"Platinum Box"}', 'box',     6, null::int, '#c9ccd3', true,  1),
  ('palco-vip',     '{"es":"Palco VIP","en":"VIP Box"}',          'box',     6, null,      '#1f9d55', false, 2),
  ('ringside',      '{"es":"Ringside","en":"Ringside"}',          'seat',    1, null,      '#d7141e', false, 3),
  ('vip',           '{"es":"VIP","en":"VIP"}',                    'general', 1, 118,       '#f2d64b', false, 4),
  ('preferencial',  '{"es":"Preferencial","en":"Preferred"}',     'general', 1, 296,       '#8ecae6', false, 5),
  ('general',       '{"es":"General","en":"General"}',            'general', 1, 640,       '#f4f4f5', false, 6)
) as z(code, name, kind, persons, capacity, color, featured, sort)
where e.slug = 'trueboxing-5'
on conflict (event_id, code) do update set capacity = excluded.capacity;

-- Precios por zona y etapa (palco = precio del palco completo)
insert into zone_prices (zone_id, phase_id, price_cop)
select z.id, ph.id, (p.prices)[ph.position]
from events e
join event_zones z on z.event_id = e.id
join price_phases ph on ph.event_id = e.id
join (values
  ('palco-platino', array[1600000, 1800000, 2000000]),
  ('palco-vip',     array[800000, 900000, 1000000]),
  ('ringside',      array[260000, 288000, 320000]),
  ('vip',           array[144000, 162000, 180000]),
  ('preferencial',  array[120000, 135000, 150000]),
  ('general',       array[96000, 108000, 120000])
) as p(code, prices) on p.code = z.code
where e.slug = 'trueboxing-5'
on conflict (zone_id, phase_id) do update set price_cop = excluded.price_cop;

-- Sillas y palcos (code = id de UNITS en venue.ts)
insert into venue_units (zone_id, code, label)
select z.id, u.code, u.label
from events e join event_zones z on z.event_id = e.id
join (
  select 'palco-platino' as zone, c as code, c as label from unnest(array['A13', 'A14', 'A15', 'A16']) c
  union all select 'palco-platino', 'P' || i, i::text from generate_series(1, 12) i
  union all select 'palco-vip', 'V' || i, i::text from generate_series(1, 8) i
  union all select 'ringside', 'R' || i, i::text from generate_series(1, 42) i
) u on u.zone = z.code
where e.slug = 'trueboxing-5'
on conflict (zone_id, code) do nothing;

-- Adicionales del checkout (code = id de ADDONS en demo.ts)
insert into products (code, name, kind, active)
values ('parking', '{"es":"Parqueadero","en":"Parking"}', 'addon', true),
       ('shirt',   '{"es":"Camiseta oficial","en":"Official shirt"}', 'addon', true),
       ('photo',   '{"es":"Foto con un peleador","en":"Photo with a fighter"}', 'addon', true)
on conflict (code) do nothing;

insert into product_variants (product_id, sku, price_cop, max_per_order)
select p.id, 'ADDON-' || upper(p.code), a.price, a.max
from products p join (values ('parking', 25000, 2), ('shirt', 90000, 4), ('photo', 60000, 2)) a(code, price, max) on a.code = p.code
on conflict (sku) do update set price_cop = excluded.price_cop, max_per_order = excluded.max_per_order;

insert into event_products (event_id, variant_id)
select e.id, v.id from events e, product_variants v
where e.slug = 'trueboxing-5' and v.sku in ('ADDON-PARKING', 'ADDON-SHIRT', 'ADDON-PHOTO')
on conflict do nothing;
