import type { L10n } from "@/types";

/**
 * Catálogo de la tienda — PLACEHOLDERS.
 * Nombres, precios, tallas y colores son de ejemplo hasta que One True entregue
 * el catálogo real (hoja "OneTrue_pendientes_tienda", secciones 1, 2 y 4).
 */
export type MerchCategory = "camisetas" | "busos" | "gorras" | "accesorios";
export type GarmentKind = "tee" | "hoodie" | "cap" | "tote";

export interface MerchColor { id: string; code: string; name: L10n; hex: string; ink: string; gallery?: { src: string; alt: L10n }[] } // code = parte del SKU (CT2A2026-NEG-M); gallery = fotos de ese color, sin ella se muestra la general con aviso
export interface Product {
  slug: string;
  gallery?: { src: string; alt: L10n }[]; // la primera es la foto principal
  heroArt?: string; // arte sobre fondo negro, se funde con el hero
  photo?: string; // foto del producto en /public/merch (aún no hay fotos reales)
  name: L10n;
  category: MerchCategory;
  kind: GarmentKind;
  price: number; // COP
  tag?: L10n;
  desc: L10n;
  colors: MerchColor[];
  sizes: string[]; // vacío = talla única
  featured?: boolean;
  // datos reales de la hoja de pendientes (columna "Notas")
  /** Código base = products.code en Supabase (CT2A2026). Los SKU de cada variante salen de skuFor(). */
  sku: string;
  fit?: L10n;
  material?: L10n;
  care?: L10n;
  stock?: number; // EN REVISIÓN con One True
  presale?: boolean;
  delivery?: L10n; // EN REVISIÓN
  returns?: L10n; // EN REVISIÓN
}

const BLACK: MerchColor = { id: "negro", code: "NEG", name: { es: "Negro", en: "Black" }, hex: "#131315", ink: "#ffffff" };
const WHITE: MerchColor = { id: "blanco", code: "BLA", name: { es: "Blanco", en: "White" }, hex: "#f2f2f3", ink: "#131315" };
const RED: MerchColor = { id: "rojo", code: "ROJ", name: { es: "Rojo", en: "Red" }, hex: "#d7141e", ink: "#ffffff" };
const GRAY: MerchColor = { id: "gris", code: "GRI", name: { es: "Gris", en: "Gray" }, hex: "#6b6b73", ink: "#ffffff" };
const SIZES = ["S", "M", "L", "XL"];
const BROWN: MerchColor = { id: "cafe", code: "CAF", name: { es: "Café", en: "Brown" }, hex: "#6b4331", ink: "#ffffff" };

export const CATEGORIES: { id: MerchCategory; name: L10n }[] = [
  { id: "camisetas", name: { es: "Camisetas", en: "T-shirts" } },
  { id: "busos", name: { es: "Busos", en: "Hoodies" } },
  { id: "gorras", name: { es: "Gorras", en: "Caps" } },
  { id: "accesorios", name: { es: "Accesorios", en: "Accessories" } },
];

/**
 * Galería de la camiseta: MISMO orden para todos los colores.
 * 1 espalda colgada · 2 frente colgada · 3 modelo · 4 detalle del estampado · 5 espalda (otra toma) · 6 empaque · 7 camiseta doblada con periódico
 */
const TEE_BOX = { src: "/merch/caja.webp", alt: { es: "Empaque de preventa", en: "Presale packaging" } };
type Shot = { src: string; alt: L10n };
const teeGallery = (c: L10n, f: [string, string, string, string, string, string]): Shot[] => [
  { src: f[0], alt: { es: `Espalda de la camiseta ${c.es} colgada, con el periódico The True Times`, en: `Back of the ${c.en} tee hanging, with The True Times newspaper print` } },
  { src: f[1], alt: { es: `Frente de la camiseta ${c.es} con el logo onetrue`, en: `Front of the ${c.en} tee with the onetrue logo` } },
  { src: f[2], alt: { es: `Modelo con la camiseta ${c.es}, de frente`, en: `Model wearing the ${c.en} tee, front` } },
  { src: f[3], alt: { es: `Detalle del estampado en la camiseta ${c.es}`, en: `Print detail on the ${c.en} tee` } },
  { src: f[4], alt: { es: `Espalda de la camiseta ${c.es}, otra toma`, en: `Back of the ${c.en} tee, another shot` } }, // en blanca y café las fechas salen deformadas por la IA
  TEE_BOX,
  { src: f[5], alt: { es: `Camiseta ${c.es} doblada con guantes, vendas y el periódico`, en: `Folded ${c.en} tee with gloves, wraps and the newspaper` } },
];
const TEE_BLACK = teeGallery({ es: "negra", en: "black" },
  ["/merch/espalda-colgada.webp", "/merch/frente-colgada.webp", "/merch/modelo-frente.webp", "/merch/detalle-estampa.webp", "/merch/espalda-colgada-2.webp", "/merch/flat-lay.webp"]);
const TEE_WHITE = teeGallery({ es: "blanca", en: "white" },
  ["/merch/blanca-espalda.webp", "/merch/blanca-frente-colgada.webp", "/merch/blanca-modelo-frente.webp", "/merch/blanca-detalle-estampa.webp", "/merch/blanca-espalda-colgada.webp", "/merch/blanca-flat-lay.webp"]);
const TEE_BROWN = teeGallery({ es: "café", en: "brown" },
  ["/merch/cafe-espalda.webp", "/merch/cafe-frente-colgada.webp", "/merch/cafe-modelo-frente.webp", "/merch/cafe-detalle-estampa.webp", "/merch/cafe-espalda-colgada.webp", "/merch/cafe-flat-lay.webp"]);

export const PRODUCTS: Product[] = [
  // Único producto con datos aprobados por One True (hoja OneTrue_pendientes_tienda, 19 oct 2026).
  // Pendiente: fotos reales, tabla de medidas, descuentos. La ilustración es un placeholder.
  { slug: "camiseta-2do-aniversario", sku: "CT2A2026", photo: "/merch/espalda-colgada.webp",
    // Imágenes generadas con IA (Google Flow) como mockup, hasta tener las fotos reales de One True.
    // Las 3 últimas tienen las fechas del periódico deformadas por la IA: regenerarlas o quitarlas.
    gallery: TEE_BLACK,
    name: { es: "Camiseta 2do aniversario", en: "2nd Anniversary Tee" },
    category: "camisetas", kind: "tee", price: 169900, featured: true, presale: true, stock: 30,
    tag: { es: "Preventa oficial", en: "Official presale" },
    desc: { es: "Camiseta oversize estampada para amantes del boxeo. Edición exclusiva del segundo aniversario.", en: "Oversize printed tee for boxing lovers. Exclusive second-anniversary edition." },
    fit: { es: "Oversize · Unisex", en: "Oversize · Unisex" },
    material: { es: "85% algodón, 11% poliéster, 4% spandex", en: "85% cotton, 11% polyester, 4% spandex" },
    care: { es: "Secar a la sombra, con plancha tibia", en: "Dry in the shade, warm iron" },
    delivery: { es: "3 a 5 días hábiles una vez separada la compra", en: "3 to 5 business days once the purchase is reserved" },
    returns: { es: "Cambios por daño en costuras o en la tela", en: "Exchanges for seam or fabric damage" },
    colors: [
      { ...WHITE, name: { es: "Blanca", en: "White" }, gallery: TEE_WHITE },
      { ...BLACK, name: { es: "Negra", en: "Black" }, gallery: TEE_BLACK },
      { ...BROWN, name: { es: "Café", en: "Brown" }, gallery: TEE_BROWN },
    ], sizes: SIZES },

  // Gorra Collection 001. DATOS POR CONFIRMAR con One True: precio, referencia (sku), stock, material y entrega.
  { slug: "gorra-onetrue-collection-001", sku: "GR001", photo: "/merch/gorra.webp",
    gallery: [{ src: "/merch/gorra.webp", alt: { es: "Gorra negra con el logo onetrue bordado en blanco", en: "Black cap with the white embroidered onetrue logo" } }],
    name: { es: "Gorra onetrue Collection 001", en: "onetrue Collection 001 Cap" },
    category: "gorras", kind: "cap", price: 110000, featured: true, presale: true,
    tag: { es: "Preventa oficial", en: "Official presale" },
    desc: { es: "Gorra negra con el logo onetrue bordado en relieve y los guantes de TrueBoxing en el costado. Colección 001, MMXXVI.", en: "Black cap with the raised embroidered onetrue logo and the TrueBoxing gloves on the side. Collection 001, MMXXVI." },
    fit: { es: "Visera curva · Talla única ajustable", en: "Curved brim · One size, adjustable" },
    colors: [{ ...BLACK, name: { es: "Negro con logo blanco", en: "Black with white logo" } }], sizes: [] },
];

export const productBySlug = (slug: string) => PRODUCTS.find((p) => p.slug === slug);

/** Talla única (gorra): así se guarda en product_variants.size y en el SKU. */
export const ONE_SIZE = "U";

/** SKU de una variante: CÓDIGO-COLOR-TALLA, igual que product_variants.sku (ver supabase/seed_tienda_catalogo.sql). */
export const skuFor = (p: Product, color: MerchColor, size: string) => `${p.sku}-${color.code}-${size || ONE_SIZE}`;

export interface SkuInfo { product: Product; color: MerchColor; size: string; photo: string }

/** Del SKU que guarda el carrito a lo que hay que mostrar (producto, color, talla y foto de ese color). */
export function skuInfo(sku: string): SkuInfo | undefined {
  for (const product of PRODUCTS) {
    for (const color of product.colors) {
      for (const size of product.sizes.length ? product.sizes : [""]) {
        if (skuFor(product, color, size) === sku) return { product, color, size, photo: (color.gallery ?? product.gallery)?.[0]?.src ?? product.photo ?? "" };
      }
    }
  }
  return undefined;
}
