"use client";

import Link from "next/link";
import { useI18n } from "@/components/providers/I18nProvider";
import { PRODUCTS } from "@/data/shop";
import { fmtMoney, href, tx } from "@/lib/format";
import { SHOP_COPY } from "./copy";
import { useCatalog } from "./useCatalog";
import s from "./shop.module.css";

/** Catálogo: contenido estático + precio, preventa y agotados en vivo */
export function ShopView() {
  const { lang } = useI18n();
  const c = SHOP_COPY[lang];
  const { catalog } = useCatalog();

  return (
    <>
      <p className={s.preview} role="note">⚠ {c.preview}</p>
      <div className={s.grid}>
        {PRODUCTS.map((p) => {
          const live = catalog?.products.find((x) => x.code === p.code);
          const prices = live?.variants.map((v) => v.price_cop) ?? [p.price];
          const min = Math.min(...prices);
          const soldOut = !!live && (live.preorder_left === 0 || live.variants.every((v) => v.available === 0));
          const badge = soldOut ? c.soldOut : live?.sale_mode === "preorder" ? c.preorder : null;
          return (
            <Link key={p.slug} href={href(lang, `tienda/${p.slug}`)} className={s.card} aria-label={`${tx(p.name, lang)} · ${c.viewProduct}`}>
              <div className={s.cardMedia}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.photos[0].src} alt={tx(p.photos[0].alt, lang)} loading="lazy" decoding="async" />
                {badge && <span className={`${s.badge} ${soldOut ? s.badgeMute : ""}`}>{badge}</span>}
              </div>
              <span className={s.cardName}>{tx(p.name, lang)}</span>
              <span className={s.cardPrice}>{new Set(prices).size > 1 ? `${c.from} ` : ""}{fmtMoney(min)}</span>
            </Link>
          );
        })}
      </div>
    </>
  );
}
