/**
 * Contenido de la tienda (fotos, textos, detalles). Lo que cambia con las ventas —precio,
 * tallas agotadas, cupo de preventa, envío— viene en vivo de /api/shop/catalog y manda el servidor.
 * `price` aquí es solo el valor de respaldo para pintar la página antes de que llegue la API.
 * `code` = products.code y `sku` de cada talla = product_variants.sku en Supabase.
 */
import { SHIRT } from "@/components/historia/data";
import type { L10n } from "@/types";

export interface ShopProduct {
  slug: string;
  code: string;
  name: L10n;
  collection: L10n;
  pitch: L10n;
  price: number;
  sizes: { size: string; sku: string }[];
  photos: { src: string; alt: L10n; label: L10n }[];
  details: L10n[];
}

export const PRODUCTS: ShopProduct[] = [
  {
    slug: "camiseta-2do-aniversario",
    code: SHIRT.sku,
    name: SHIRT.name,
    collection: { es: "Exclusiva segundo aniversario", en: "2nd anniversary exclusive" },
    pitch: {
      es: "Atrás, la portada de The True Times con las cinco noches. Adelante, el logo de la casa.",
      en: "On the back, The True Times front page with all five nights. On the front, the house logo.",
    },
    price: SHIRT.price,
    sizes: SHIRT.sizes.map((size) => ({ size, sku: `${SHIRT.sku}-NEG-${size}` })),
    photos: [
      {
        src: SHIRT.photos.back,
        label: { es: "Espalda", en: "Back" },
        alt: {
          es: "Espalda de la camiseta negra con el estampado de periódico The True Times: 2 años de verdaderos puños",
          en: "Back of the black tee with The True Times newspaper print: 2 years of true punches",
        },
      },
      {
        src: SHIRT.photos.front,
        label: { es: "Frente", en: "Front" },
        alt: { es: "Frente de la camiseta negra con el logo onetrue en blanco", en: "Front of the black tee with the white onetrue logo" },
      },
    ],
    details: [SHIRT.fit, SHIRT.color, SHIRT.material, SHIRT.care],
  },
];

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
