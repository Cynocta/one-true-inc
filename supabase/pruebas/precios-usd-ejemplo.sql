-- SOLO PARA LA BASE DE PRUEBAS (Supabase Cloud rtaflovadzoanspemxbh). Nunca en producción.
-- Precios en dólares de ejemplo para probar PayPal en sandbox mientras One True define los reales
-- (docs/plan-paypal.md, sección 3). Se pega en Supabase → SQL Editor del proyecto de pruebas.
-- Regla de ejemplo: pesos / 4.100 redondeado al dólar; envío nacional 15 USD, recoger gratis.
-- Para quitar PayPal de nuevo: poner price_usd_cents = null.

update onetrue.product_variants
set price_usd_cents = greatest(round(price_cop / 4100.0) * 100, 100)::int
where price_usd_cents is null;

update onetrue.shipping_methods
set price_usd_cents = case when price_cop = 0 then 0 else 1500 end
where price_usd_cents is null;

select v.sku, v.price_cop, v.price_usd_cents from onetrue.product_variants v order by v.sku;
