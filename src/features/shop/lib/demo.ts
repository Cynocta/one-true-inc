/**
 * TIENDA EN MODO DEMO (sin NEXT_PUBLIC_CHECKOUT_MODE=live): catálogo y pedido simulados en el navegador.
 * Sirve para ver el flujo completo hasta el checkout mientras no hay Supabase ni Wompi conectados.
 * Nada se cobra ni se guarda. Los valores imitan supabase/seed_tienda.sql y seed_tienda_catalogo.sql.
 */
import type { ServerOrder } from "@/features/checkout/lib/api";
import { orderNumber } from "@/features/checkout/lib/demo";
import { PRODUCTS, skuFor } from "@/features/shop/data/merch";
import type { Catalog, ShopOrderRequest } from "./api";
import { CART_MAX_QTY } from "./cart";

const HOLD_MINUTES = 15;

export const DEMO_CATALOG: Catalog = {
  products: PRODUCTS.map((p) => ({
    code: p.sku,
    sale_mode: p.presale ? "preorder" : "stock",
    preorder_left: null,
    variants: p.colors.flatMap((color) => (p.sizes.length ? p.sizes : [""]).map((size) => ({
      sku: skuFor(p, color, size),
      size: size || null,
      color: color.code,
      price_cop: p.price,
      compare_at_cop: null,
      max: CART_MAX_QTY,
      available: null,
    }))),
  })),
  shipping: [{
    code: "nacional",
    name: { es: "Envío a domicilio", en: "Home delivery" },
    note: { es: "A cualquier ciudad de Colombia. Te enviamos la guía cuando despachemos.", en: "Anywhere in Colombia. We send you the tracking number when it ships." },
    price_cop: 15000,
    free_over_cop: null,
    needs_address: true,
  }],
  hold_minutes: HOLD_MINUTES,
};

/** Pedido simulado con la misma forma que devuelve el Worker. */
export function demoShopOrder(req: ShopOrderRequest): ServerOrder & { shipping_cop: number; shipping_method: string } {
  const variants = DEMO_CATALOG.products.flatMap((p) => p.variants.map((v) => ({ ...v, product: p.code })));
  const items = req.items.flatMap((i) => {
    const v = variants.find((x) => x.sku === i.sku);
    return v ? [{ zone: null, unit: null, addon: null, product: v.product, sku: v.sku, size: v.size, qty: i.qty, unit_price_cop: v.price_cop }] : [];
  });
  const method = DEMO_CATALOG.shipping.find((m) => m.code === req.shipping.method) ?? DEMO_CATALOG.shipping[0];
  const subtotal = items.reduce((n, i) => n + i.unit_price_cop * i.qty, 0);
  return {
    id: crypto.randomUUID(),
    number: orderNumber(),
    event: "",
    status: "pending",
    kind: "shop",
    expires_at: new Date(Date.now() + HOLD_MINUTES * 60_000).toISOString(),
    paid_at: null,
    subtotal_cop: subtotal,
    fees_cop: 0,
    shipping_method: method.code,
    shipping_cop: method.price_cop,
    total_cop: subtotal + method.price_cop,
    items,
  };
}
