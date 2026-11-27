"use client";

/**
 * Pago con el Widget de Wompi. El servidor da la referencia y la firma de integridad
 * (POST /api/orders/:id/pay); el resultado NUNCA se toma del navegador: la página de
 * resultado le pide al Worker que verifique la transacción con Wompi.
 */
import { call } from "./api";

export interface PaymentStart {
  publicKey: string;
  reference: string;
  amountInCents: number;
  currency: string;
  expirationTime: string;
  signature: { integrity: string };
  number: string;
  kind: "shop" | "tickets";
  customer: { email: string | null; full_name: string | null; phone: string | null; doc_type: string | null; doc: string | null };
  shipTo: { address?: string | null; details?: string | null; city?: string | null; department?: string | null } | null;
}

type WidgetResult = { transaction?: { id?: string; status?: string } };
type WidgetCtor = new (config: Record<string, unknown>) => { open: (cb: (r: WidgetResult) => void) => void };
declare global { interface Window { WidgetCheckout?: WidgetCtor } }

const SCRIPT = "https://checkout.wompi.co/widget.js";
let loading: Promise<void> | null = null;

function loadWidget(): Promise<void> {
  if (window.WidgetCheckout) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => (window.WidgetCheckout ? resolve() : reject(new Error("widget")));
    s.onerror = () => { loading = null; s.remove(); reject(new Error("widget")); };
    document.head.appendChild(s);
  });
  return loading;
}

export const startPayment = (orderId: string) => call<PaymentStart>(`/api/orders/${orderId}/pay`, { method: "POST", body: "{}" });

/** Tipos de documento de nuestro formulario → los que entiende Wompi */
const LEGAL_ID: Record<string, string> = { CC: "CC", CE: "CE", TI: "TI", NIT: "NIT", PA: "PP", PP: "PP" };

/**
 * Abre el Widget. Cuando Wompi termina (o el comprador vuelve de PSE), se va a `resultUrl`
 * con ?id=<transacción>; esa página verifica en el servidor.
 */
export async function openWompi(p: PaymentStart, resultUrl: string) {
  await loadWidget();
  const phone = (p.customer.phone ?? "").replace(/^\+57/, "");
  const customerData: Record<string, string> = {};
  if (p.customer.email) customerData.email = p.customer.email;
  if (p.customer.full_name) customerData.fullName = p.customer.full_name;
  if (phone) { customerData.phoneNumber = phone; customerData.phoneNumberPrefix = "+57"; }
  if (p.customer.doc && p.customer.doc_type && LEGAL_ID[p.customer.doc_type]) {
    customerData.legalId = p.customer.doc;
    customerData.legalIdType = LEGAL_ID[p.customer.doc_type];
  }
  const config: Record<string, unknown> = {
    currency: p.currency,
    amountInCents: p.amountInCents,
    reference: p.reference,
    publicKey: p.publicKey,
    signature: p.signature,
    expirationTime: p.expirationTime,
    redirectUrl: resultUrl,
    customerData,
  };
  if (p.shipTo?.address && p.shipTo.city) {
    config.shippingAddress = {
      addressLine1: p.shipTo.address,
      ...(p.shipTo.details ? { addressLine2: p.shipTo.details } : {}),
      country: "CO",
      region: p.shipTo.department ?? "",
      city: p.shipTo.city,
      name: p.customer.full_name ?? "",
      phoneNumber: phone,
    };
  }
  const widget = new window.WidgetCheckout!(config);
  widget.open((result) => {
    const tx = result?.transaction?.id;
    window.location.assign(tx ? `${resultUrl}${resultUrl.includes("?") ? "&" : "?"}id=${encodeURIComponent(tx)}` : resultUrl);
  });
}

/** Pedido de la tienda en curso (para retomarlo al volver del pago o recargar) */
const KEY = "ot-shop-order";
export const pendingOrder = {
  get(): string | null { try { return localStorage.getItem(KEY); } catch { return null; } },
  set(id: string) { try { localStorage.setItem(KEY, id); } catch { /* sin almacenamiento: no se retoma */ } },
  clear() { try { localStorage.removeItem(KEY); } catch { /* idem */ } },
};
