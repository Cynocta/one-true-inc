"use client";

import { AnimatePresence, motion, useInView } from "framer-motion";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/components/providers/I18nProvider";
import { sellable, type Catalog } from "@/components/shop/api";
import { CART_MAX_QTY, cart, cartCount, useCart } from "@/components/shop/cart";
import { skuLabel } from "@/components/shop/label";
import { useCatalog } from "@/components/shop/useCatalog";
import { Reveal, Stagger, StaggerItem } from "@/components/ui/motion";
import { CATEGORIES, PRODUCTS, skuFor, skuInfo, type MerchColor, type Product } from "@/data/merch";
import { SHOP_OPEN, SOCIAL } from "@/data/site";
import { fmtMoney, href, tx } from "@/lib/format";
import { ProductArt } from "./Garment";
import { COPY } from "./copy";
import s from "./merch.module.css";

/** Lo que el servidor dice de una variante (precio, tope por pedido y unidades que quedan). */
function liveVariant(catalog: Catalog | null, sku: string) {
  return catalog?.products.flatMap((p) => p.variants).find((v) => v.sku === sku);
}

export function MerchStore() {
  const { lang } = useI18n();
  const c = COPY[lang];
  // la ruta vive en el hash: #camisetas, #preventa o #slug-del-producto (así funciona el botón atrás)
  const [hash, setHash] = useState("");
  // carrito y catálogo son los de la tienda en línea: lo que se agrega aquí es lo que se paga en el checkout
  const lines = useCart();
  const { catalog } = useCatalog();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => { document.body.classList.toggle("no-scroll", open); }, [open]);
  useEffect(() => {
    const read = () => setHash(decodeURIComponent(window.location.hash.slice(1)));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  const detail = PRODUCTS.find((p) => p.slug === hash) ?? null;
  const sec = hash === "preventa" || CATEGORIES.some((k) => k.id === hash) ? hash : detail ? (detail.presale ? "preventa" : detail.category) : null;
  const presale = PRODUCTS.filter((p) => p.presale);
  const secName = sec === "preventa" ? c.presale : tx(CATEGORIES.find((k) => k.id === sec)?.name ?? { es: "", en: "" }, lang);
  const list = sec === "preventa" ? presale : PRODUCTS.filter((p) => p.category === sec);
  const go = (to: string) => {
    if (to) window.location.hash = to;
    else history.pushState(null, "", window.location.pathname + window.location.search);
    setHash(to);
    document.getElementById("catalogo")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const featured = PRODUCTS.filter((p) => p.featured);
  const single = PRODUCTS.length === 1 ? PRODUCTS[0] : null;
  const count = cartCount(lines);
  const rows = lines.flatMap((l) => {
    const info = skuInfo(l.sku);
    if (!info) return [];
    const live = liveVariant(catalog, l.sku);
    const price = live?.price_cop ?? info.product.price;
    const max = Math.min(live?.max ?? CART_MAX_QTY, sellable(catalog, l.sku) ?? Infinity);
    return [{ l, info, price, max }];
  });
  const total = rows.reduce((n, r) => n + r.price * r.l.qty, 0);
  const hasPresale = rows.some((r) => r.info.product.presale);

  // agregar = guardar el SKU en el carrito de la tienda y abrir el carrito lateral
  const add = (sku: string, qty: number, max: number) => {
    cart.add(sku, qty, max);
    setOpen(true);
  };

  // con la tienda cerrada (NEXT_PUBLIC_SHOP sin activar) el pedido sigue yendo por WhatsApp
  const summary = () => {
    const out = rows.map((r) => `• ${r.l.qty} × ${tx(r.info.product.name, lang)} (${r.l.sku}) — ${skuLabel(r.l.sku, lang, c.size)} — ${fmtMoney(r.price * r.l.qty)}`);
    return `${c.msgHello}\n\n${out.join("\n")}\n\n${c.total}: ${fmtMoney(total)}\n${hasPresale ? c.msgPresale : c.msgNote}`;
  };
  const send = async () => {
    try { await navigator.clipboard.writeText(summary()); setCopied(true); setTimeout(() => setCopied(false), 4000); } catch {}
    window.open(SOCIAL.whatsapp, "_blank", "noopener,noreferrer");
  };

  return (
    <>
      <section className={s.hero}>
        <div className={s.heroBg} aria-hidden />
        <span className={`ghost-text ${s.ghost}`} aria-hidden>ONE TRUE</span>
        <div className={`wrap ${s.heroGrid}`}>
          <div className={s.heroIn}>
            <span className="sec-kicker">{single ? c.kickerDrop : c.kicker}</span>
            <h1>{c.title1}<br /><em>{c.title2}</em></h1>
            <p>{single ? c.subDrop : c.sub}</p>
            <div className={s.heroBtns}>
              <a className="btn btn-red" href="#catalogo">{single ? c.shopDrop : c.shop}</a>
              <button className="btn btn-ghost" onClick={() => setOpen(true)}>{c.cart} ({count})</button>
            </div>
          </div>
          <div className={s.heroArt} aria-hidden>
            {featured.slice(0, 3).map((p, i) => (
              <div key={p.slug} className={s.heroItem} style={{ "--d": `${0.2 + i * 0.12}s`, "--r": `${featured.length === 1 ? -4 : (i - 1) * 6}deg` } as React.CSSProperties}>
                {p.heroArt ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img className={s.heroPrint} src={p.heroArt} alt="" decoding="async" fetchPriority="high" />
                ) : <ProductArt p={p} />}
              </div>
            ))}
          </div>
        </div>
        <div className={s.marquee} aria-hidden>
          <div>{Array.from({ length: 6 }, (_, k) => <span key={k}>{c.marquee}</span>)}</div>
        </div>
      </section>

      <div className={s.cut}>
        <i className={s.slash} aria-hidden />
      <section className={`sec ${s.catalog}`} id="catalogo">
        <div className="wrap">
          {detail ? (
            <>
              <button className={s.back} onClick={() => go(sec ?? "")}>← {c.back}</button>
              <ProductPanel key={detail.slug} p={detail} catalog={catalog} onAdd={add} />
            </>
          ) : !sec ? (
            <>
              <Reveal className="sec-head"><h2>{c.categories}</h2></Reveal>
              <Stagger className={s.cats}>
                {/* por ahora todo está en preventa: las categorías normales solo aparecen si tienen productos fuera de preventa */}
                {CATEGORIES.filter((k) => PRODUCTS.some((p) => p.category === k.id && !p.presale)).map((k) => (
                  <StaggerItem key={k.id}>
                    <CatTile name={tx(k.name, lang)} count={PRODUCTS.filter((p) => p.category === k.id && !p.presale).length} img={PRODUCTS.find((p) => p.category === k.id && !p.presale)?.photo} unit={c.items} onClick={() => go(k.id)} />
                  </StaggerItem>
                ))}
              </Stagger>
              {presale.length > 0 && (
                <Reveal>
                  <CatTile wide hot name={c.presale} sub={c.presaleSub} count={presale.length} img={presale[0].photo} unit={c.items} onClick={() => go("preventa")} />
                </Reveal>
              )}
            </>
          ) : (
            <>
              <button className={s.back} onClick={() => go("")}>← {c.back}</button>
              <Reveal className="sec-head"><h2>{secName}</h2></Reveal>
              <Stagger key={sec} className={s.grid}>
                {list.map((p) => (
                  <StaggerItem key={p.slug}>
                    <button className={s.card} onClick={() => go(p.slug)} aria-label={tx(p.name, lang)}>
                      <span className={s.cardArt} style={{ background: `radial-gradient(circle at 50% 60%, ${p.colors[0].hex}33, transparent 70%), var(--gray)` }}>
                        <ProductArt p={p} />
                        {p.tag && <i className={s.tag}>{tx(p.tag, lang)}</i>}
                        <span className={s.quick}>{c.quick}</span>
                      </span>
                      <span className={s.cardInfo}>
                        <b>{tx(p.name, lang)}</b>
                        <span>{fmtMoney(p.price)}</span>
                      </span>
                    </button>
                  </StaggerItem>
                ))}
              </Stagger>
            </>
          )}
          <p className={s.note}>{c.placeholderNote}</p>
        </div>
      </section>
      </div>

      <AnimatePresence>
        {open && (
          <>
            <motion.div key="scrim" className={s.scrim} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setOpen(false)} />
            <motion.aside key="cart" className={s.cart} role="dialog" aria-label={c.cart} initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%" }} transition={{ type: "spring", stiffness: 260, damping: 32 }}>
              <header><h3>{c.cart}</h3><button onClick={() => setOpen(false)} aria-label={c.close}>✕</button></header>
              {rows.length === 0 ? <p className={s.empty}>{c.empty}</p> : (
                <ul>
                  {rows.map(({ l, info, price, max }) => (
                    <li key={l.sku}>
                      <span className={s.thumb}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {info.photo ? <img src={info.photo} alt="" loading="lazy" /> : <ProductArt p={info.product} col={info.color} />}
                      </span>
                      <div>
                        <b>{tx(info.product.name, lang)}</b>
                        <small>{skuLabel(l.sku, lang, c.size)}</small>
                        <div className={s.qty}>
                          <button onClick={() => cart.set(l.sku, l.qty - 1)} aria-label="−">−</button>
                          <span>{l.qty}</span>
                          <button onClick={() => cart.set(l.sku, l.qty + 1)} disabled={l.qty >= max} aria-label="+">+</button>
                        </div>
                        {l.qty > max && <small className={s.warn}>{max > 0 ? c.left.replace("{n}", String(max)) : c.soldOut}</small>}
                      </div>
                      <span>{fmtMoney(price * l.qty)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {rows.length > 0 && (
                <footer>
                  <div className={s.total}><span>{c.total}</span><b>{fmtMoney(total)}</b></div>
                  {SHOP_OPEN ? (
                    <>
                      <p>{c.flowOnline}</p>
                      <Link className="btn btn-red btn-block" href={href(lang, "tienda/carrito")} onClick={() => setOpen(false)}>{c.checkout}</Link>
                    </>
                  ) : (
                    <>
                      <p>{hasPresale ? c.flowPresale : c.flow}</p>
                      <button className="btn btn-red btn-block" onClick={send}>{c.whatsapp}</button>
                      {copied && <small className={s.copied} role="status">{c.copied}</small>}
                    </>
                  )}
                </footer>
              )}
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  );
}

/** Foto + opciones de compra de un producto (se usa en la página y en la vista rápida). */
function ProductPanel({ p, catalog, onAdd }: { p: Product; catalog: Catalog | null; onAdd: (sku: string, qty: number, max: number) => void }) {
  const { lang } = useI18n();
  const c = COPY[lang];
  const [color, setColor] = useState<MerchColor>(p.colors.find((x) => x.gallery) ?? p.colors[0]);
  const [size, setSize] = useState(p.sizes.length ? "" : "—");
  const [qty, setQty] = useState(1);
  const [shot, setShot] = useState(0);
  const thumbsRef = useRef<HTMLDivElement>(null);
  const shots = color.gallery ?? p.gallery;
  const pending = !color.gallery && p.colors.length > 1;
  const total = shots?.length ?? 0;
  const go = (d: number) => setShot((i) => (i + d + total) % total);
  // la miniatura activa se desplaza a la vista sin mover la página
  useEffect(() => {
    const el = thumbsRef.current?.children[shot] as HTMLElement | undefined;
    if (el) thumbsRef.current?.scrollTo({ left: el.offsetLeft - 8, behavior: "smooth" });
  }, [shot]);
  const [err, setErr] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "0px 0px -15% 0px" });
  // lo que manda el servidor: precio, preventa, unidades que quedan y tope por pedido
  const liveProduct = catalog?.products.find((x) => x.code === p.sku);
  const sku = size ? skuFor(p, color, size === "—" ? "" : size) : null;
  const live = sku ? liveVariant(catalog, sku) : undefined;
  const price = live?.price_cop ?? p.price;
  const compare = live?.compare_at_cop ?? null;
  const left = sku ? sellable(catalog, sku) : null;
  const presaleLeft = liveProduct?.preorder_left ?? null;
  const soldOutAll = presaleLeft === 0 || (!!liveProduct && liveProduct.variants.length > 0 && liveProduct.variants.every((v) => v.available === 0));
  const maxQty = Math.max(1, Math.min(live?.max ?? CART_MAX_QTY, left ?? Infinity));
  const outOf = (z: string) => !!catalog && sellable(catalog, skuFor(p, color, z === "—" ? "" : z)) === 0;
  const submit = () => {
    if (!sku) { setErr(true); return; }
    if (soldOutAll || left === 0) return;
    onAdd(sku, Math.min(qty, maxQty), Math.min(live?.max ?? CART_MAX_QTY, left ?? Infinity));
    setQty(1);
  };
  const specs: [string, string | undefined][] = [
    [c.fit, p.fit && tx(p.fit, lang)],
    [c.material, p.material && tx(p.material, lang)],
    [c.care, p.care && tx(p.care, lang)],
    [c.sku, p.sku],
  ];
  return (
    <div ref={ref} className={`${s.panel} ${s.reveal}`} data-in={inView}>
      <div className={s.artCol}>
        <div className={s.modalArt} style={{ background: `radial-gradient(circle at 50% 60%, ${color.hex}55, transparent 70%), var(--ink-2)` }}>
          {shots?.length ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={shot} className={s.mainShot} src={shots[shot].src} alt={tx(shots[shot].alt, lang)} decoding="async" />
          ) : (
            <motion.div key={color.id} initial={{ opacity: 0, rotate: -8, scale: 0.9 }} animate={{ opacity: 1, rotate: 0, scale: 1 }} transition={{ type: "spring", stiffness: 200, damping: 16 }}>
              <ProductArt p={p} col={color} />
            </motion.div>
          )}
          {shots && shots.length > 1 && (
            <>
              <button className={`${s.arrow} ${s.prev}`} onClick={() => go(-1)} aria-label={c.prev}>‹</button>
              <button className={`${s.arrow} ${s.next}`} onClick={() => go(1)} aria-label={c.next}>›</button>
              <span className={s.counter} aria-hidden>{shot + 1} / {shots.length}</span>
            </>
          )}
          {(!p.photo || pending) && <small className={s.photoNote}>{pending ? c.colorSoon : c.photoSoon}</small>}
        </div>
        {shots && shots.length > 1 && (
          <div className={s.thumbs} ref={thumbsRef}>
            {shots.map((g, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <button key={g.src} aria-label={tx(g.alt, lang)} aria-pressed={i === shot} className={i === shot ? s.thumbOn : ""} onClick={() => setShot(i)}><img src={g.src} alt="" loading="lazy" /></button>
            ))}
          </div>
        )}
      </div>
      <div className={s.modalInfo}>
        {p.tag && <span className="tag">{tx(p.tag, lang)}</span>}
        <h3>{tx(p.name, lang)}</h3>
        <b className={s.price}>{fmtMoney(price)}{compare && compare > price && <s className={s.compare}>{fmtMoney(compare)}</s>}</b>
        <p>{tx(p.desc, lang)}</p>
        {p.presale && <p className={s.presale}>{c.presaleNote}</p>}
        {presaleLeft !== null ? (
          <p className={s.stock}><i className="dot-live" /> {presaleLeft > 0 ? c.stock.replace("{n}", String(presaleLeft)) : c.soldOut}</p>
        ) : !catalog && p.stock != null ? (
          <p className={s.stock}><i className="dot-live" /> {c.stock.replace("{n}", String(p.stock))}</p>
        ) : null}
        {p.colors.length > 1 ? (
          <>
            <div className={s.label}>{c.color}: <b>{tx(color.name, lang)}</b></div>
            <div className={s.swatches}>
              {p.colors.map((col) => <button key={col.id} aria-label={tx(col.name, lang)} aria-pressed={col.id === color.id} className={col.id === color.id ? s.swOn : ""} style={{ background: col.hex }} onClick={() => setColor(col)} />)}
            </div>
          </>
        ) : (
          <div className={s.label}>{c.color}: <b>{tx(color.name, lang)}</b></div>
        )}
        {p.sizes.length > 0 && (
          <>
            <div className={s.label}>{c.size} {err && <em>{c.pickSize}</em>}</div>
            <div className={s.sizes}>
              {p.sizes.map((z) => <button key={z} aria-pressed={z === size} disabled={outOf(z)} className={z === size ? s.szOn : ""} onClick={() => { setSize(z); setQty(1); setErr(false); }}>{z}</button>)}
            </div>
          </>
        )}
        <div className={s.buyRow}>
          <div className={s.qty}>
            <button onClick={() => setQty((q) => Math.max(1, q - 1))} aria-label="−">−</button><span>{qty}</span><button onClick={() => setQty((q) => Math.min(maxQty, q + 1))} disabled={qty >= maxQty} aria-label="+">+</button>
          </div>
          <button className="btn btn-red" onClick={submit} disabled={soldOutAll || left === 0}>{soldOutAll || left === 0 ? c.soldOut : c.add}</button>
        </div>
        {left !== null && left > 0 && left <= 5 && <p className={s.fewLeft} role="status">{c.left.replace("{n}", String(left))}</p>}
        <dl className={s.specs}>
          {specs.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          {p.delivery && <div><dt>{c.delivery}</dt><dd>{tx(p.delivery, lang)}</dd></div>}
          {p.returns && <div><dt>{c.returns}</dt><dd>{tx(p.returns, lang)}</dd></div>}
        </dl>
      </div>
    </div>
  );
}

/** Tarjeta de categoría: foto de fondo, nombre grande y cuántos productos tiene. */
function CatTile({ name, count, img, unit, sub, wide, hot, onClick }: { name: string; count: number; img?: string; unit: string; sub?: string; wide?: boolean; hot?: boolean; onClick: () => void }) {
  return (
    <button className={`${s.tile} ${wide ? s.tileWide : ""} ${hot ? s.tileHot : ""}`} onClick={onClick}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {img && <img src={img} alt="" loading="lazy" decoding="async" />}
      <span className={s.tileText}>
        <b>{name}</b>
        {sub && <em>{sub}</em>}
        <small>{count} {unit} →</small>
      </span>
    </button>
  );
}
