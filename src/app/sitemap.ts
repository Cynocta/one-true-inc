import type { MetadataRoute } from "next";
import { EVENTS } from "@/features/events/data/events";
import { FIGHTERS } from "@/features/fighters/data/fighters";
import { LEGAL_SLUGS } from "@/features/legal/data/legal";
import { NEWS } from "@/features/news/data/news";
import { PRODUCTS } from "@/features/shop/data/shop";
import { SITE_URL, STORE_ONLY } from "@/shared/config/site";
import { LANGS } from "@/shared/i18n/config";

export const dynamic = "force-static";

/** Páginas públicas (no incluye carrito, checkout, resultado de pago ni panel: esas llevan noindex). */
const ALL_PATHS = [
  "", "eventos", "peleadores", "rankings", "noticias", "boletas", "tienda", "historia", "sentido-social", "contacto",
  ...EVENTS.map((e) => `eventos/${e.slug}`),
  ...FIGHTERS.map((f) => `peleadores/${f.slug}`),
  ...NEWS.map((n) => `noticias/${n.slug}`),
  ...PRODUCTS.map((p) => `tienda/${p.slug}`),
  ...LEGAL_SLUGS.map((k) => `legal/${k}`),
];

/** En modo "solo tienda" (pruebas) solo se listan la tienda, la historia y lo legal. */
const PATHS = STORE_ONLY ? ALL_PATHS.filter((p) => /^(tienda|historia|legal)/.test(p) || p === "") : ALL_PATHS;

export default function sitemap(): MetadataRoute.Sitemap {
  const url = (lang: string, p: string) => `${SITE_URL}/${lang}/${p ? p + "/" : ""}`;
  return PATHS.flatMap((p) =>
    LANGS.map((lang) => ({
      url: url(lang, p),
      alternates: { languages: Object.fromEntries(LANGS.map((l) => [l, url(l, p)])) },
    })),
  );
}
