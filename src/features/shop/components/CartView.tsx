"use client";

/**
 * Carrito + checkout de la tienda (etapa 1: sin Wompi).
 * El servidor decide precio, envío y stock; aquí solo se muestra un estimado hasta que
 * llega el pedido. Al crear el pedido se reservan las unidades por `hold_minutes`.
 */
import { MinusIcon, PlusIcon } from "@phosphor-icons/react/dist/ssr";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, CHECKOUT_LIVE, fetchOrder, readUtm, type ServerOrder } from "@/features/checkout/lib/api";
import { openWompi, pendingOrder, startPayment } from "@/features/checkout/lib/wompi";
import { useI18n } from "@/shared/providers/I18nProvider";
import { skuInfo } from "@/features/shop/data/merch";
import { DEPARTMENTS, productBySku } from "@/features/shop/data/shop";
import { fmtMoney, href, tx } from "@/shared/lib/format";
import { createShopOrder, feeGross, sellable, usdTotal } from "../lib/api";
import { PayPalPay } from "./PayPalPay";
import { useTurnstile } from "@/features/checkout/lib/turnstile";
import { demoShopOrder } from "../lib/demo";
import { CART_MAX_QTY, cart, useCart } from "../lib/cart";
import { SHOP_COPY } from "../copy/shop";
import { skuLabel } from "../lib/label";
import { useCatalog } from "../hooks/useCatalog";
import co from "@/features/checkout/components/checkout.module.css";
import s from "./shop.module.css";

const EASE = [0.22, 1, 0.36, 1] as const;
const digits = (v: string) => v.replace(/\D/g, "");

type Buyer = { name: string; docType: string; doc: string; email: string; phone: string; consent: boolean; terms: boolean; news: boolean };
type Ship = { method: string; address: string; details: string; city: string; department: string };
type Order = ServerOrder & { shipping_cop?: number };

export function CartView() {
  const { lang } = useI18n();
  const c = SHOP_COPY[lang];
  const human = useTurnstile(lang);
  const reduce = useReducedMotion();
  const params = useSearchParams();
  const lines = useCart();
  const { catalog, state, reload } = useCatalog();

  const [buyer, setBuyer] = useState<Buyer>({ name: "", docType: "CC", doc: "", email: "", phone: "", consent: false, terms: false, news: false });
  const [ship, setShip] = useState<Ship>({ method: "", address: "", details: "", city: "", department: "" });
  const [errors, setErrors] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [badSku, setBadSku] = useState<string | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [editing, setEditing] = useState(true);
  const [left, setLeft] = useState(0);
  const [mounted, setMounted] = useState(false);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [demoPaid, setDemoPaid] = useState<Order | null>(null);
  useEffect(() => setMounted(true), []);

  // Retomar el pedido en curso (volvió de un pago rechazado o recargó la página)
  useEffect(() => {
    if (!CHECKOUT_LIVE) return;
    const id = pendingOrder.get();
    if (!id) return;
    fetchOrder(id).then((o) => {
      if (o.kind !== "shop") return;
      if (o.status === "paid") { cart.clear(); pendingOrder.clear(); return; }
      if (o.status === "pending") { setOrder(o); setEditing(false); }
      else pendingOrder.clear();
    }, () => { /* si no carga, sigue el carrito normal */ });
  }, []);

  const pay = async () => {
    if (!order || paying) return;
    // Demo: sin pasarela, el pago se aprueba al instante y no se cobra nada
    if (!CHECKOUT_LIVE) {
      setDemoPaid({ ...order, status: "paid", paid_at: new Date().toISOString() });
      setOrder(null); cart.clear();
      window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
      return;
    }
    setPaying(true); setApiError(null); setPayError(null);
    try {
      const p = await startPayment(order.id);
      const resultUrl = `${window.location.origin}${href(lang, "tienda/pedido")}?orden=${order.id}`;
      await openWompi(p, resultUrl);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "widget";
      const msg = c.errors[code] ?? c.errors.server;
      // Reserva vencida o sin intentos: se vuelve al carrito con el aviso arriba; lo demás, junto al botón
      if (code === "expired" || code === "attempts") { setApiError(msg); setOrder(null); setEditing(true); pendingOrder.clear(); }
      else setPayError(msg);
    } finally {
      setPaying(false);
    }
  };

  // Total en dólares para PayPal, con las tallas del pedido ya creado (null = sin PayPal)
  const usd = useMemo(() => order
    ? usdTotal(catalog, order.items.filter((i) => i.sku).map((i) => ({ sku: i.sku as string, qty: i.qty })), order.shipping_method, order.shipping_cop ?? 0)
    : null, [catalog, order]);
  const paypalOn = !!catalog?.paypal && usd !== null;
  // Wompi: total + tarifa de pago, en pesos enteros (la cifra final la fija el servidor al abrir el pago)
  const wompiTotal = order ? feeGross(catalog?.fees?.wompi, order.total_cop * 100, 100) / 100 : 0;

  const methods = catalog?.shipping ?? [];
  const method = methods.find((m) => m.code === ship.method) ?? methods[0];
  useEffect(() => { if (!ship.method && methods[0]) setShip((v) => ({ ...v, method: methods[0].code })); }, [methods, ship.method]);

  const rows = lines.map((l) => {
    const product = productBySku(l.sku);
    const info = skuInfo(l.sku);
    const variant = catalog?.products.flatMap((p) => p.variants).find((v) => v.sku === l.sku);
    const size = skuLabel(l.sku, lang, c.size, variant?.size);
    const price = variant?.price_cop ?? product?.price ?? 0;
    const max = Math.min(variant?.max ?? CART_MAX_QTY, sellable(catalog, l.sku) ?? Infinity);
    return { ...l, product, photo: info?.photo ?? product?.photos[0]?.src ?? "", size, price, max, over: !!catalog && l.qty > max };
  });
  const subtotal = rows.reduce((n, r) => n + r.price * r.qty, 0);
  const shippingCost = method ? (method.free_over_cop !== null && subtotal >= method.free_over_cop ? 0 : method.price_cop) : null;
  const total = subtotal + (shippingCost ?? 0);

  // Reserva: el fin lo marca el servidor
  const live = !!order && !editing;
  useEffect(() => {
    if (!order) return;
    const end = new Date(order.expires_at).getTime();
    const tick = () => setLeft(Math.max(0, Math.round((end - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [order]);
  const expired = !!order && left === 0;
  const mmss = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;

  const validate = () => {
    const e: Record<string, boolean> = {};
    if (buyer.name.trim().split(/\s+/).length < 2) e.name = true;
    if (digits(buyer.doc).length < 5) e.doc = true;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(buyer.email)) e.email = true;
    if (!/^3\d{9}$/.test(digits(buyer.phone))) e.phone = true;
    if (method?.needs_address) {
      if (ship.address.trim().length < 5) e.address = true;
      if (ship.city.trim().length < 2) e.city = true;
      if (!ship.department) e.department = true;
    }
    if (!buyer.consent) e.consent = true;
    if (!buyer.terms) e.terms = true;
    setErrors(e);
    return !Object.keys(e).length;
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy || !method) return;
    if (!validate()) return;
    setBusy(true); setApiError(null); setBadSku(null);
    try {
      const req = {
        items: lines.map((l) => ({ sku: l.sku, qty: l.qty })),
        buyer,
        shipping: method.needs_address ? { ...ship, method: method.code } : { method: method.code },
        replace: order?.id,
        utm: readUtm(params),
        turnstile: CHECKOUT_LIVE ? await human.token() : undefined,
      };
      const o = CHECKOUT_LIVE ? await createShopOrder(req) : demoShopOrder(req);
      setOrder(o);
      setEditing(false);
      if (CHECKOUT_LIVE) pendingOrder.set(o.id);
      window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "server";
      if (code === "out_of_stock" || code === "preorder_full") {
        setBadSku(err instanceof ApiError ? err.detail ?? null : null);
        await reload();
      }
      setApiError(c.errors[code] ?? c.errors.server);
    } finally {
      human.reset();
      setBusy(false);
    }
  };

  const fieldCtx = useMemo(() => ({ errors, invalid: c.invalid }), [errors, c.invalid]);

  if (!mounted) return <p className="muted">{c.loading}</p>;

  if (demoPaid) {
    return (
      <>
        <p className={s.preview} role="note">⚠ {c.demo}</p>
        <div className={co.result}>
          <div className={`${co.resIcon} ${co.ok}`}>✓</div>
          <h2>{c.paidTitle}</h2>
          <div className={co.orderNo}>{c.order} <b>{demoPaid.number}</b> · {fmtMoney(demoPaid.total_cop)}</div>
          <p>{c.paidSub}</p>
        </div>
        <div className={co.actions}>
          <Link href={href(lang, "tienda")} className="btn btn-dark">{c.keepShopping}</Link>
        </div>
      </>
    );
  }

  if (!lines.length && !order) {
    return (
      <div className={s.empty}>
        <p>{c.empty}</p>
        <Link href={href(lang, "tienda")} className="btn btn-dark">{c.keepShopping}</Link>
      </div>
    );
  }

  return (
    <FieldCtx.Provider value={fieldCtx}>
      <p className={s.preview} role="note">⚠ {CHECKOUT_LIVE ? c.preview : c.demo}</p>

      <AnimatePresence initial={false}>
        {(apiError || (state === "error" && !catalog)) && (
          <motion.p key={apiError ?? "offline"} className={co.alert} role="alert" initial={reduce ? false : { opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: EASE }}>
            {apiError ?? c.offline}
          </motion.p>
        )}
      </AnimatePresence>

      <div className={co.grid}>
        <div className={co.main}>
          {live && order ? (
            <section className={s.pay}>
              {!expired && <button type="button" className={s.payBack} onClick={() => { setEditing(true); if (expired) { setOrder(null); pendingOrder.clear(); } }}>← {c.edit}</button>}
              <p className={s.payEyebrow}>{c.order} <b>{order.number}</b></p>
              <h2 className={s.payTitle}>{expired ? c.expiredTitle : c.choosePay}</h2>
              <p className={s.payLead}>{expired ? c.holdExpired : c.payLead}</p>
              {expired && (
                <button type="button" className={`btn btn-dark ${s.payRetry}`} onClick={() => { setEditing(true); setOrder(null); pendingOrder.clear(); }}>{c.backToCart}</button>
              )}

              {!expired && (
                <>
                  <div className={s.options}>
                    <article className={s.option}>
                      <p className={s.optTag}>{c.wompiTag}</p>
                      <div className={s.optHead}>
                        <h3>Wompi</h3>
                        <b>{fmtMoney(wompiTotal)}</b>
                      </div>
                      <dl className={s.optBreak}>
                        <div><dt>{c.orderLine}</dt><dd>{fmtMoney(order.total_cop)}</dd></div>
                        <div><dt>{c.feeLine}</dt><dd>{fmtMoney(wompiTotal - order.total_cop)}</dd></div>
                      </dl>
                      <p className={s.optNote}>{c.wompiNote}</p>
                      <button type="button" className={`btn btn-red ${s.optBtn}`} onClick={pay} disabled={paying} aria-busy={paying}>
                        {paying ? c.paying : <>{c.payWith} <span className={s.wompiMark} role="img" aria-label="Wompi" /></>}
                      </button>
                      <div className={s.optMsgs}>{payError && <p className={s.optError} role="alert">{payError}</p>}</div>
                    </article>

                    {paypalOn && (
                      <PayPalPay
                        orderId={order.id} clientId={catalog!.paypal!.clientId} usdCents={usd!} fee={catalog?.fees?.paypal} lang={lang} c={c}
                        onPaid={() => {
                          cart.clear(); pendingOrder.clear();
                          window.location.assign(`${href(lang, "tienda/pedido")}?orden=${order.id}`);
                        }}
                        onFatal={(msg) => { setApiError(msg); setOrder(null); setEditing(true); pendingOrder.clear(); }}
                      />
                    )}
                  </div>
                  <p className={s.paySecure}>{c.feeNote} {paypalOn ? c.secureBoth : c.secure}</p>
                </>
              )}
            </section>
          ) : (
            <form onSubmit={submit} noValidate>
              <h2 className={co.h2}>{c.items}</h2>
              <div className={s.lines}>
                {rows.map((r) => (
                  <div key={r.sku} className={s.line}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={r.photo} alt="" />
                    <div className={s.lineName}>
                      <b>{r.product ? tx(r.product.name, lang) : r.sku}</b>
                      <small>{r.size ? `${r.size} · ` : ""}{fmtMoney(r.price)} {c.each}</small>
                      {(r.over || badSku === r.sku) && <small className={s.lineWarn}>{r.max > 0 ? c.fewLeft(r.max) : c.soldOut}</small>}
                      <button type="button" onClick={() => cart.remove(r.sku)}>{c.remove}</button>
                    </div>
                    <div className={co.stepperNum} role="group" aria-label={`${c.qty} · ${r.size}`}>
                      <button type="button" onClick={() => cart.set(r.sku, r.qty - 1)} disabled={r.qty <= 1} aria-label={c.less}><MinusIcon size={16} weight="bold" /></button>
                      <b>{r.qty}</b>
                      <button type="button" onClick={() => cart.set(r.sku, r.qty + 1)} disabled={r.qty >= r.max} aria-label={c.more}><PlusIcon size={16} weight="bold" /></button>
                    </div>
                    <span className={s.lineTotal}>{fmtMoney(r.price * r.qty)}</span>
                  </div>
                ))}
              </div>

              <h2 className={co.h2}>{c.buyer}</h2>
              <div className={co.form}>
                <div className={co.full}><Field id="name" label={c.name}><input value={buyer.name} onChange={(e) => setBuyer({ ...buyer, name: e.target.value })} autoComplete="name" /></Field></div>
                <Field id="docType" label={c.docType}>
                  <select value={buyer.docType} onChange={(e) => setBuyer({ ...buyer, docType: e.target.value })}>
                    <option value="CC">CC</option><option value="CE">CE</option><option value="TI">TI</option><option value="NIT">NIT</option><option value="PP">{lang === "en" ? "Passport" : "Pasaporte"}</option>
                  </select>
                </Field>
                <Field id="doc" label={c.doc}><input value={buyer.doc} inputMode="numeric" onChange={(e) => setBuyer({ ...buyer, doc: e.target.value.replace(/[^0-9A-Za-z]/g, "").slice(0, 12) })} /></Field>
                <Field id="email" label={c.email} hint={c.emailHint}><input type="email" value={buyer.email} onChange={(e) => setBuyer({ ...buyer, email: e.target.value.trim() })} autoComplete="email" /></Field>
                <Field id="phone" label={c.phone} hint={c.phoneHint}><input inputMode="tel" value={buyer.phone} onChange={(e) => setBuyer({ ...buyer, phone: digits(e.target.value).slice(0, 10) })} placeholder="3001234567" autoComplete="tel-national" /></Field>
              </div>

              <h2 className={co.h2}>{c.delivery}</h2>
              <div className={s.methods} role="radiogroup" aria-label={c.delivery}>
                {methods.map((m) => {
                  const cost = m.free_over_cop !== null && subtotal >= m.free_over_cop ? 0 : m.price_cop;
                  return (
                    <label key={m.code} className={`${s.method} ${method?.code === m.code ? s.methodOn : ""}`}>
                      <input type="radio" name="envio" checked={method?.code === m.code} onChange={() => setShip({ ...ship, method: m.code })} />
                      <div>
                        <b>{tx(m.name, lang)}</b>
                        {m.note && <small>{tx(m.note, lang)}</small>}
                        {m.free_over_cop !== null && cost > 0 && <small>{c.freeOver(fmtMoney(m.free_over_cop))}</small>}
                      </div>
                      <span>{cost ? fmtMoney(cost) : c.free}</span>
                    </label>
                  );
                })}
              </div>
              {method?.needs_address && (
                <div className={co.form} style={{ marginTop: 18 }}>
                  <div className={co.full}><Field id="address" label={c.address}><input value={ship.address} onChange={(e) => setShip({ ...ship, address: e.target.value.slice(0, 120) })} placeholder={c.addressPh} autoComplete="street-address" /></Field></div>
                  <div className={co.full}><Field id="details" label={c.details2}><input value={ship.details} onChange={(e) => setShip({ ...ship, details: e.target.value.slice(0, 120) })} autoComplete="address-line2" /></Field></div>
                  <Field id="city" label={c.city}><input value={ship.city} onChange={(e) => setShip({ ...ship, city: e.target.value.slice(0, 60) })} autoComplete="address-level2" /></Field>
                  <Field id="department" label={c.department}>
                    <select value={ship.department} onChange={(e) => setShip({ ...ship, department: e.target.value })} autoComplete="address-level1">
                      <option value="">{c.chooseDept}</option>
                      {DEPARTMENTS.map((d) => <option key={d}>{d}</option>)}
                    </select>
                  </Field>
                </div>
              )}

              <div className={co.form} style={{ marginTop: 22 }}>
                {(["consent", "terms", "news"] as const).map((k) => (
                  <label key={k} className={`${co.check} ${co.full} ${errors[k] ? co.checkErr : ""}`}>
                    <input type="checkbox" checked={buyer[k]} onChange={(e) => setBuyer({ ...buyer, [k]: e.target.checked })} />
                    <span>{c[k]}</span>
                  </label>
                ))}
              </div>

              {/* Turnstile: vacío salvo que Cloudflare pida un desafío */}
              <div ref={human.ref} />
              <div className={co.actions}>
                <Link href={href(lang, "tienda")} className="btn btn-outline">← {c.keepShopping}</Link>
                <button type="submit" className="btn btn-red" disabled={busy || !lines.length || !method || rows.some((r) => r.over)} aria-busy={busy}>
                  {busy ? c.reserving : `${c.reserve} →`}
                </button>
              </div>
            </form>
          )}
        </div>

        <aside className={co.summary}>
          {live && !expired && (
            <div className={`${co.hold} ${left < 120 ? co.holdLow : ""}`}>
              <span>{c.hold}</span>
              <b>{mmss}</b>
              <motion.i style={{ scaleX: left / ((catalog?.hold_minutes ?? 15) * 60) }} />
            </div>
          )}
          <div className={co.sumBox}>
            <h4>{c.summary}</h4>
            {(live && order ? order.items.filter((i) => i.sku).map((i) => ({ key: i.sku!, name: productBySku(i.sku!)?.name, size: skuLabel(i.sku!, lang, c.size, i.size), qty: i.qty, amount: i.unit_price_cop * i.qty }))
              : rows.map((r) => ({ key: r.sku, name: r.product?.name, size: r.size, qty: r.qty, amount: r.price * r.qty }))).map((x) => (
              <div key={x.key} className={co.line}><span>{x.name ? tx(x.name, lang) : x.key} · {x.size} × {x.qty}</span><b>{fmtMoney(x.amount)}</b></div>
            ))}
            <div className={co.line}><span>{c.subtotal}</span><b>{fmtMoney(live && order ? order.subtotal_cop : subtotal)}</b></div>
            <div className={co.line}>
              <span>{c.shippingLine}</span>
              <b>{live && order ? (order.shipping_cop ? fmtMoney(order.shipping_cop) : c.free) : shippingCost === null ? c.shippingTbd : shippingCost ? fmtMoney(shippingCost) : c.free}</b>
            </div>
            <div className={`${co.line} ${co.totalLine}`}>
              <span>{c.total}</span>
              <b>{fmtMoney(live && order ? order.total_cop : total)}</b>
            </div>
            {CHECKOUT_LIVE && <p className={s.sumFee}>{c.feeLater}</p>}
          </div>
        </aside>
      </div>
    </FieldCtx.Provider>
  );
}

/** Campo con su error (fuera del componente para no perder el foco al escribir) */
const FieldCtx = createContext<{ errors: Record<string, boolean>; invalid: string }>({ errors: {}, invalid: "" });

function Field({ id, label, children, hint }: { id: string; label: string; children: ReactNode; hint?: string }) {
  const { errors, invalid } = useContext(FieldCtx);
  return (
    <label className={`${co.field} ${errors[id] ? co.fieldErr : ""}`}>
      <span>{label}</span>
      {children}
      {errors[id] ? <small className={co.err}>{invalid}</small> : hint ? <small>{hint}</small> : null}
    </label>
  );
}
