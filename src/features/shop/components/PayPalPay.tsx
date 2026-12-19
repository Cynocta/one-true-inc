"use client";

/**
 * Segundo medio de pago del pedido: PayPal, en dólares. Va debajo del botón de Wompi y solo aparece
 * si el catálogo trae el client id y todo el pedido tiene precio en USD.
 * El botón lo dibuja el SDK de PayPal; aquí solo se reserva su alto (sin saltos) y se muestra cuando está listo.
 */
import { useEffect, useRef, useState } from "react";
import { ApiError, capturePayPal, createPayPalOrder, loadPayPal } from "@/features/checkout/lib/paypal";
import type { ServerOrder } from "@/features/checkout/lib/api";
import { feeGross, fmtUsd, type PaymentFee } from "../lib/api";
import type { ShopCopy } from "../copy/shop";
import s from "./shop.module.css";

interface Props {
  orderId: string;
  clientId: string;
  usdCents: number;
  /** Tarifa de pago de PayPal (se suma al total en dólares) */
  fee?: PaymentFee;
  lang: "es" | "en";
  c: ShopCopy;
  onPaid: (order: ServerOrder) => void;
  /** Reserva vencida o sin intentos: el carrito vuelve a empezar */
  onFatal: (message: string) => void;
}

const FATAL = new Set(["expired", "attempts"]);

export function PayPalPay({ orderId, clientId, usdCents, fee, lang, c, onPaid, onFatal }: Props) {
  const total = feeGross(fee, usdCents, 1);
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Los callbacks del SDK se crean una vez: leen siempre la última versión de las props
  const latest = useRef({ onPaid, onFatal, c });
  latest.current = { onPaid, onFatal, c };

  useEffect(() => {
    let closed = false;
    let buttons: { close: () => Promise<void> } | null = null;
    const msg = (code: string) => latest.current.c.errors[code as keyof ShopCopy["errors"]] ?? latest.current.c.errors.paypal;
    const fail = (code: string) => (FATAL.has(code) ? latest.current.onFatal(msg(code)) : setError(msg(code)));

    loadPayPal(clientId, lang).then((paypal) => {
      if (closed || !box.current) return;
      const b = paypal.Buttons({
        style: { layout: "horizontal", color: "white", shape: "rect", label: "paypal", height: 52, tagline: false },
        createOrder: async () => {
          setError(null);
          try { return (await createPayPalOrder(orderId)).id; }
          catch (err) {
            fail(err instanceof ApiError ? err.code : "paypal");
            throw err;
          }
        },
        onApprove: async (data, actions) => {
          setCapturing(true);
          try {
            const order = await capturePayPal(orderId, data.orderID);
            if (order.status === "paid") latest.current.onPaid(order);
            else fail("paypal_declined");
          } catch (err) {
            // Tarjeta rechazada dentro de PayPal: se reabre la ventana para elegir otra
            if (err instanceof ApiError && err.status === 402) return actions.restart();
            fail(err instanceof ApiError ? err.code : "paypal");
          } finally {
            setCapturing(false);
          }
        },
        onError: () => { /* createOrder/onApprove ya mostraron el error */ },
      });
      if (!b.isEligible()) { setFailed(true); return; }
      buttons = b;
      b.render(box.current).then(() => !closed && setReady(true), () => !closed && setFailed(true));
    }, () => !closed && setFailed(true));

    return () => { closed = true; buttons?.close().catch(() => {}); };
  }, [clientId, lang, orderId]);

  // Si el SDK no carga (bloqueador, sin red), Wompi sigue ahí: no se muestra nada
  if (failed) return null;

  return (
    <article className={s.option}>
      <p className={s.optTag}>{c.paypalTag}</p>
      <div className={s.optHead}>
        <h3>PayPal</h3>
        <b>{fmtUsd(total)}</b>
      </div>
      <dl className={s.optBreak}>
        <div><dt>{c.orderLine}</dt><dd>{fmtUsd(usdCents)}</dd></div>
        <div><dt>{c.feeLine}</dt><dd>{fmtUsd(total - usdCents)}</dd></div>
      </dl>
      <p className={s.optNote}>{c.paypalNote}</p>
      <div ref={box} className={s.ppSlot} data-ready={ready} aria-busy={!ready || capturing} />
      <div className={s.optMsgs}>
        {capturing && <p className={s.optStatus} role="status">{c.paypalCapturing}</p>}
        {error && <p className={s.optError} role="alert">{error}</p>}
      </div>
    </article>
  );
}
