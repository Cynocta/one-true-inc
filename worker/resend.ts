/**
 * Webhook de Resend: qué pasó con cada correo después de enviarlo.
 *   POST /api/resend/webhook   (en Resend → Webhooks; eventos email.*)
 *
 * Resend firma con Svix: HMAC-SHA256 de "svix-id.svix-timestamp.cuerpo" con el secreto
 * (whsec_<base64>), en el encabezado svix-signature ("v1,<firma> v1,<otra>").
 * Firma mala o vieja (más de 5 minutos) → 401 y nada se toca.
 *
 * Secreto: RESEND_WEBHOOK_SECRET (whsec_…).
 */
import { json, rpc } from "./lib";
import { dbAlertCode, notify } from "./ops";

declare global {
  interface Env {
    RESEND_WEBHOOK_SECRET?: string;
  }
}

const TOLERANCE_S = 5 * 60;

export async function resendWebhook(req: Request, env: Env): Promise<Response> {
  if (!env.RESEND_WEBHOOK_SECRET || !env.SUPABASE_SECRET_KEY) return json({ error: "config" }, 503);
  if (Number(req.headers.get("content-length") || 0) > 256_000) return json({ error: "too_large" }, 413);

  const id = req.headers.get("svix-id") ?? "";
  const ts = req.headers.get("svix-timestamp") ?? "";
  const sigs = (req.headers.get("svix-signature") ?? "").split(" ").map((s) => s.split(",")[1]).filter(Boolean);
  const body = await req.text();

  const now = Math.floor(Date.now() / 1000);
  const fresh = /^\d{9,11}$/.test(ts) && Math.abs(now - Number(ts)) <= TOLERANCE_S;
  const expected = fresh && id ? await hmac(env.RESEND_WEBHOOK_SECRET, `${id}.${ts}.${body}`) : null;
  if (!expected || !sigs.some((s) => safeEqual(s, expected))) {
    await notify(env, { code: "webhook.bad_signature", key: `resend|${req.headers.get("cf-connecting-ip") ?? "?"}`, message: "Webhook de Resend con firma inválida o vencida", data: { origen: "resend" } });
    return json({ error: "signature" }, 401);
  }

  let ev: { type?: string; created_at?: string; data?: { email_id?: string; bounce?: unknown; [k: string]: unknown } };
  try { ev = JSON.parse(body); } catch { return json({ error: "json" }, 400); }
  const emailId = ev.data?.email_id;
  if (!ev.type?.startsWith("email.") || !emailId) return json({ ok: true, ignored: "event" });

  // Solo guardamos el detalle útil (motivo del rebote o del retraso), no todo el payload
  const detail = ev.type === "email.bounced" ? { bounce: ev.data?.bounce } : ev.type === "email.delivery_delayed" ? { delay: ev.data?.delay ?? null } : null;
  const r = await rpc(env, "mail_event", { p_provider_id: emailId, p_type: ev.type, p_at: ev.created_at ?? new Date().toISOString(), p_data: detail });
  if (!r.ok) {
    await notify(env, { code: dbAlertCode(r.status), key: "mail_event", message: `resend → mail_event ${r.status}` });
    return json({ error: "retry" }, 500); // Resend reintenta
  }
  const res = (await r.json()) as { order_id: string; number: string; kind: string; event: string; to: string; repeated: boolean } | null;
  if (res && !res.repeated && (res.event === "bounced" || res.event === "complained")) {
    await notify(env, {
      code: res.event === "bounced" ? "mail.bounced" : "mail.complained",
      key: emailId,
      order: { id: res.order_id, number: res.number },
      data: { correo: res.to, tipo: res.kind },
    });
  }
  return json({ ok: true });
}

async function hmac(secret: string, msg: string): Promise<string> {
  const raw = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const keyBytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg)));
  let s = "";
  for (const b of sig) s += String.fromCharCode(b);
  return btoa(s);
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
