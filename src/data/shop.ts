/**
 * Datos de la tienda para el carrito, el checkout y los pedidos.
 * Todo sale de src/data/merch.ts (un solo catálogo para el diseño y para el motor de ventas).
 * Lo que cambia con las ventas —precio, tallas agotadas, cupo de preventa, envío— viene en vivo de
 * /api/shop/catalog y manda el servidor; `price` aquí es solo el respaldo mientras llega la API.
 */
import type { L10n } from "@/types";
import { PRODUCTS as MERCH, skuFor } from "./merch";

export interface ShopProduct {
  slug: string;
  code: string;
  name: L10n;
  collection: L10n;
  pitch: L10n;
  price: number;
  /** Una entrada por color y talla; `sku` = product_variants.sku en Supabase */
  sizes: { size: string; sku: string }[];
  photos: { src: string; alt: L10n; label: L10n }[];
  details: L10n[];
}

export const PRODUCTS: ShopProduct[] = MERCH.map((p) => ({
  slug: p.slug,
  code: p.sku,
  name: p.name,
  collection: { es: "Colección 001", en: "Collection 001" },
  pitch: p.desc,
  price: p.price,
  sizes: p.colors.flatMap((color) => (p.sizes.length ? p.sizes : [""]).map((size) => ({ size, sku: skuFor(p, color, size) }))),
  photos: (p.colors.find((c) => c.gallery)?.gallery ?? p.gallery ?? []).map((g) => ({ src: g.src, alt: g.alt, label: { es: "", en: "" } })),
  details: [p.fit, p.material, p.care].filter((d): d is L10n => !!d),
}));

export const productBySlug = (slug: string) => PRODUCTS.find((p) => p.slug === slug);
export const productByCode = (code: string) => PRODUCTS.find((p) => p.code === code);
export const productBySku = (sku: string) => PRODUCTS.find((p) => p.sizes.some((s) => s.sku === sku));

/** Departamentos de Colombia para la dirección de envío */
export const DEPARTMENTS = [
  "Amazonas", "Antioquia", "Arauca", "Atlántico", "Bogotá D.C.", "Bolívar", "Boyacá", "Caldas", "Caquetá", "Casanare",
  "Cauca", "Cesar", "Chocó", "Córdoba", "Cundinamarca", "Guainía", "Guaviare", "Huila", "La Guajira", "Magdalena",
  "Meta", "Nariño", "Norte de Santander", "Putumayo", "Quindío", "Risaralda", "San Andrés y Providencia", "Santander",
  "Sucre", "Tolima", "Valle del Cauca", "Vaupés", "Vichada",
];
