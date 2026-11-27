"use client";

import { MinusIcon, PlusIcon } from "@phosphor-icons/react/dist/ssr";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import Link from "next/link";
import { useState } from "react";
import { useI18n } from "@/components/providers/I18nProvider";
import type { ShopProduct } from "@/data/shop";
import { fmtMoney, href, tx } from "@/lib/format";
import { sellable } from "./api";
import { CART_MAX_QTY, cart, useCart } from "./cart";
import { SHOP_COPY } from "./copy";
import { useCatalog } from "./useCatalog";
import co from "@/components/checkout/checkout.module.css";
import s from "./shop.module.css";

const EASE = [0.22, 1, 0.36, 1] as const;

export function ProductView({ product }: { product: ShopProduct }) {
  const { lang } = useI18n();
  const c = SHOP_COPY[lang];
  const reduce = useReducedMotion();
  const { catalog } = useCatalog();
  const lines = useCart();
  const [photo, setPhoto] = useState(0);
  const [sku, setSku] = useState<string | null>(null);
  const [qty, setQty] = useState(1);
  const [needSize, setNeedSize] = useState(false);
  const [added, setAdded] = useState(0);

  const live = catalog?.products.find((p) => p.code === product.code);
  const variant = (k: string | null) => live?.variants.find((v) => v.sku === k);
  const v = variant(sku);
  const price = v?.price_cop ?? live?.variants[0]?.price_cop ?? product.price;
  const compare = v?.compare_at_cop ?? null;
  const inCart = lines.find((l) => l.sku === sku)?.qty ?? 0;
  // Tope: stock o cupo de preventa (lo que diga el servidor), máximo por pedido y lo que ya está en el carrito
  const left = sku ? sellable(catalog, sku) : null;
  const maxQty = Math.max(0, Math.min(v?.max ?? CART_MAX_QTY, left ?? Infinity) - inCart);
  const preorderNote = live?.sale_mode === "preorder";

  const add = () => {
    if (!sku) { setNeedSize(true); return; }
    if (maxQty < 1) return;
    cart.add(sku, Math.min(qty, maxQty), Math.min(v?.max ?? CART_MAX_QTY, left ?? Infinity));
    setQty(1);
    setAdded((n) => n + 1);
  };

  const pick = (k: string) => { setSku(k); setNeedSize(false); setQty(1); setAdded(0); };

  return (
    <>
      <Link href={href(lang, "tienda")} className={s.back}>← {c.backShop}</Link>
      <div className={s.product}>
        <div className={s.gallery}>
          <div className={s.stage}>
            <AnimatePresence mode="wait" initial={false}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <motion.img
                key={photo}
                src={product.photos[photo].src}
                alt={tx(product.photos[photo].alt, lang)}
                initial={reduce ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={reduce ? undefined : { opacity: 0 }}
                transition={{ duration: 0.18, ease: EASE }}
              />
            </AnimatePresence>
          </div>
          {product.photos.length > 1 && (
            <div className={s.thumbs} role="group" aria-label={tx(product.name, lang)}>
              {product.photos.map((ph, i) => (
                <button key={ph.src} type="button" className={`${s.thumb} ${i === photo ? s.thumbOn : ""}`} aria-pressed={i === photo} aria-label={tx(ph.label, lang)} onClick={() => setPhoto(i)}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={ph.src} alt="" loading="lazy" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className={s.info}>
          <div>
            <p className="sec-kicker">{tx(product.collection, lang)}</p>
            <h1 className={s.name}>{tx(product.name, lang)}</h1>
          </div>

          <div className={s.priceRow}>
            <span className={s.price}>{fmtMoney(price)}</span>
            {compare && compare > price && <span className={s.compare}>{fmtMoney(compare)}</span>}
          </div>

          <p className={s.pitch}>{tx(product.pitch, lang)}</p>

          {preorderNote && <p className={s.note}><b>{c.preorder}.</b> {c.preorderNote}</p>}

          <fieldset className={s.sizes}>
            <legend>{c.size}</legend>
            <div className={s.keys}>
              {product.sizes.map(({ size, sku: k }) => {
                const out = !!catalog && sellable(catalog, k) === 0;
                return (
                  <button key={k} type="button" className={`${s.key} ${sku === k ? s.keyOn : ""}`} aria-pressed={sku === k} disabled={out} onClick={() => pick(k)}>
                    {size}
                  </button>
                );
              })}
            </div>
            <p className={`${s.sizeHint} ${needSize ? s.sizeErr : ""}`} aria-live="polite">
              {needSize ? c.pickSize : left !== null && left > 0 && left <= 5 ? c.fewLeft(left) : ""}
            </p>
          </fieldset>

          <div className={s.buyRow}>
            <div className={co.stepperNum} role="group" aria-label={c.qty}>
              <button type="button" onClick={() => setQty((q) => Math.max(1, q - 1))} disabled={qty <= 1} aria-label={c.less}><MinusIcon size={16} weight="bold" /></button>
              <b aria-live="polite">{qty}</b>
              <button type="button" onClick={() => setQty((q) => Math.min(Math.max(1, maxQty), q + 1))} disabled={qty >= maxQty} aria-label={c.more}><PlusIcon size={16} weight="bold" /></button>
            </div>
            <button type="button" className="btn btn-red" onClick={add} disabled={!!sku && maxQty < 1}>{c.add}</button>
          </div>

          <AnimatePresence initial={false}>
            {added > 0 && (
              <motion.div key={added} className={s.addedBox} role="status" initial={reduce ? false : { opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: EASE }}>
                ✓ {c.added}
                <Link href={href(lang, "tienda/carrito")}>{c.goCart} →</Link>
              </motion.div>
            )}
          </AnimatePresence>

          <ul className={s.detailList} aria-label={c.details}>
            {product.details.map((d) => <li key={d.es}>{tx(d, lang)}</li>)}
          </ul>
        </div>
      </div>
    </>
  );
}
