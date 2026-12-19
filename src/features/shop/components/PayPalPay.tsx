"use client";

/**
 * Segundo medio de pago del pedido: PayPal, en dólares. Va debajo del botón de Wompi y solo aparece
 * si el catálogo trae el client id y todo el pedido tiene precio en USD.
 * El botón lo dibuja el SDK de PayPal; aquí solo se reserva su alto (sin saltos) y se muestra cuando está listo.
 */
import { useEffect, useRef, useState } from "react";
import { ApiError, capturePayPal, createPayPalOrder, loadPayPal } from "@/features/checkout/lib/paypal";
import type { ServerOrder } from "@/features/checkout/lib/api";
import { fmtUsd } from "../lib/api";
import type { ShopCopy } from "../copy/shop";
import s from "./shop.module.css";

interface Props {
  orderId: string;
  clientId: string;
  usdCents: number;
  lang: "es" | "en";
  c: ShopCopy;
  onPaid: (order: ServerOrder) => void;
  onError: (message: string, code: string) => void;
}

export function PayPalPay({ orderId, clientId, usdCents, lang, c, onPaid, onError }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [failed, setFailed] = useState(false);
  // Los callbacks del SDK se crean una vez: leen siempre la última versión de las props
  const latest = useRef({ onPaid, onError, c });
  latest.current = { onPaid, onError, c };

  useEffect(() => {
    let closed = false;
    let buttons: { close: () => Promise<void> } | null = null;
    const msg = (code: string) => latest.current.c.errors[code as keyof ShopCopy["errors"]] ?? latest.current.c.errors.paypal;

    loadPayPal(clientId, lang).then((paypal) => {
      if (closed || !box.current) return;
      const b = paypal.Buttons({
        style: { layout: "horizontal", color: "black", shape: "rect", label: "paypal", height: 48, tagline: false },
        createOrder: async () => {
          try { return (await createPayPalOrder(orderId)).id; }
          catch (err) {
            const code = err instanceof ApiError ? err.code : "paypal";
            latest.current.onError(msg(code), code);
            throw err;
          }
        },
        onApprove: async (data, actions) => {
          setCapturing(true);
          try {
            const order = await capturePayPal(orderId, data.orderID);
            if (order.status === "paid") latest.current.onPaid(order);
            else latest.current.onError(msg("paypal_declined"), "paypal_declined");
          } catch (err) {
            // Tarjeta rechazada dentro de PayPal: se reabre la ventana para elegir otra
            if (err instanceof ApiError && err.status === 402) return actions.restart();
            const code = err instanceof ApiError ? err.code : "paypal";
            latest.current.onError(msg(code), code);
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
    <div className={s.paypal}>
      <p className={s.paypalOr}><span>{c.paypalOr}</span></p>
      <p className={s.paypalNote}>{c.paypalNote} <b>{fmtUsd(usdCents)}</b></p>
      <div ref={box} className={s.paypalBtn} data-ready={ready} aria-busy={!ready || capturing} />
      {capturing && <p className={s.paypalNote} role="status">{c.paypalCapturing}</p>}
    </div>
  );
}
