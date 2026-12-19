/**
 * Worker del sitio completo (rama develop).
 *  GET  /api/availability?evento=slug   cupos por zona, precio vigente y sillas/palcos ocupados
 *  POST /api/orders                     crea la orden en el servidor (precio + reserva). El navegador
 *                                       solo dice QUÉ quiere; el precio y el cupo los decide Postgres.
 *  GET  /api/shop/catalog               tienda: precio y disponibles por talla, preventa y métodos de envío
 *  POST /api/shop/orders                tienda: crea el pedido (precio + envío + reserva de stock)
 *  GET  /api/orders/:id[?tx=]           estado de la orden o pedido (sin datos personales). Con ?tx= el
 *                                       Worker consulta esa transacción en la API de Wompi y la aplica
 *                                       (nunca se cree lo que diga el navegador).
 *  POST /api/orders/:id/pay             nueva referencia de pago + firma de integridad para el Widget
 *  cron (wrangler.jsonc)                vence órdenes y libera reservas
 *  Todo lo demás lo sirven los archivos estáticos (Next.js export en ./out).
 *
 * SQL: supabase/migrations/0002 (boletería), 0003 (tienda), 0004 (pagos). Solo service_role.
 * Plan completo: docs/plan-pagos-wompi.md.
 *
 * Config (vars en wrangler.jsonc):
 *  SUPABASE_URL         proyecto de Supabase (nube o el del VPS)
 *  WOMPI_API_URL        https://sandbox.wompi.co/v1 o https://production.wompi.co/v1
 *  WOMPI_PUBLIC_KEY     pub_test_… / pub_prod_… (es pública: va al navegador). Vacía = pagos apagados.
 * Secretos (npx wrangler secret put NOMBRE; en local, archivo .dev.vars):
 *  SUPABASE_SECRET_KEY  llave secreta del proyecto (sb_secret_...). Sin ella la API responde 503.
 *  WOMPI_INTEGRITY_SECRET  test_integrity_… / prod_integrity_… para firmar el monto. Obligatorio para cobrar.
 *  WOMPI_EVENTS_SECRET  test_events_… / prod_events_… para validar el webhook. Obligatorio para el webhook.
 *  WOMPI_PRIVATE_KEY    prv_test_… / prv_prod_… solo para la conciliación (buscar transacciones por referencia).
 *  IP_SALT              sal para el hash de IP (opcional)
 *  TURNSTILE_SECRET_KEY Turnstile (anti-bots) al crear pedidos. Vacío = apagado. La llave del sitio va en
 *                       NEXT_PUBLIC_TURNSTILE_SITE_KEY al compilar el front.
 * Bindings opcionales (wrangler.jsonc): ORDER_LIMITER (límite por IP al crear pedidos y pagos),
 *  OUTBOX (D1, cola de webhooks de Wompi: worker/outbox.ts).
 * Protección de ventas (docs/plan-contingencia.md §4.4): caché de 5–10 s en el borde para catálogo y
 *  disponibilidad, Idempotency-Key en la creación de pedidos (migración 0013), límite por IP y Turnstile.
 * Alertas al equipo (Telegram, ops_events): ver worker/ops.ts y docs/monitoreo.md.
 *
 *  POST /api/resend/webhook             eventos de Resend (entregado, rebotado, spam…), firmados con Svix (worker/resend.ts)
 *  POST /api/wompi/webhook              avisos de Wompi (transaction.updated), firmados con el secreto de eventos
 *  GET  /api/health                     200 si la base responde, 503 si no (lo vigila Uptime Kuma)
 *  /api/admin/*                         panel: inicio de sesión con TOTP, sesiones y personal (worker/admin.ts)
 */
import { adminRoute } from "./admin";
import { clean, json, rpc, sha256 } from "./lib";
import { afterPayment, retryMails } from "./mail";
import { resendWebhook } from "./resend";
import { dbAlertCode, notify, notifyPaymentAlerts, supabaseHeaders } from "./ops";
import { paypalCapture, paypalReady, paypalStart, paypalWebhook, reconcilePayPal } from "./paypal";
import { confirmFromOutbox, markApplied, replayPending, save as saveEvent, stuckCount, type WompiTx } from "./outbox";

declare global {
  interface Env {
    SUPABASE_URL: string;
    SUPABASE_SECRET_KEY?: string;
    IP_SALT?: string;
    WOMPI_API_URL?: string;
    WOMPI_PUBLIC_KEY?: string;
    WOMPI_INTEGRITY_SECRET?: string;
    WOMPI_EVENTS_SECRET?: string;
    WOMPI_PRIVATE_KEY?: string;
    TURNSTILE_SECRET_KEY?: string;
    ORDER_LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9-]{1,60}$/;
const UNIT_RE = /^[A-Z]{1,2}[0-9]{1,3}$/;

/** Errores que lanza Postgres (raise exception '...') → código HTTP */
const DB_ERRORS: Record<string, number> = {
  event_closed: 410, zone: 422, no_phase: 410, units: 422, qty: 422, max: 422, buyer: 422, consent: 422,
  addon: 422, unit_taken: 409, sold_out: 409, addon_sold_out: 409, rate: 429,
  items: 422, sku: 422, shipping: 422, address: 422, out_of_stock: 409, preorder_full: 409,
  already_paid: 409, expired: 410, amount: 422, attempts: 429, reference: 404, tx: 422, idempotency: 422,
  usd_unavailable: 409,
};
const TX_RE = /^[0-9A-Za-z-]{5,64}$/;
const SKU_RE = /^[A-Z0-9-]{2,40}$/;


export default {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    // Sin proyecto de Supabase configurado, la API no hace nada (y no alerta: es configuración, no una falla)
    if (!env.SUPABASE_URL) return json({ error: "config" }, 503);
    try {
      return await route(req, url, env, ctx);
    } catch (e) {
      // Cualquier error no controlado: respuesta genérica al cliente y alerta al equipo
      const path = url.pathname.replace(/\/[0-9a-f-]{36}(?=\/|$)/gi, "/:id");
      console.error("unhandled", path, String(e));
      ctx.waitUntil(notify(env, { code: "api.exception", key: `${req.method} ${path}`, message: `${req.method} ${path}: ${String(e).slice(0, 300)}` }));
      return json({ error: "server" }, 500);
    }
  },

  async scheduled(_event, env, ctx) {
    if (!env.SUPABASE_URL) return;
    ctx.waitUntil(cron(env));
  },
} satisfies ExportedHandler<Env>;

async function route(req: Request, url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
    const path = url.pathname.replace(/\/+$/, "");

    if (path === "/api/health") return health(env);
    const admin = await adminRoute(req, url, env);
    if (admin) return admin;
    if (path === "/api/resend/webhook") {
      if (req.method !== "POST") return json({ error: "method" }, 405);
      return resendWebhook(req, env);
    }
    if (path === "/api/wompi/webhook") {
      if (req.method !== "POST") return json({ error: "method" }, 405);
      return wompiWebhook(req, env);
    }
    if (path === "/api/paypal/webhook") {
      if (req.method !== "POST") return json({ error: "method" }, 405);
      return paypalWebhook(req, env);
    }
    if (path === "/api/availability") {
      if (req.method !== "GET") return json({ error: "method" }, 405);
      return cached(url, ctx, () => availability(url, env));
    }
    if (path === "/api/orders") {
      if (req.method !== "POST") return json({ error: "method" }, 405);
      return createOrder(req, env);
    }
    if (path === "/api/shop/catalog") {
      if (req.method !== "GET") return json({ error: "method" }, 405);
      return cached(url, ctx, () => shopCatalog(env));
    }
    if (path === "/api/shop/orders") {
      if (req.method !== "POST") return json({ error: "method" }, 405);
      return createShopOrder(req, env);
    }
    const ppPay = path.match(/^\/api\/orders\/([^/]+)\/paypal(\/capture)?$/);
    if (ppPay) {
      if (req.method !== "POST") return json({ error: "method" }, 405);
      const onDb = (r: Response, fn: string) => dbError(env, r, fn);
      return ppPay[2] ? paypalCapture(req, ppPay[1], env, onDb) : paypalStart(req, ppPay[1], env, onDb);
    }
    const pay = path.match(/^\/api\/orders\/([^/]+)\/pay$/);
    if (pay) {
      if (req.method !== "POST") return json({ error: "method" }, 405);
      const limited = await rateLimit(req, env);
      if (limited) return limited;
      return startPayment(req, pay[1], env);
    }
    const m = path.match(/^\/api\/orders\/([^/]+)$/);
    if (m) {
      if (req.method !== "GET") return json({ error: "method" }, 405);
      return getOrder(m[1], url.searchParams.get("tx"), env);
    }
    return json({ error: "not_found" }, 404);
}

/**
 * Caché en el borde (Cache API del PoP de Cloudflare) para lecturas públicas. Respeta el
 * cache-control de la respuesta (5–10 s): con miles de visitantes, cada PoP hace ~1 consulta
 * cada pocos segundos en vez de una por visitante. Solo guarda respuestas 200. En *.workers.dev
 * la Cache API no guarda nada (funciona igual, sin caché).
 */
async function cached(url: URL, ctx: ExecutionContext, load: () => Promise<Response>): Promise<Response> {
  const key = new Request(url.toString(), { method: "GET" });
  const cache = (caches as unknown as { default: Cache }).default;
  const hit = await cache.match(key).catch(() => undefined);
  if (hit) return hit;
  const res = await load();
  if (res.status === 200 && /max-age=\d+/.test(res.headers.get("cache-control") ?? "")) {
    ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  }
  return res;
}

/**
 * Límite por IP (binding ORDER_LIMITER, contador por PoP). Generoso a propósito: en Colombia muchos
 * celulares comparten IP (CGNAT). Frena ráfagas de bots; la base tiene su propio límite de
 * pedidos pendientes por IP y Turnstile filtra el resto.
 */
async function rateLimit(req: Request, env: Env): Promise<Response | null> {
  if (!env.ORDER_LIMITER) return null;
  const ip = req.headers.get("cf-connecting-ip") || "0.0.0.0";
  const { success } = await env.ORDER_LIMITER.limit({ key: ip }).catch(() => ({ success: true }));
  return success ? null : json({ error: "rate" }, 429);
}

/**
 * Turnstile: verifica el token del navegador con Cloudflare. Se pasa la llave de idempotencia
 * como idempotency_key para que el reintento de la misma compra (mismo token) siga siendo válido.
 */
async function turnstileOk(env: Env, token: string, ip: string | null, idem: string | null): Promise<boolean> {
  if (!env.TURNSTILE_SECRET_KEY) return true;
  if (!token || token.length > 2048) { console.warn("turnstile: el navegador no envió token"); return false; }
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET_KEY);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  if (idem) form.append("idempotency_key", idem);
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form, signal: AbortSignal.timeout(5000) });
    const d = (await r.json()) as { success?: boolean; "error-codes"?: string[]; hostname?: string; action?: string };
    // Sin token ni secreto en el log: solo por qué falló (llave, dominio, token vencido o repetido)
    if (d.success !== true) console.warn(`turnstile rechazado: ${(d["error-codes"] ?? []).join(",") || "sin código"} host=${d.hostname ?? "?"} action=${d.action ?? "?"}`);
    return d.success === true;
  } catch (e) {
    // Turnstile caído: no se bloquean las ventas por eso (los otros límites siguen activos)
    await notify(env, { code: "api.exception", key: "turnstile", message: `Turnstile no respondió: ${String(e).slice(0, 150)}` });
    return true;
  }
}

/* ---------- Tareas programadas (cada 5 min) ---------- */

/**
 * Conciliación con Wompi (etapa 4): consulta por referencia los intentos de pago sin resultado
 * conocido y los aplica con confirm_payment. Así un webhook perdido no deja un pago sin registrar.
 * Usa la llave privada (GET /transactions?reference=…). Sin llave privada no hace nada.
 */
async function reconcile(env: Env): Promise<void> {
  if (!env.WOMPI_PRIVATE_KEY) return;
  const api = env.WOMPI_API_URL || "https://sandbox.wompi.co/v1";
  const c = await rpc(env, "ops_reconcile_candidates", { p_limit: 20 });
  if (!c.ok) { await notify(env, { code: dbAlertCode(c.status), key: "reconcile", message: `ops_reconcile_candidates → ${c.status}` }); return; }
  const refs = (await c.json()) as { reference: string; order_id: string; number: string; status: string }[];

  for (const ref of refs) {
    let txs: Record<string, unknown>[] = [];
    try {
      const w = await fetch(`${api}/transactions?reference=${encodeURIComponent(ref.reference)}`, {
        headers: { accept: "application/json", authorization: `Bearer ${env.WOMPI_PRIVATE_KEY}` },
        signal: AbortSignal.timeout(8000),
      });
      if (w.status === 401 || w.status === 403) {
        await notify(env, { code: "api.wompi_down", key: "reconcile-auth", message: `Conciliación: Wompi rechazó la llave privada (${w.status}). Revisar WOMPI_PRIVATE_KEY.` });
        return;
      }
      if (!w.ok) {
        if (w.status >= 500 || w.status === 429) await notify(env, { code: "api.wompi_down", key: "reconcile", message: `GET /transactions?reference → ${w.status}` });
        return; // se reintenta en el próximo cron
      }
      txs = ((await w.json()) as { data?: Record<string, unknown>[] }).data ?? [];
    } catch (e) {
      await notify(env, { code: "api.wompi_down", key: "reconcile", message: `Conciliación: ${String(e).slice(0, 200)}` });
      return;
    }

    for (const tx of txs.filter((t) => t && t.reference === ref.reference && t.id)) {
      const r = await rpc(env, "confirm_payment", { p_tx: tx, p_source: "reconcile", p_order: null });
      if (!r.ok) {
        const err = (await r.json().catch(() => ({}))) as { message?: string };
        await notify(env, { code: dbAlertCode(r.status), key: "confirm_payment", message: `conciliación → confirm_payment ${r.status} ${err.message ?? ""}` });
        continue;
      }
      const res = (await r.json()) as { id?: string; number?: string; status?: string; changed?: boolean; alerts?: string[] };
      await notifyPaymentAlerts(env, res, "conciliación");
      await afterPayment(env, res);
      // El pago quedó registrado por la conciliación: el webhook no llegó (o llegó tarde)
      if (res.changed && res.status === "paid" && ref.status !== "paid") {
        await notify(env, { code: "payment.reconciled", order: { id: res.id, number: res.number }, data: { referencia: ref.reference } });
      }
    }
  }
}

async function cron(env: Env): Promise<void> {
  if (!env.SUPABASE_SECRET_KEY) return;
  try {
    const r = await rpc(env, "checkout_expire_orders", {});
    if (!r.ok) throw new Error(`checkout_expire_orders ${r.status} ${(await r.text()).slice(0, 200)}`);

    // Pagos que el banco no ha resuelto en más de una hora (un aviso por pedido)
    const p = await rpc(env, "ops_pending_payments", { p_minutes: 60 });
    if (p.ok) {
      for (const x of (await p.json()) as { order_id: string; number: string; reference: string; method: string | null; since: string }[]) {
        await notify(env, { code: "payment.pending_long", order: { id: x.order_id, number: x.number }, data: { referencia: x.reference, medio: x.method, desde: x.since } });
      }
    }

    // Panel: sesiones e intentos de inicio viejos
    await rpc(env, "admin_cleanup", {});

    // Cola de webhooks (D1): eventos de Wompi que llegaron con la base caída
    const replay = await replayPending(env, (tx) => applyWompiTx(env, tx, "cola de webhooks"));
    if (replay.failed) await notify(env, { code: "cron.failed", key: "outbox", message: `Cola de webhooks: la base sigue rechazando confirm_payment (${replay.applied} aplicados en esta pasada)` });
    const stuck = await stuckCount(env);
    if (stuck) await notify(env, { code: "cron.failed", key: "outbox-stuck", message: `${stuck} avisos de Wompi llevan más de 30 min sin aplicarse (cola D1). Revisar la base.` });

    // Conciliación: pedidos con intento de pago cuyo resultado no llegó por webhook
    await reconcile(env);
    await reconcilePayPal(env);

    // Correos que fallaron o quedaron colgados
    await retryMails(env);

    // Latido para Uptime Kuma: si deja de llegar, Kuma avisa que el cron murió
    if (env.ALERT_HEARTBEAT_URL) await fetch(env.ALERT_HEARTBEAT_URL, { signal: AbortSignal.timeout(5000) }).catch(() => {});
  } catch (e) {
    console.error("cron", String(e));
    await notify(env, { code: "cron.failed", key: "cron", message: String(e).slice(0, 300) });
  }
}

/* ---------- Salud (Uptime Kuma) ---------- */

async function health(env: Env): Promise<Response> {
  const started = Date.now();
  let db = false;
  try {
    if (env.SUPABASE_SECRET_KEY) {
      const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/ops_ping`, { method: "POST", headers: supabaseHeaders(env), body: "{}", signal: AbortSignal.timeout(4000) });
      db = r.ok;
    }
  } catch { db = false; }
  return json({ ok: db, db, payments: !!(env.WOMPI_PUBLIC_KEY && env.WOMPI_INTEGRITY_SECRET), webhook: !!env.WOMPI_EVENTS_SECRET, paypal: paypalReady(env), ms: Date.now() - started }, db ? 200 : 503);
}

/* ---------- Webhook de Wompi ---------- */

/**
 * Wompi firma cada evento: SHA256(valores de signature.properties en orden + timestamp + secreto de eventos).
 * Firma mala → 401 y alerta. Referencia que no es nuestra → 200 sin hacer nada (Wompi deja de insistir).
 * Error de base → 500 para que Wompi reintente.
 */
async function wompiWebhook(req: Request, env: Env): Promise<Response> {
  if (!env.WOMPI_EVENTS_SECRET || !env.SUPABASE_SECRET_KEY) return json({ error: "config" }, 503);
  if (Number(req.headers.get("content-length") || 0) > 64_000) return json({ error: "too_large" }, 413);

  type WompiEvent = {
    event?: string; environment?: string; timestamp?: number | string;
    data?: { transaction?: Record<string, unknown> };
    signature?: { properties?: string[]; checksum?: string };
  };
  let ev: WompiEvent;
  const raw = await req.text();
  try { ev = JSON.parse(raw); } catch { return json({ error: "json" }, 400); }

  const props = ev?.signature?.properties;
  const given = String(ev?.signature?.checksum ?? req.headers.get("x-event-checksum") ?? "").toLowerCase();
  let valid = false;
  if (Array.isArray(props) && props.length && props.length <= 10 && ev.timestamp != null && /^[0-9a-f]{64}$/.test(given)) {
    const values = props.map((p) => String(p).split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), ev.data));
    if (values.every((v) => v !== undefined && v !== null)) {
      const expected = await sha256(values.map(String).join("") + String(ev.timestamp) + env.WOMPI_EVENTS_SECRET);
      valid = safeEqual(expected, given);
    }
  }
  if (!valid) {
    const ip = req.headers.get("cf-connecting-ip") || "?";
    await notify(env, { code: "webhook.bad_signature", key: ip, data: { ip, evento: ev?.event ?? "?", referencia: String(ev?.data?.transaction?.reference ?? "?") } });
    return json({ error: "signature" }, 401);
  }

  if (ev.event !== "transaction.updated") return json({ ok: true, ignored: "event" });
  // Un evento de producción no se aplica en develop ni al revés
  const expectedEnv = (env.WOMPI_PUBLIC_KEY ?? "").startsWith("pub_prod_") ? "prod" : "test";
  if (ev.environment && ev.environment !== expectedEnv) return json({ ok: true, ignored: "environment" });

  // Primero a la cola fuera del VPS: si la base no responde, el cron lo aplica después
  const tx = ev.data?.transaction ?? {};
  const saved = await saveEvent(env, tx, raw);
  let result: "applied" | "ignored" | "retry";
  try { result = await applyWompiTx(env, tx, "webhook"); }
  catch { result = "retry"; } // sin conexión con la base (rpc ya alertó)
  if (result === "retry") {
    // Guardado en la cola: se responde 200 y Wompi deja de insistir; sin cola, 500 para que reintente
    return saved ? json({ ok: true, queued: true }) : json({ error: "retry" }, 500);
  }
  await markApplied(env, saved, result === "ignored" ? "ignored" : undefined);
  return json({ ok: true });
}

/** Aplica una transacción de Wompi (webhook o cola) con confirm_payment, alertas y correos. */
async function applyWompiTx(env: Env, tx: WompiTx, source: string): Promise<"applied" | "ignored" | "retry"> {
  const r = await confirmFromOutbox(env, tx);
  if (!r.ok) {
    const err = (await r.json().catch(() => ({}))) as { message?: string };
    if (err.message === "reference" || err.message === "tx") return "ignored";
    await notify(env, { code: dbAlertCode(r.status), key: "confirm_payment", message: `${source} → confirm_payment ${r.status} ${err.message ?? ""}`, data: { referencia: String(tx.reference ?? "?") } });
    return "retry";
  }
  const applied = (await r.json()) as { alerts?: string[]; id?: string; number?: string; kind?: string; status?: string; changed?: boolean };
  await notifyPaymentAlerts(env, applied, source);
  await afterPayment(env, applied);
  return "applied";
}

/** Comparación en tiempo constante (no revela cuántos caracteres coinciden) */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* ---------------------------------------------------------------------- */

async function availability(url: URL, env: Env): Promise<Response> {
  const slug = url.searchParams.get("evento") ?? "";
  if (!SLUG_RE.test(slug)) return json({ error: "event" }, 400);
  if (!env.SUPABASE_SECRET_KEY) return json({ error: "config" }, 503);
  const r = await rpc(env, "checkout_availability", { p_event: slug });
  if (!r.ok) return dbError(env, r, "checkout_availability");
  const data = await r.json();
  if (data === null) return json({ error: "not_found" }, 404);
  // Caché corta en el borde: el mapa no necesita precisión al segundo (la reserva sí la valida Postgres)
  return json(data, 200, "public, max-age=5");
}

type BuyerInput = { name?: string; email?: string; phone?: string; docType?: string; doc?: string; consent?: boolean; terms?: boolean; news?: boolean };

interface CommonBody {
  buyer?: BuyerInput;
  replace?: string; // orden anterior del mismo navegador (volvió atrás y cambió algo)
  utm?: Record<string, string>;
  website?: string; // honeypot: los humanos no lo ven
  turnstile?: string; // token de Turnstile (si está activo)
}

interface OrderBody extends CommonBody {
  event?: string;
  zone?: string;
  units?: string[];
  qty?: number;
  addons?: Record<string, number>;
}

interface ShopOrderBody extends CommonBody {
  items?: { sku?: string; qty?: number }[];
  shipping?: { method?: string; address?: string; details?: string; city?: string; department?: string };
}

/**
 * Lo común a crear órdenes de tienda y boletería: solo desde nuestro sitio, JSON pequeño,
 * honeypot, comprador normalizado, utm y hash de IP. Devuelve una Response si hay que cortar.
 */
async function readOrderRequest<T extends CommonBody>(req: Request, env: Env) {
  // Otro origen no puede abrir reservas a nombre del navegador
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin) return json({ error: "origin" }, 403);
  if (!(req.headers.get("content-type") || "").includes("application/json")) return json({ error: "content_type" }, 415);
  if (Number(req.headers.get("content-length") || 0) > 8_000) return json({ error: "too_large" }, 413);

  const limited = await rateLimit(req, env);
  if (limited) return limited;

  // Llave de idempotencia (UUID del navegador): el reintento de la misma compra devuelve el mismo pedido
  const idemRaw = req.headers.get("idempotency-key");
  if (idemRaw !== null && !UUID_RE.test(idemRaw)) return json({ error: "idempotency" }, 422);
  const idem = idemRaw ? idemRaw.toLowerCase() : null;

  let body: T;
  try { body = await req.json(); } catch { return json({ error: "json" }, 400); }
  if (!body || typeof body !== "object" || body.website) return json({ error: "server" }, 400);

  const ip = req.headers.get("cf-connecting-ip");
  if (!(await turnstileOk(env, String(body.turnstile ?? ""), ip, idem))) return json({ error: "turnstile" }, 403);

  const b = body.buyer ?? {};
  const phone = normalizePhone(b.phone);
  if (!phone) return json({ error: "buyer", field: "phone" }, 422);
  const buyer = {
    name: clean(b.name, 80),
    email: (b.email ?? "").trim().toLowerCase().slice(0, 254),
    phone,
    doc_type: b.docType === "PP" ? "PA" : clean(b.docType, 3), // el front llama "PP" al pasaporte
    doc: (b.doc ?? "").replace(/[^0-9A-Za-z]/g, "").slice(0, 12),
    consent: b.consent === true,
    terms: b.terms === true,
    news: b.news === true,
  };
  const replace = body.replace && UUID_RE.test(body.replace) ? body.replace : null;
  const utm = body.utm && typeof body.utm === "object"
    ? Object.fromEntries(Object.entries(body.utm).slice(0, 8).map(([k, v]) => [clean(k, 30), clean(String(v), 120)]))
    : null;

  if (!env.SUPABASE_SECRET_KEY) return json({ error: "config" }, 503);
  const ipHash = await sha256((req.headers.get("cf-connecting-ip") || "0.0.0.0") + (env.IP_SALT || "onetrue-checkout"));
  return { body, buyer, replace, utm, ipHash, idem };
}

async function createOrder(req: Request, env: Env): Promise<Response> {
  const read = await readOrderRequest<OrderBody>(req, env);
  if (read instanceof Response) return read;
  const { body, buyer, replace, utm, ipHash, idem } = read;

  const event = String(body.event ?? "");
  const zone = String(body.zone ?? "");
  if (!SLUG_RE.test(event) || !SLUG_RE.test(zone)) return json({ error: "zone" }, 422);

  const units = Array.isArray(body.units) ? body.units.slice(0, 20).map((u) => String(u).toUpperCase()).filter((u) => UNIT_RE.test(u)) : [];
  const qty = Number.isInteger(body.qty) ? Math.max(0, Math.min(Number(body.qty), 50)) : null;

  const addons: Record<string, number> = {};
  for (const [k, v] of Object.entries(body.addons ?? {}).slice(0, 10)) {
    if (SLUG_RE.test(k) && Number.isInteger(v) && v > 0 && v <= 20) addons[k] = v;
  }

  const r = await rpc(env, idem ? "checkout_create_order_once" : "checkout_create_order", {
    ...(idem ? { p_key: idem } : {}),
    p_event: event,
    p_zone: zone,
    p_units: units.length ? units : null,
    p_qty: qty,
    p_addons: addons,
    p_buyer: buyer,
    p_replace: replace,
    p_utm: utm,
    p_ip_hash: ipHash,
  });
  if (!r.ok) return dbError(env, r, "checkout_create_order");
  const order = (await r.json()) as { replayed?: boolean };
  return json(order, order.replayed ? 200 : 201);
}

/* ---------- Tienda ---------- */

async function shopCatalog(env: Env): Promise<Response> {
  if (!env.SUPABASE_SECRET_KEY) return json({ error: "config" }, 503);
  const r = await rpc(env, "shop_catalog", {});
  if (!r.ok) return dbError(env, r, "shop_catalog");
  // Caché corta: tallas agotadas al segundo no hacen falta (el pedido lo valida Postgres).
  // paypal: client id para el botón del navegador (es público); null = PayPal apagado
  const catalog = (await r.json()) as Record<string, unknown>;
  return json({ ...catalog, paypal: paypalReady(env) ? { clientId: env.PAYPAL_CLIENT_ID } : null }, 200, "public, max-age=10");
}

async function createShopOrder(req: Request, env: Env): Promise<Response> {
  const read = await readOrderRequest<ShopOrderBody>(req, env);
  if (read instanceof Response) return read;
  const { body, buyer, replace, utm, ipHash, idem } = read;

  const items = (Array.isArray(body.items) ? body.items.slice(0, 10) : [])
    .map((i) => ({ sku: String(i?.sku ?? "").toUpperCase(), qty: Number(i?.qty) }))
    .filter((i) => SKU_RE.test(i.sku) && Number.isInteger(i.qty) && i.qty > 0 && i.qty <= 20);
  if (!items.length) return json({ error: "items" }, 422);

  const sh = body.shipping ?? {};
  const shipping = {
    method: clean(sh.method, 30),
    address: clean(sh.address, 120),
    details: clean(sh.details, 120),
    city: clean(sh.city, 60),
    department: clean(sh.department, 60),
  };

  const r = await rpc(env, idem ? "shop_create_order_once" : "shop_create_order", {
    ...(idem ? { p_key: idem } : {}),
    p_items: items,
    p_buyer: buyer,
    p_shipping: shipping,
    p_replace: replace,
    p_utm: utm,
    p_ip_hash: ipHash,
  });
  if (!r.ok) return dbError(env, r, "shop_create_order");
  const order = (await r.json()) as { replayed?: boolean };
  return json(order, order.replayed ? 200 : 201);
}

async function getOrder(id: string, tx: string | null, env: Env): Promise<Response> {
  if (!UUID_RE.test(id)) return json({ error: "not_found" }, 404);
  if (!env.SUPABASE_SECRET_KEY) return json({ error: "config" }, 503);
  const r = await rpc(env, "checkout_get_order", { p_id: id });
  if (!r.ok) return dbError(env, r, "checkout_get_order");
  const order = (await r.json()) as { status?: string } | null;
  if (order === null) return json({ error: "not_found" }, 404);

  // La pantalla de resultado trae el id de la transacción que le dio Wompi. No se le cree:
  // se consulta a Wompi y Postgres verifica que la referencia sea de ESTA orden y que el monto cuadre.
  if (tx && TX_RE.test(tx) && order.status !== "paid") {
    const verified = await verifyTransaction(env, tx, id);
    if (verified) return json(verified);
  }
  return json(order);
}

/** Consulta una transacción en Wompi y la aplica con confirm_payment. null si no se pudo. */
async function verifyTransaction(env: Env, tx: string, orderId: string | null): Promise<unknown | null> {
  const api = env.WOMPI_API_URL || "https://sandbox.wompi.co/v1";
  let data: Record<string, unknown> | undefined;
  try {
    const w = await fetch(`${api}/transactions/${encodeURIComponent(tx)}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!w.ok) {
      if (w.status >= 500 || w.status === 429) await notify(env, { code: "api.wompi_down", key: "transactions", message: `GET /transactions → ${w.status}` });
      return null;
    }
    data = ((await w.json()) as { data?: Record<string, unknown> }).data;
  } catch (e) {
    await notify(env, { code: "api.wompi_down", key: "transactions", message: `GET /transactions → ${String(e).slice(0, 200)}` });
    return null;
  }
  if (!data || String(data.id) !== tx) return null;

  const r = await rpc(env, "confirm_payment", { p_tx: data, p_source: orderId ? "verify" : "reconcile", p_order: orderId });
  if (!r.ok) {
    const err = (await r.json().catch(() => ({}))) as { message?: string };
    if (err.message !== "reference") {
      await notify(env, { code: dbAlertCode(r.status), key: "confirm_payment", message: `verificación → confirm_payment ${r.status} ${err.message ?? ""}` });
    }
    return null;
  }
  const res = (await r.json()) as { alerts?: string[]; id?: string; number?: string; kind?: string; status?: string; changed?: boolean };
  await notifyPaymentAlerts(env, res, "verificación");
  await afterPayment(env, res);
  return res;
}

/** Nuevo intento de pago: referencia única + firma de integridad para el Widget de Wompi. */
async function startPayment(req: Request, id: string, env: Env): Promise<Response> {
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin) return json({ error: "origin" }, 403);
  if (!UUID_RE.test(id)) return json({ error: "not_found" }, 404);
  if (!env.SUPABASE_SECRET_KEY) return json({ error: "config" }, 503);
  if (!env.WOMPI_PUBLIC_KEY || !env.WOMPI_INTEGRITY_SECRET) return json({ error: "payments_off" }, 503);

  const r = await rpc(env, "checkout_start_payment", { p_id: id });
  if (!r.ok) return dbError(env, r, "checkout_start_payment");
  const p = (await r.json()) as {
    reference: string; amount_in_cents: number; fee_in_cents?: number; currency: string; expires_at: string; kind: string; number: string;
    customer: Record<string, string | null>; ship_to: Record<string, string | null> | null;
  } | null;
  if (!p) return json({ error: "not_found" }, 404);

  // Wompi pide la fecha en ISO 8601 UTC. Firma: referencia + monto + moneda + expiración + secreto
  const expirationTime = new Date(p.expires_at).toISOString();
  const integrity = await sha256(`${p.reference}${p.amount_in_cents}${p.currency}${expirationTime}${env.WOMPI_INTEGRITY_SECRET}`);

  return json({
    publicKey: env.WOMPI_PUBLIC_KEY,
    reference: p.reference,
    amountInCents: p.amount_in_cents,
    feeInCents: p.fee_in_cents ?? 0,
    currency: p.currency,
    expirationTime,
    signature: { integrity },
    number: p.number,
    kind: p.kind,
    customer: p.customer,
    shipTo: p.ship_to,
  });
}

/** Traduce el error de Postgres a una respuesta que el front entiende. */
async function dbError(env: Env, r: Response, fn: string): Promise<Response> {
  const err = (await r.json().catch(() => ({}))) as { message?: string; details?: string };
  const code = err.message ?? "";
  if (code in DB_ERRORS) return json(err.details ? { error: code, detail: err.details } : { error: code }, DB_ERRORS[code]);
  console.error("supabase", fn, r.status, code);
  // Un error que no es una regla de negocio: la base falla o la función tiene un bug
  await notify(env, { code: dbAlertCode(r.status), key: fn, message: `${fn} → ${r.status} ${code.slice(0, 200)}` });
  return json({ error: "server" }, 502);
}


/* ---------------------------------------------------------------------- */


/** Celular colombiano en E.164 (+573XXXXXXXXX). */
function normalizePhone(v?: string): string | null {
  let d = (v ?? "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("57")) d = d.slice(2);
  return /^3\d{9}$/.test(d) ? `+57${d}` : null;
}

