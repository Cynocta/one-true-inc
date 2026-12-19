/**
 * PayPal (Orders v2), docs/plan-paypal.md. Igual que con Wompi, el navegador nunca decide si un pedido
 * quedó pagado: el Worker captura en la API de PayPal y Postgres aplica el resultado
 * (paypal_confirm_capture → onetrue.payment_apply, la misma lógica de pedido que Wompi).
 *
 *  POST /api/orders/:id/paypal           intento en USD + orden de PayPal → { id } para el botón
 *  POST /api/orders/:id/paypal/capture   { paypalOrderId } → captura y aplica → estado del pedido
 *  POST /api/paypal/webhook              respaldo (firma verificada con la API de PayPal)
 *  cron: reconcilePayPal                 órdenes aprobadas o capturadas cuyo resultado no llegó
 *
 * Configuración del Worker:
 *  PAYPAL_API_URL        var: https://api-m.sandbox.paypal.com (pruebas) / https://api-m.paypal.com
 *  PAYPAL_CLIENT_ID      secreto (también va al botón del navegador; no es privado, pero vive con el secreto)
 *  PAYPAL_CLIENT_SECRET  secreto
 *  PAYPAL_WEBHOOK_ID     secreto: id del webhook registrado en PayPal Developer, para verificar firmas
 */
import { json, rpc } from "./lib";
import { afterPayment } from "./mail";
import { dbAlertCode, notify, notifyPaymentAlerts } from "./ops";

declare global {
  interface Env {
    PAYPAL_API_URL?: string;
    PAYPAL_CLIENT_ID?: string;
    PAYPAL_CLIENT_SECRET?: string;
    PAYPAL_WEBHOOK_ID?: string;
  }
}

type DbErrorFn = (r: Response, fn: string) => Promise<Response>;
type Applied = { alerts?: string[]; id?: string; number?: string; kind?: string; status?: string; changed?: boolean };
type PPCapture = { id?: string; status?: string; custom_id?: string; amount?: { value?: string; currency_code?: string };
  supplementary_data?: { related_ids?: { order_id?: string } }; links?: { rel?: string; href?: string }[] };
type PPOrder = { id?: string; status?: string; purchase_units?: { custom_id?: string; reference_id?: string; payments?: { captures?: PPCapture[] } }[] };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PP_ID_RE = /^[A-Z0-9]{10,30}$/;

export const paypalReady = (env: Env) => !!(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET);
const api = (env: Env) => env.PAYPAL_API_URL || "https://api-m.sandbox.paypal.com";

/* ---------- Autenticación (token de 8-9 h; se guarda en memoria del isolate) ---------- */

let cached: { key: string; token: string; until: number } | null = null;

async function token(env: Env): Promise<string> {
  const key = `${api(env)}|${env.PAYPAL_CLIENT_ID}`;
  if (cached && cached.key === key && cached.until > Date.now()) return cached.token;
  const r = await fetch(`${api(env)}/v1/oauth2/token`, {
    method: "POST",
    headers: { authorization: `Basic ${btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`)}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new PayPalError(r.status, r.status === 401 ? "auth" : "token");
  const t = (await r.json()) as { access_token: string; expires_in?: number };
  cached = { key, token: t.access_token, until: Date.now() + Math.max(60, (t.expires_in ?? 3600) - 300) * 1000 };
  return t.access_token;
}

class PayPalError extends Error {
  constructor(public status: number, public issue: string) { super(`paypal ${status} ${issue}`); }
}

async function pp<T>(env: Env, path: string, init: { method?: string; body?: unknown; requestId?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { authorization: `Bearer ${await token(env)}`, accept: "application/json", "content-type": "application/json" };
  if (init.requestId) headers["paypal-request-id"] = init.requestId;
  const r = await fetch(`${api(env)}${path}`, {
    method: init.method ?? "GET", headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(10_000),
  });
  if (r.status === 401) cached = null;
  if (!r.ok) {
    const e = (await r.json().catch(() => ({}))) as { name?: string; details?: { issue?: string }[] };
    throw new PayPalError(r.status, e.details?.[0]?.issue ?? e.name ?? "error");
  }
  return (await r.json()) as T;
}

/** Fallas de PayPal que el equipo debe saber (no las del comprador, como una tarjeta rechazada) */
async function alertPayPal(env: Env, where: string, e: unknown) {
  const s = e instanceof PayPalError ? e.status : 0;
  if (e instanceof PayPalError && s >= 400 && s < 500 && s !== 401 && s !== 403 && s !== 429) return;
  await notify(env, { code: "api.paypal_down", key: where, message: `${where}: ${String(e).slice(0, 200)}` });
}

/* ---------- Aplicar una captura ---------- */

/** Captura tal como la entiende paypal_confirm_capture. reference = custom_id (nuestra referencia). */
function normalize(c: PPCapture, reference: string | undefined, paypalOrder: string | undefined, status?: string) {
  return {
    id: c.id, status: status ?? c.status, value: c.amount?.value, currency: c.amount?.currency_code,
    reference: c.custom_id ?? reference, ...(paypalOrder ? { paypal_order: paypalOrder } : {}),
  };
}

async function apply(env: Env, capture: ReturnType<typeof normalize>, source: string, orderId: string | null): Promise<{ ok: true; res: Applied } | { ok: false; ignored: boolean; r?: Response }> {
  const r = await rpc(env, "paypal_confirm_capture", { p_capture: capture, p_source: source, p_order: orderId });
  if (!r.ok) {
    const err = (await r.clone().json().catch(() => ({}))) as { message?: string };
    if (err.message === "reference" || err.message === "tx") return { ok: false, ignored: true, r };
    await notify(env, { code: dbAlertCode(r.status), key: "paypal_confirm_capture", message: `${source} → paypal_confirm_capture ${r.status} ${err.message ?? ""}`, data: { referencia: String(capture.reference ?? "?") } });
    return { ok: false, ignored: false, r };
  }
  const res = (await r.json()) as Applied;
  await notifyPaymentAlerts(env, res, `PayPal · ${source}`);
  await afterPayment(env, res);
  return { ok: true, res };
}

const firstCapture = (o: PPOrder) => o.purchase_units?.[0]?.payments?.captures?.[0];
const orderRef = (o: PPOrder) => o.purchase_units?.[0]?.custom_id ?? o.purchase_units?.[0]?.reference_id;

/* ---------- POST /api/orders/:id/paypal ---------- */

export async function paypalStart(req: Request, id: string, env: Env, dbError: DbErrorFn): Promise<Response> {
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin) return json({ error: "origin" }, 403);
  if (!UUID_RE.test(id)) return json({ error: "not_found" }, 404);
  if (!env.SUPABASE_SECRET_KEY) return json({ error: "config" }, 503);
  if (!paypalReady(env)) return json({ error: "paypal_off" }, 503);

  const r = await rpc(env, "paypal_start_payment", { p_id: id });
  if (!r.ok) return dbError(r, "paypal_start_payment");
  const p = (await r.json()) as { reference: string; number: string; amount_minor: number; items_minor: number; shipping_minor: number; fee_minor?: number; currency: string } | null;
  if (!p) return json({ error: "not_found" }, 404);

  const usd = (cents: number) => (cents / 100).toFixed(2);
  let order: PPOrder;
  try {
    order = await pp<PPOrder>(env, "/v2/checkout/orders", {
      method: "POST",
      requestId: `create-${p.reference}`,
      body: {
        intent: "CAPTURE",
        purchase_units: [{
          reference_id: p.reference,
          custom_id: p.reference,
          description: `One True · pedido ${p.number}`,
          soft_descriptor: "ONETRUE",
          amount: {
            currency_code: "USD", value: usd(p.amount_minor),
            // La tarifa de pago va como "handling": el comprador la ve aparte también en PayPal
            breakdown: {
              item_total: { currency_code: "USD", value: usd(p.items_minor) },
              shipping: { currency_code: "USD", value: usd(p.shipping_minor) },
              ...(p.fee_minor ? { handling: { currency_code: "USD", value: usd(p.fee_minor) } } : {}),
            },
          },
        }],
        // La dirección ya la tenemos del formulario: PayPal no pide otra
        application_context: { brand_name: "One True", shipping_preference: "NO_SHIPPING", user_action: "PAY_NOW" },
      },
    });
  } catch (e) {
    await alertPayPal(env, "crear orden", e);
    return json({ error: "paypal" }, 502);
  }
  if (!order.id) return json({ error: "paypal" }, 502);

  const a = await rpc(env, "paypal_attach_order", { p_reference: p.reference, p_paypal_order: order.id });
  if (!a.ok) return dbError(a, "paypal_attach_order");
  return json({ id: order.id, reference: p.reference, amountMinor: p.amount_minor, feeMinor: p.fee_minor ?? 0, currency: "USD" });
}

/* ---------- POST /api/orders/:id/paypal/capture ---------- */

export async function paypalCapture(req: Request, id: string, env: Env, dbError: DbErrorFn): Promise<Response> {
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin) return json({ error: "origin" }, 403);
  if (!UUID_RE.test(id)) return json({ error: "not_found" }, 404);
  if (!env.SUPABASE_SECRET_KEY) return json({ error: "config" }, 503);
  if (!paypalReady(env)) return json({ error: "paypal_off" }, 503);
  let body: { paypalOrderId?: string };
  try { body = await req.json(); } catch { return json({ error: "json" }, 400); }
  const ppId = String(body?.paypalOrderId ?? "");
  if (!PP_ID_RE.test(ppId)) return json({ error: "paypal_order" }, 422);

  let order: PPOrder;
  try {
    order = await pp<PPOrder>(env, `/v2/checkout/orders/${ppId}/capture`, { method: "POST", requestId: `capture-${ppId}`, body: {} });
  } catch (e) {
    if (e instanceof PayPalError && e.issue === "ORDER_ALREADY_CAPTURED") {
      order = await pp<PPOrder>(env, `/v2/checkout/orders/${ppId}`).catch(() => ({}));
    } else if (e instanceof PayPalError && e.issue === "INSTRUMENT_DECLINED") {
      // El comprador puede elegir otra tarjeta o cuenta sin salir del botón (actions.restart())
      return json({ error: "declined", restart: true }, 402);
    } else if (e instanceof PayPalError && (e.status === 404 || e.issue === "ORDER_NOT_APPROVED")) {
      return json({ error: "paypal_order" }, 422);
    } else {
      await alertPayPal(env, "capturar", e);
      return json({ error: "paypal" }, 502);
    }
  }
  const cap = firstCapture(order);
  if (!cap?.id) return json({ error: "paypal" }, 502);

  const res = await apply(env, normalize(cap, orderRef(order), order.id ?? ppId), "capture", id);
  if (!res.ok) return res.r ? dbError(res.r, "paypal_confirm_capture") : json({ error: "server" }, 502);
  return json(res.res);
}

/* ---------- POST /api/paypal/webhook ---------- */

const CAPTURE_EVENTS = new Set(["PAYMENT.CAPTURE.COMPLETED", "PAYMENT.CAPTURE.PENDING", "PAYMENT.CAPTURE.DENIED", "PAYMENT.CAPTURE.DECLINED",
  "PAYMENT.CAPTURE.REFUNDED", "PAYMENT.CAPTURE.REVERSED"]);

export async function paypalWebhook(req: Request, env: Env): Promise<Response> {
  if (!paypalReady(env) || !env.PAYPAL_WEBHOOK_ID || !env.SUPABASE_SECRET_KEY) return json({ error: "config" }, 503);
  if (Number(req.headers.get("content-length") || 0) > 64_000) return json({ error: "too_large" }, 413);
  const raw = await req.text();
  let ev: { id?: string; event_type?: string; resource?: PPCapture & { links?: { rel?: string; href?: string }[] } };
  try { ev = JSON.parse(raw); } catch { return json({ error: "json" }, 400); }

  // PayPal verifica su propia firma (certificado + CRC del cuerpo) con el id de nuestro webhook
  const h = (n: string) => req.headers.get(n) ?? "";
  let verified = false;
  try {
    const v = await pp<{ verification_status?: string }>(env, "/v1/notifications/verify-webhook-signature", {
      method: "POST",
      body: {
        auth_algo: h("paypal-auth-algo"), cert_url: h("paypal-cert-url"), transmission_id: h("paypal-transmission-id"),
        transmission_sig: h("paypal-transmission-sig"), transmission_time: h("paypal-transmission-time"),
        webhook_id: env.PAYPAL_WEBHOOK_ID, webhook_event: ev,
      },
    });
    verified = v.verification_status === "SUCCESS";
  } catch (e) {
    await alertPayPal(env, "verificar webhook", e);
    return json({ error: "retry" }, 500); // PayPal reintenta
  }
  if (!verified) {
    const ip = h("cf-connecting-ip") || "?";
    await notify(env, { code: "webhook.paypal_bad_signature", key: ip, data: { ip, evento: ev?.event_type ?? "?" } });
    return json({ error: "signature" }, 401);
  }

  if (!ev.event_type || !CAPTURE_EVENTS.has(ev.event_type)) return json({ ok: true, ignored: "event" });

  // No se le cree al cuerpo del evento: se consulta la captura. En devoluciones el recurso es el
  // reembolso y la captura viene en el enlace "up".
  const res = ev.resource ?? {};
  const isRefund = ev.event_type === "PAYMENT.CAPTURE.REFUNDED" || ev.event_type === "PAYMENT.CAPTURE.REVERSED";
  const up = res.links?.find((l) => l.rel === "up")?.href?.match(/\/captures\/([A-Z0-9]+)/)?.[1];
  const captureId = isRefund ? up ?? res.id : res.id;
  if (!captureId || !PP_ID_RE.test(captureId)) return json({ ok: true, ignored: "resource" });

  let cap: PPCapture;
  try { cap = await pp<PPCapture>(env, `/v2/payments/captures/${captureId}`); }
  catch (e) {
    await alertPayPal(env, "consultar captura", e);
    return json({ error: "retry" }, 500);
  }
  // Contracargo: la captura puede seguir diciendo COMPLETED un rato; manda el evento
  const status = ev.event_type === "PAYMENT.CAPTURE.REVERSED" ? "REVERSED" : undefined;
  const r = await apply(env, normalize(cap, undefined, cap.supplementary_data?.related_ids?.order_id, status), "webhook", null).catch(() => null);
  if (!r) return json({ error: "retry" }, 500);
  if (!r.ok && !r.ignored) return json({ error: "retry" }, 500);
  return json({ ok: true });
}

/* ---------- Conciliación (cron) ---------- */

export async function reconcilePayPal(env: Env): Promise<void> {
  if (!paypalReady(env)) return;
  const c = await rpc(env, "ops_paypal_reconcile_candidates", { p_limit: 20 });
  if (!c.ok) { await notify(env, { code: dbAlertCode(c.status), key: "reconcile-paypal", message: `ops_paypal_reconcile_candidates → ${c.status}` }); return; }
  const refs = (await c.json()) as { reference: string; order_id: string; paypal_order: string; number: string; status: string }[];

  for (const ref of refs) {
    let order: PPOrder;
    try {
      order = await pp<PPOrder>(env, `/v2/checkout/orders/${ref.paypal_order}`);
      // Aprobada por el comprador pero nunca capturada (cerró la página antes): se captura ahora
      if (order.status === "APPROVED") {
        order = await pp<PPOrder>(env, `/v2/checkout/orders/${ref.paypal_order}/capture`, { method: "POST", requestId: `capture-${ref.paypal_order}`, body: {} });
      }
    } catch (e) {
      if (e instanceof PayPalError && (e.status === 404 || e.status === 422)) continue; // vencida o sin aprobar
      await alertPayPal(env, "conciliación", e);
      return;
    }
    const cap = firstCapture(order);
    if (!cap?.id) continue;
    const r = await apply(env, normalize(cap, orderRef(order) ?? ref.reference, order.id), "reconcile", null);
    if (r.ok && r.res.changed && r.res.status === "paid" && ref.status !== "paid") {
      await notify(env, { code: "payment.reconciled", order: { id: r.res.id, number: r.res.number }, data: { referencia: ref.reference, proveedor: "PayPal" } });
    }
  }
}
