"use client";

/**
 * Resultado del pago. Wompi devuelve al comprador aquí con ?orden=<id>&id=<transacción>.
 * La página no decide nada: le pide al Worker el estado, y el Worker verifica la transacción
 * directamente con Wompi antes de responder. Mientras el banco no confirme, pregunta otra vez.
 */
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ApiError, fetchOrder, type ServerOrder } from "@/features/checkout/lib/api";
import { pendingOrder } from "@/features/checkout/lib/wompi";
import { useI18n } from "@/shared/providers/I18nProvider";
import { productBySku } from "@/features/shop/data/shop";
import { skuLabel } from "../lib/label";
import { fmtMoney, href, tx } from "@/shared/lib/format";
import { cart } from "../lib/cart";
import { fmtMinor } from "../lib/api";
import { SHOP_COPY } from "../copy/shop";
import co from "@/features/checkout/components/checkout.module.css";

type View = "checking" | "paid" | "pending" | "declined" | "expired" | "notfound" | "error";

const EASE = [0.22, 1, 0.36, 1] as const;
const FAST_MS = 2500;
const SLOW_MS = 10000;
const FAST_FOR_MS = 2 * 60 * 1000;
const UNCONFIRMED_AFTER_MS = 45 * 1000;

function viewOf(o: ServerOrder, hasTx: boolean, elapsed: number): View {
  if (o.status === "paid") return "paid";
  if (o.status === "expired" || o.status === "cancelled" || o.status === "declined") return "expired";
  const p = o.payment?.status;
  if (p === "declined" || p === "error" || p === "voided") return "declined";
  if (p === "pending") return "pending";
  // Sin pago registrado todavía: si Wompi nos dio transacción, puede estar por llegar
  return hasTx && elapsed < UNCONFIRMED_AFTER_MS ? "checking" : "declined";
}

export function OrderResult() {
  const { lang } = useI18n();
  const c = SHOP_COPY[lang];
  const reduce = useReducedMotion();
  const params = useSearchParams();
  const id = params.get("orden");
  const txId = params.get("id");
  const [order, setOrder] = useState<ServerOrder | null>(null);
  const [view, setView] = useState<View>("checking");
  const started = useRef(Date.now());

  useEffect(() => {
    if (!id) { setView("notfound"); return; }
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const elapsed = Date.now() - started.current;
      try {
        const o = await fetchOrder(id, txId);
        if (stop) return;
        setOrder(o);
        const v = viewOf(o, !!txId, elapsed);
        setView(v);
        if (v === "paid") { cart.clear(); pendingOrder.clear(); }
        if (v === "expired") pendingOrder.clear();
        if (v === "checking" || v === "pending") timer = setTimeout(tick, elapsed < FAST_FOR_MS ? FAST_MS : SLOW_MS);
      } catch (err) {
        if (stop) return;
        if (err instanceof ApiError && err.code === "not_found") { setView("notfound"); return; }
        timer = setTimeout(tick, SLOW_MS); // sin conexión: reintenta
      }
    };
    tick();
    return () => { stop = true; clearTimeout(timer); };
  }, [id, txId]);

  const icon = view === "paid" ? "✓" : view === "declined" || view === "expired" || view === "notfound" ? "✕" : "⟳";
  const tone = view === "paid" ? co.ok : view === "checking" || view === "pending" ? co.wait : co.bad;
  const title = { checking: c.checking, paid: c.paidTitle, pending: c.pendingTitle, declined: c.declinedTitle, expired: c.expiredTitle, notfound: c.notFound, error: c.errors.server }[view];
  const sub = { checking: "", paid: c.paidSub, pending: c.pendingSub, declined: c.declinedSub, expired: c.expiredSub, notfound: "", error: "" }[view];
  const spinning = view === "checking" || view === "pending";

  return (
    <div className={co.grid} style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.section key={view} initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.22, ease: EASE }}>
          <div className={co.result} role="status" aria-live="polite">
            <motion.div className={`${co.resIcon} ${tone}`}
              animate={spinning && !reduce ? { rotate: 360 } : { rotate: 0 }}
              transition={spinning ? { repeat: Infinity, duration: 1.6, ease: "linear" } : { duration: 0 }}>
              {icon}
            </motion.div>
            <h2>{title}</h2>
            {order && view !== "notfound" && <div className={co.orderNo}>{c.order} <b>{order.number}</b> · {fmtMoney(order.total_cop)}</div>}
            {sub && <p>{sub}</p>}
          </div>

          {view === "paid" && order && (
            <div className={co.sumBox} style={{ maxWidth: 520, margin: "24px auto 0" }}>
              <h4>{c.summary}</h4>
              {order.items.filter((i) => i.sku).map((i) => (
                <div key={i.sku} className={co.line}>
                  <span>{tx(productBySku(i.sku!)?.name ?? { es: i.sku!, en: i.sku! }, lang)} · {skuLabel(i.sku!, lang, c.size, i.size)} × {i.qty}</span>
                  <b>{fmtMoney(i.unit_price_cop * i.qty)}</b>
                </div>
              ))}
              <div className={co.line}><span>{c.shippingLine}</span><b>{order.shipping_cop ? fmtMoney(order.shipping_cop) : c.free}</b></div>
              {order.payment?.fee_minor && order.payment.amount_minor != null ? (
                <>
                  <div className={co.line}><span>{c.orderLine}</span><b>{fmtMoney(order.total_cop)}</b></div>
                  <div className={co.line}><span>{c.feeLine}</span><b>{fmtMinor(order.payment.fee_minor, order.payment.currency)}</b></div>
                  <div className={`${co.line} ${co.totalLine}`}><span>{c.paidTotal}</span><b>{fmtMinor(order.payment.amount_minor, order.payment.currency)}</b></div>
                </>
              ) : (
                <div className={`${co.line} ${co.totalLine}`}><span>{c.total}</span><b>{fmtMoney(order.total_cop)}</b></div>
              )}
            </div>
          )}

          <div className={co.actions} style={{ justifyContent: "center" }}>
            {view === "declined" && <Link href={href(lang, "tienda/carrito")} className="btn btn-red">{c.retry}</Link>}
            {(view === "expired" || view === "notfound") && <Link href={href(lang, "tienda/carrito")} className="btn btn-red">{c.backCart}</Link>}
            {(view === "paid" || view === "expired" || view === "notfound") && <Link href={href(lang, "tienda")} className="btn btn-outline">{c.keepShopping}</Link>}
          </div>
        </motion.section>
      </AnimatePresence>
    </div>
  );
}
