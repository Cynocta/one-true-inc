"use client";

/**
 * Botón de PayPal (SDK oficial). El servidor crea la orden de PayPal con el monto en USD
 * (POST /api/orders/:id/paypal) y la captura (POST /api/orders/:id/paypal/capture); el navegador
 * solo abre la ventana de PayPal. El resultado lo decide el Worker con la API de PayPal.
 */
import { ApiError, call, type ServerOrder } from "./api";

type Actions = { restart: () => Promise<void> };
type ButtonsConfig = {
  style?: Record<string, unknown>;
  createOrder: () => Promise<string>;
  onApprove: (data: { orderID: string }, actions: Actions) => Promise<void>;
  onCancel?: () => void;
  onError?: (err: unknown) => void;
};
type PayPalSdk = { Buttons: (c: ButtonsConfig) => { render: (el: HTMLElement) => Promise<void>; close: () => Promise<void>; isEligible: () => boolean } };
declare global { interface Window { paypal?: PayPalSdk } }

let loading: { key: string; p: Promise<PayPalSdk> } | null = null;

export function loadPayPal(clientId: string, lang: "es" | "en"): Promise<PayPalSdk> {
  const key = `${clientId}|${lang}`;
  if (loading?.key === key) return loading.p;
  const params = new URLSearchParams({
    "client-id": clientId, currency: "USD", intent: "capture", components: "buttons",
    "disable-funding": "paylater,venmo", locale: lang === "es" ? "es_CO" : "en_US",
  });
  const p = new Promise<PayPalSdk>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = `https://www.paypal.com/sdk/js?${params}`;
    s.async = true;
    s.dataset.namespace = "paypal";
    s.onload = () => (window.paypal ? resolve(window.paypal) : reject(new Error("paypal")));
    s.onerror = () => { loading = null; s.remove(); reject(new Error("paypal")); };
    document.head.appendChild(s);
  });
  loading = { key, p };
  return p;
}

export const createPayPalOrder = (orderId: string) =>
  call<{ id: string; reference: string; amountMinor: number; currency: string }>(`/api/orders/${orderId}/paypal`, { method: "POST", body: "{}" });

export const capturePayPal = (orderId: string, paypalOrderId: string) =>
  call<ServerOrder>(`/api/orders/${orderId}/paypal/capture`, { method: "POST", body: JSON.stringify({ paypalOrderId }) });

export { ApiError };
