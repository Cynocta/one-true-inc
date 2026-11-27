-- =====================================================================
-- Tienda: envíos y preventa. Va después de 0003_tienda.sql. Se puede correr varias veces.
--
-- ⚠ VALORES PROVISIONALES mientras One True define envíos y preventa
--   (docs/plan-pagos-wompi.md, decisiones abiertas). Se cambian aquí o en el panel:
--   - Envío nacional a tarifa fija de 15.000 COP.
--   - Recoger: desactivado hasta que haya punto y horario confirmados.
--   - Preventa CT2A2026: cupo de 30 unidades (la hoja de la tienda dice "30 camisetas, en revisión").
-- =====================================================================
set search_path = onetrue, public;

insert into shipping_methods (code, name, note, price_cop, free_over_cop, needs_address, active, sort) values
  ('nacional',
   '{"es":"Envío a domicilio","en":"Home delivery"}',
   '{"es":"A cualquier ciudad de Colombia. Te enviamos la guía cuando despachemos.","en":"Anywhere in Colombia. We send you the tracking number when it ships."}',
   15000, null, true, true, 1),
  ('recoger',
   '{"es":"Recoger en One True","en":"Pick up at One True"}',
   '{"es":"Te avisamos por WhatsApp dónde y cuándo.","en":"We let you know on WhatsApp where and when."}',
   0, null, false, false, 2)
on conflict (code) do nothing;

update products
set preorder_limit = 30,
    preorder_note = '{"es":"Preventa: la producimos al cerrar la preventa y te avisamos cuando salga.","en":"Presale: we produce it when the presale closes and let you know when it ships."}'
where code = 'CT2A2026' and preorder_limit is null;
