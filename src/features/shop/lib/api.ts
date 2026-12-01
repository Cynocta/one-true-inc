/** Cliente de la API de la tienda (worker/index.ts → shop_catalog / shop_create_order). */
import { call, type ServerOrder } from "@/features/checkout/lib/api";
import type { L10n } from "@/shared/types";

export interface CatalogVariant {
  sku: string;
  size: string | null;
  color: string | null;
  price_cop: number;
  compare_at_cop: number | null;
  max: number;
  /** null = sin control de stock */
  available: number | null;
}

export interface Catalog {
  products: { code: string; sale_mode: "stock" | "preorder" | "on_demand"; preorder_left: number | null; variants: CatalogVariant[] }[];
  shipping: { code: string; name: L10n; note: L10n | null; price_cop: number; free_over_cop: number | null; needs_address: boolean }[];
  hold_minutes: number;
}

export interface ShopOrderRequest {
  items: { sku: string; qty: number }[];
  buyer: { name: string; email: string; phone: string; docType: string; doc: string; consent: boolean; terms: boolean; news: boolean };
  shipping: { method: string; address?: string; details?: string; city?: string; department?: string };
  replace?: string;
  utm?: Record<string, string>;
}

export const fetchCatalog = () => call<Catalog>("/api/shop/catalog", { cache: "no-store" });

export const createShopOrder = (body: ShopOrderRequest) =>
  call<ServerOrder & { shipping_cop: number; shipping_method: string }>("/api/shop/orders", { method: "POST", body: JSON.stringify(body) });

/** Unidades que todavía se pueden pedir de una talla (stock y cupo de preventa) */
export function sellable(catalog: Catalog | null, sku: string): number | null {
  const product = catalog?.products.find((p) => p.variants.some((v) => v.sku === sku));
  const v = product?.variants.find((x) => x.sku === sku);
  if (!product || !v) return null;
  const limits = [v.available, product.preorder_left].filter((n): n is number => n !== null);
  return limits.length ? Math.min(...limits) : null;
}
