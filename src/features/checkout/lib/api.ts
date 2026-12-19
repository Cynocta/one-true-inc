/**
 * Cliente de la API de órdenes (worker/index.ts). Solo se usa en modo "live":
 *   NEXT_PUBLIC_CHECKOUT_MODE=live  → precio, cupo y reserva los decide el servidor.
 *   (sin definir)                   → checkout simulado de siempre (demo.ts), sin servidor.
 */

export const CHECKOUT_LIVE = process.env.NEXT_PUBLIC_CHECKOUT_MODE === "live";

export interface Availability {
  event: string;
  on_sale: boolean;
  phase: number | null;
  hold_minutes: number;
  max_per_order: number;
  zones: { code: string; kind: "general" | "seat" | "box"; total: number; available: number; price_cop: number | null }[];
  taken: string[];
  addons: { code: string; price_cop: number; max: number }[];
}

export interface ServerOrder {
  id: string;
  number: string;
  event: string;
  status: "pending" | "paid" | "declined" | "expired" | "refunded" | "cancelled";
  expires_at: string;
  paid_at: string | null;
  subtotal_cop: number;
  fees_cop: number;
  total_cop: number;
  kind?: "tickets" | "shop";
  payment?: {
    status: "pending" | "approved" | "declined" | "voided" | "error"; method: string | null; at: string;
    /** Lo cobrado de verdad: moneda, monto y tarifa de pago (centavos) */
    provider?: string; currency?: "COP" | "USD"; amount_minor?: number | null; fee_minor?: number;
  } | null;
  shipping_method?: string | null;
  shipping_cop?: number;
  items: { zone: string | null; unit: string | null; addon: string | null; product?: string | null; sku?: string | null; size?: string | null; qty: number; unit_price_cop: number }[];
}

export interface OrderRequest {
  event: string;
  zone: string;
  units?: string[];
  qty?: number;
  addons: Record<string, number>;
  buyer: { name: string; email: string; phone: string; docType: string; doc: string; consent: boolean; terms: boolean; news: boolean };
  replace?: string;
  utm?: Record<string, string>;
  turnstile?: string;
}

/** Código de error de la API: unit_taken, sold_out, event_closed, rate, buyer, consent, max, config, server, network… */
export class ApiError extends Error {
  /** detail: dato extra del servidor, p. ej. el SKU agotado */
  constructor(public code: string, public status = 0, public detail?: string) { super(code); }
}

export async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try { r = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } }); }
  catch { throw new ApiError("network"); }
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const err = (data ?? {}) as { error?: string; detail?: string };
    throw new ApiError(err.error ?? "server", r.status, err.detail);
  }
  return data as T;
}

export const fetchAvailability = (event: string) =>
  call<Availability>(`/api/availability?evento=${encodeURIComponent(event)}`, { cache: "no-store" });

/**
 * Crea un pedido con llave de idempotencia (Idempotency-Key). Si la red se corta o el servidor
 * falla, reintenta UNA vez con la MISMA llave: si el primer intento sí llegó, el servidor
 * devuelve ese pedido en vez de crear otro y reservar dos veces (migración 0013).
 */
export async function postOnce<T>(path: string, body: unknown): Promise<T> {
  const init: RequestInit = { method: "POST", body: JSON.stringify(body), headers: { "idempotency-key": crypto.randomUUID() } };
  try {
    return await call<T>(path, init);
  } catch (e) {
    const retry = e instanceof ApiError && (e.code === "network" || e.status === 500 || e.status === 502 || e.status === 504);
    if (!retry) throw e;
    await new Promise((r) => setTimeout(r, 1200));
    return call<T>(path, init);
  }
}

export const createOrder = (body: OrderRequest) => postOnce<ServerOrder>("/api/orders", body);

/** Estado de la orden. Con `tx`, el Worker verifica esa transacción con Wompi antes de responder. */
export const fetchOrder = (id: string, tx?: string | null) =>
  call<ServerOrder>(`/api/orders/${id}${tx ? `?tx=${encodeURIComponent(tx)}` : ""}`, { cache: "no-store" });

/** utm_* de la URL actual (para saber de dónde viene la venta) */
export function readUtm(params: URLSearchParams): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  params.forEach((v, k) => { if (k.startsWith("utm_") || k === "ref") out[k] = v.slice(0, 120); });
  return Object.keys(out).length ? out : undefined;
}
