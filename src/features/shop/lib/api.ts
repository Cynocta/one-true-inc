import { fmtMoney } from "@/shared/lib/format";
/** Cliente de la API de la tienda (worker/index.ts → shop_catalog / shop_create_order). */
import { call, postOnce, type ServerOrder } from "@/features/checkout/lib/api";
import type { L10n } from "@/shared/types";

export interface CatalogVariant {
  sku: string;
  size: string | null;
  color: string | null;
  price_cop: number;
  compare_at_cop: number | null;
  /** null = no se vende en dólares (sin PayPal) */
  price_usd_cents?: number | null;
  max: number;
  /** null = sin control de stock */
  available: number | null;
}

export interface Catalog {
  products: { code: string; sale_mode: "stock" | "preorder" | "on_demand"; preorder_left: number | null; variants: CatalogVariant[] }[];
  shipping: { code: string; name: L10n; note: L10n | null; price_cop: number; free_over_cop: number | null; price_usd_cents?: number | null; needs_address: boolean }[];
  hold_minutes: number;
  /** Botón de PayPal: client id público; null = PayPal apagado */
  paypal?: { clientId: string } | null;
  /** Tarifa de pago por pasarela (la paga el comprador y se muestra antes de pagar) */
  fees?: Partial<Record<"wompi" | "paypal", PaymentFee>>;
}

export interface ShopOrderRequest {
  items: { sku: string; qty: number }[];
  buyer: { name: string; email: string; phone: string; docType: string; doc: string; consent: boolean; terms: boolean; news: boolean };
  shipping: { method: string; address?: string; details?: string; city?: string; department?: string };
  replace?: string;
  utm?: Record<string, string>;
  turnstile?: string;
}

export const fetchCatalog = () => call<Catalog>("/api/shop/catalog", { cache: "no-store" });

export const createShopOrder = (body: ShopOrderRequest) =>
  postOnce<ServerOrder & { shipping_cop: number; shipping_method: string }>("/api/shop/orders", body);

/** Unidades que todavía se pueden pedir de una talla (stock y cupo de preventa) */
export function sellable(catalog: Catalog | null, sku: string): number | null {
  const product = catalog?.products.find((p) => p.variants.some((v) => v.sku === sku));
  const v = product?.variants.find((x) => x.sku === sku);
  if (!product || !v) return null;
  const limits = [v.available, product.preorder_left].filter((n): n is number => n !== null);
  return limits.length ? Math.min(...limits) : null;
}

/**
 * Total estimado en dólares para el botón de PayPal (centavos). null si alguna talla o el envío no
 * tienen precio en USD. El monto real lo fija el servidor al crear la orden de PayPal.
 */
export function usdTotal(catalog: Catalog | null, lines: { sku: string; qty: number }[], shippingMethod: string | null | undefined, shippingCop: number): number | null {
  if (!catalog?.paypal || !lines.length) return null;
  let total = 0;
  for (const l of lines) {
    const v = catalog.products.flatMap((p) => p.variants).find((x) => x.sku === l.sku);
    if (!v?.price_usd_cents) return null;
    total += v.price_usd_cents * l.qty;
  }
  if (shippingCop > 0) {
    const m = catalog.shipping.find((x) => x.code === shippingMethod);
    if (m?.price_usd_cents == null) return null;
    total += m.price_usd_cents;
  }
  return total;
}

export const fmtUsd = (cents: number) => `US$ ${(cents / 100).toFixed(2)}`;
/** Monto en centavos de su moneda (COP sin decimales, USD con dos) */
export const fmtMinor = (minor: number, currency: string = "COP") =>
  currency === "USD" ? fmtUsd(minor) : fmtMoney(Math.round(minor / 100));

import type { PaymentFee } from "./fees";
export { feeGross, type PaymentFee } from "./fees";
