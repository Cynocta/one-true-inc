/**
 * Correos transaccionales con Resend (plantillas en emails/pedido.ts, diseño de Mateo).
 *
 * sendOrderMail(env, pedido, tipo):
 *  1. Reclama el envío en la base (mail_claim): si otro llamado ya lo envió o lo está enviando, no hace nada.
 *     Así el pago puede llegar por webhook, pantalla de resultado y conciliación sin duplicar correos.
 *  2. Arma la plantilla y la manda a Resend con Idempotency-Key = pedido:tipo (si un reintento
 *     repite un envío que sí salió, Resend no lo manda otra vez).
 *  3. Registra el resultado (mail_done). Si falla: alerta y el cron reintenta (máx. 5 veces).
 *
 * Config (wrangler.jsonc): MAIL_FROM ("One True <pedidos@onetrueinc.com>"), MAIL_REPLY_TO,
 *   ONETRUE_SALES_EMAIL (quién recibe el aviso de venta), SITE_URL (para el enlace al panel),
 *   MAIL_REDIRECT_TO (en PRUEBAS: TODO correo va a este buzón, nunca a clientes reales).
 * Secreto: RESEND_API_KEY. Solo pruebas: RESEND_API_URL.
 */
import { orderPaid, orderShipped, saleNotice, type Mail, type MailOrder } from "../emails/pedido";
import { rpc } from "./lib";
import { notify } from "./ops";

declare global {
  interface Env {
    RESEND_API_KEY?: string;
    RESEND_API_URL?: string;
    MAIL_FROM?: string;
    MAIL_REPLY_TO?: string;
    ONETRUE_SALES_EMAIL?: string;
    MAIL_REDIRECT_TO?: string;
    SITE_URL?: string;
  }
}

export type MailKind = "order_paid" | "sale_notice" | "order_shipped";

export async function sendOrderMail(env: Env, orderId: string, kind: MailKind): Promise<void> {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) return; // correos aún no configurados en este ambiente
  if (kind === "sale_notice" && !env.ONETRUE_SALES_EMAIL && !env.MAIL_REDIRECT_TO) return;

  const c = await rpc(env, "mail_claim", { p_order: orderId, p_kind: kind });
  if (!c.ok) { console.error("mail_claim", c.status, await c.text()); return; }
  const claim = (await c.json()) as { id: number; data: MailOrder } | null;
  if (!claim) return; // ya enviado o en curso

  const o = claim.data;
  const site = (env.SITE_URL || "https://onetrueinc.com").replace(/\/+$/, "");
  const mail: Mail = kind === "order_paid" ? orderPaid(o) : kind === "order_shipped" ? orderShipped(o) : saleNotice(o, `${site}/admin/#pedidos`);
  let to = kind === "sale_notice" ? env.ONETRUE_SALES_EMAIL! : o.buyer.email;
  let subject = mail.subject;
  let originalTo: string | null = null;
  if (env.MAIL_REDIRECT_TO) {
    // Entorno de pruebas: nunca escribirle a un cliente real
    originalTo = to || null;
    subject = `[PRUEBAS → ${to || "sin destinatario"}] ${subject}`;
    to = env.MAIL_REDIRECT_TO;
  }

  // Copia exacta para la sección Correos del panel
  await rpc(env, "mail_content", {
    p_id: claim.id, p_to: to, p_original_to: originalTo, p_from: env.MAIL_FROM,
    p_subject: subject, p_html: mail.html, p_text: mail.text,
  });

  let providerId: string | null = null;
  let error: string | null = null;
  try {
    const r = await fetch(`${env.RESEND_API_URL || "https://api.resend.com"}/emails`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        "content-type": "application/json",
        "idempotency-key": `${orderId}:${kind}`,
      },
      body: JSON.stringify({
        from: env.MAIL_FROM,
        to: [to],
        subject,
        html: mail.html,
        text: mail.text,
        ...(env.MAIL_REPLY_TO ? { reply_to: env.MAIL_REPLY_TO } : {}),
        tags: [{ name: "tipo", value: kind }],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await r.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
    if (r.ok && body.id) providerId = body.id;
    else error = `Resend ${r.status} ${body.name ?? ""} ${body.message ?? ""}`.trim();
  } catch (e) {
    error = `Resend: ${String(e).slice(0, 200)}`;
  }

  await rpc(env, "mail_done", { p_id: claim.id, p_provider_id: providerId, p_error: error });
  if (error) {
    await notify(env, { code: "mail.failed", key: kind, order: { id: orderId, number: o.number }, message: error, data: { tipo: kind } });
  }
}

/** Después de aplicar un pago: si el pedido de tienda quedó pagado ahora, confirmación + aviso de venta */
export async function afterPayment(env: Env, res: { id?: string; kind?: string; status?: string; changed?: boolean } | null): Promise<void> {
  if (!res?.id || res.kind !== "shop" || res.status !== "paid" || !res.changed) return;
  await sendOrderMail(env, res.id, "order_paid");
  await sendOrderMail(env, res.id, "sale_notice");
}

/** Cron: reintenta los correos fallidos o colgados */
export async function retryMails(env: Env): Promise<void> {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) return;
  const r = await rpc(env, "mail_retry_candidates", {});
  if (!r.ok) return;
  for (const m of (await r.json()) as { order_id: string; kind: MailKind }[]) await sendOrderMail(env, m.order_id, m.kind);
}
