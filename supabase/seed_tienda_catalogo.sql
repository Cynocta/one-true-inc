-- =====================================================================
-- Tienda: catálogo del nuevo diseño (src/data/merch.ts). Va después de seed.sql y seed_tienda.sql.
-- Se puede correr varias veces (idempotente).
--
-- Qué hace:
--   1. Camiseta CT2A2026: nombre sin "TrueBoxing", precio 169.900 y tres colores
--      (negra NEG, blanca BLA y café CAF) en tallas S, M, L y XL.
--   2. Gorra GR001 (Collection 001): talla única, 110.000, en preventa.
--
-- El SKU de cada variante es CÓDIGO-COLOR-TALLA y tiene que coincidir con skuFor() de src/data/merch.ts.
--
-- ⚠ VALORES POR CONFIRMAR con One True (los mismos del front):
--   - Precios: camiseta 169.900 y gorra 110.000.
--   - Cupo de preventa: la camiseta mantiene el cupo de 30 unidades de seed_tienda.sql, COMPARTIDO entre
--     los tres colores. La gorra queda sin tope y sin control de stock hasta que definan cantidades.
--   - Si quieren stock por talla o por color, se pone en product_variants.stock (aquí queda en null).
--   - Las filas viejas CT2A2026-NEG-XXL no se borran (puede haber pedidos); el sitio ya no ofrece la XXL.
-- =====================================================================
set search_path = onetrue, public;

-- 1. Camiseta ---------------------------------------------------------
update products
set name = '{"es":"Camiseta 2do aniversario","en":"2nd Anniversary Tee"}'
where code = 'CT2A2026';

insert into product_variants (product_id, sku, color, size, price_cop)
select p.id, 'CT2A2026-' || c.code || '-' || s, c.color, s, 169900
from products p,
     (values ('NEG', 'negro'), ('BLA', 'blanco'), ('CAF', 'cafe')) as c(code, color),
     unnest(array['S', 'M', 'L', 'XL']) as s
where p.code = 'CT2A2026'
on conflict (sku) do update set price_cop = excluded.price_cop;

-- también las filas anteriores (incluida la XXL) quedan con el precio nuevo
update product_variants set price_cop = 169900 where sku like 'CT2A2026-%';

-- 2. Gorra ------------------------------------------------------------
insert into products (code, name, description, kind, category, collection, fit, sale_mode, preorder_note, active)
values ('GR001',
  '{"es":"Gorra onetrue Collection 001","en":"onetrue Collection 001 Cap"}',
  '{"es":"Gorra negra con el logo onetrue bordado en relieve y los guantes de TrueBoxing en el costado. Colección 001, MMXXVI.","en":"Black cap with the raised embroidered onetrue logo and the TrueBoxing gloves on the side. Collection 001, MMXXVI."}',
  'merch', 'gorra', 'Collection 001', 'unisex', 'preorder',
  '{"es":"Preventa: la producimos al cerrar la preventa y te avisamos cuando salga.","en":"Presale: we produce it when the presale closes and let you know when it ships."}',
  true)
on conflict (code) do nothing;

insert into product_variants (product_id, sku, color, size, price_cop)
select p.id, 'GR001-NEG-U', 'negro', 'U', 110000
from products p
where p.code = 'GR001'
on conflict (sku) do update set price_cop = excluded.price_cop;
