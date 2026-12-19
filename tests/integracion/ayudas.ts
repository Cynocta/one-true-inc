/** Utilidades para las pruebas de integración: llamar al Worker, a la base y a los simuladores. */
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { DB_URL, MOCK, SECRETS, WORKER } from "./entorno";

export const pool = new pg.Pool({ connectionString: DB_URL, max: 4 });

export async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const r = await pool.query(text, params);
  return r.rows as T[];
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** IP inventada por prueba: así el límite por IP del Worker y de la base no cruza pruebas. */
export const ipNueva = () => `10.${rand(255)}.${rand(255)}.${rand(255)}`;
const rand = (n: number) => Math.floor(Math.random() * n);

export async function api(ruta: string, init: RequestInit & { ip?: string } = {}) {
  const headers = new Headers(init.headers);
  headers.set("cf-connecting-ip", init.ip ?? ipNueva());
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const r = await fetch(`${WORKER}${ruta}`, { ...init, headers });
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
}

export const comprador = (extra: Record<string, unknown> = {}) => ({
  name: "Laura Prueba Gómez",
  email: `ci+${randomUUID().slice(0, 8)}@example.com`,
  phone: "3001234567",
  docType: "CC",
  doc: "1020304050",
  consent: true,
  terms: true,
  ...extra,
});

export const envio = { method: "nacional", address: "Calle 10 # 20-30", details: "Apto 401", city: "Medellín", department: "Antioquia" };

export function crearPedido(items: { sku: string; qty: number }[], opciones: { ip?: string; idem?: string; extra?: Record<string, unknown> } = {}) {
  const headers: Record<string, string> = {};
  if (opciones.idem) headers["idempotency-key"] = opciones.idem;
  return api("/api/shop/orders", {
    method: "POST",
    ip: opciones.ip,
    headers,
    body: JSON.stringify({ items, buyer: comprador(), shipping: envio, ...opciones.extra }),
  });
}

/** Producto de prueba propio (no toca el catálogo real). Devuelve el sku. */
export async function productoDePrueba(opciones: { stock?: number | null; preventa?: number | null; precio?: number; usd?: number | null } = {}) {
  const code = `CI${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const preventa = opciones.preventa !== undefined && opciones.preventa !== null;
  const [p] = await sql<{ id: string }>(
    `insert into onetrue.products (code, name, kind, category, sale_mode, preorder_limit, active)
     values ($1, '{"es":"Producto CI","en":"CI product"}', 'merch', 'camiseta', $2, $3, true) returning id`,
    [code, preventa ? "preorder" : "stock", preventa ? opciones.preventa : null],
  );
  const sku = `${code}-NEG-M`;
  await sql(
    `insert into onetrue.product_variants (product_id, sku, color, size, price_cop, stock, price_usd_cents) values ($1, $2, 'negro', 'M', $3, $4, $5)`,
    [p.id, sku, opciones.precio ?? 100000, preventa ? null : (opciones.stock ?? 10), opciones.usd ?? null],
  );
  return sku;
}

export const stock = async (sku: string) =>
  (await sql<{ stock: number | null }>("select stock from onetrue.product_variants where sku = $1", [sku]))[0].stock;

export async function iniciarPago(orderId: string) {
  return api(`/api/orders/${orderId}/pay`, { method: "POST" });
}

/** Transacción de Wompi como la devuelve su API. */
export function transaccion(reference: string, amountInCents: number, status = "APPROVED", extra: Record<string, unknown> = {}) {
  return {
    id: `ci-${randomUUID().slice(0, 12)}`,
    reference,
    status,
    amount_in_cents: amountInCents,
    currency: "COP",
    payment_method_type: "CARD",
    ...extra,
  };
}

export async function wompiTiene(tx: Record<string, unknown>) {
  await fetch(`${MOCK}/__control/wompi`, { method: "POST", body: JSON.stringify(tx) });
}

/** Evento de Wompi firmado como lo firma Wompi: SHA256(propiedades + timestamp + secreto de eventos). */
export function eventoWompi(tx: Record<string, unknown>, opciones: { secreto?: string; environment?: string; event?: string } = {}) {
  const props = ["transaction.id", "transaction.status", "transaction.amount_in_cents"];
  const timestamp = Math.floor(Date.now() / 1000);
  const data = { transaction: tx };
  const valores = props.map((p) => p.split(".").reduce<any>((o, k) => o?.[k], data)).join("");
  return {
    event: opciones.event ?? "transaction.updated",
    environment: opciones.environment ?? "test",
    timestamp,
    data,
    signature: { properties: props, checksum: sha256(valores + timestamp + (opciones.secreto ?? SECRETS.WOMPI_EVENTS_SECRET)) },
    sent_at: new Date().toISOString(),
  };
}

export function enviarWebhook(evento: unknown) {
  return api("/api/wompi/webhook", { method: "POST", body: JSON.stringify(evento) });
}

/* ---------- PayPal simulado ---------- */

export const iniciarPayPal = (orderId: string) => api(`/api/orders/${orderId}/paypal`, { method: "POST", body: "{}" });
export const capturarPayPal = (orderId: string, paypalOrderId: string) =>
  api(`/api/orders/${orderId}/paypal/capture`, { method: "POST", body: JSON.stringify({ paypalOrderId }) });

/** El comprador aprueba en la ventana de PayPal; `resultado` es lo que pasará al capturar. */
export async function paypalAprueba(id: string, resultado = "COMPLETED", valor?: string) {
  await fetch(`${MOCK}/__control/paypal/aprobar`, { method: "POST", body: JSON.stringify({ id, resultado, valor }) });
}
export async function paypalCambiaCaptura(id: string, status: string) {
  await fetch(`${MOCK}/__control/paypal/captura`, { method: "POST", body: JSON.stringify({ id, status }) });
}
export async function paypalOrden(id: string): Promise<any> {
  return (await fetch(`${MOCK}/__control/paypal/orden/${id}`)).json();
}
/** Webhook de PayPal; la firma la "verifica" el simulador (transmission_sig = firma-valida). */
export function webhookPayPal(evento: unknown, firma = "firma-valida") {
  return api("/api/paypal/webhook", {
    method: "POST",
    body: JSON.stringify(evento),
    headers: {
      "paypal-auth-algo": "SHA256withRSA", "paypal-cert-url": "https://api.sandbox.paypal.com/cert.pem",
      "paypal-transmission-id": randomUUID(), "paypal-transmission-sig": firma, "paypal-transmission-time": new Date().toISOString(),
    },
  });
}

export async function registro(): Promise<{ correos: any[]; alertas: any[] }> {
  return (await fetch(`${MOCK}/__control/registro`)).json();
}

export async function limpiarSimuladores() {
  await fetch(`${MOCK}/__control/limpiar`, { method: "POST" });
}

/** Alertas registradas en la base (ops_events) desde un momento. */
export async function alertasDesde(desde: Date) {
  return sql<{ code: string }>("select code from onetrue.ops_events where last_at >= $1", [desde]);
}

/** Corre el cron del Worker (vencer reservas, conciliación, reintentos de correo) como lo haría Cloudflare. */
export async function dispararCron() {
  // wrangler dev --test-scheduled
  const r = await fetch(`${WORKER}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent("*/5 * * * *")}`);
  if (!r.ok) throw new Error(`dispararCron: ${r.status} ${await r.text()}`);
}

export async function esperar<T>(fn: () => Promise<T | undefined | null | false>, ms = 5000): Promise<T> {
  const hasta = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > hasta) throw new Error("esperar: se acabó el tiempo");
    await new Promise((r) => setTimeout(r, 150));
  }
}
