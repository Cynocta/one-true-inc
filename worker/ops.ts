/**
 * Alertas para el equipo de Cynocta (docs/monitoreo.md).
 *
 * notify() guarda el evento en `ops_events` (Supabase) y, si toca, manda un mensaje al grupo de
 * Telegram. Si Supabase no responde, igual avisa por Telegram (con un freno en memoria para no
 * repetir). Nunca lanza errores: una alerta que falla no puede tumbar una compra.
 *
 * Secretos (npx wrangler secret put …; en local, .dev.vars):
 *  ALERT_TELEGRAM_TOKEN   token del bot (@BotFather)
 *  ALERT_TELEGRAM_CHAT    id del grupo "OneTrue · Alertas" (número negativo)
 * Variables:
 *  ALERT_ENV              nombre del ambiente en el mensaje: "develop", "producción"…
 *  ALERT_HEARTBEAT_URL    (opcional) URL "push" de Uptime Kuma; el cron la llama cada 5 min
 *  ALERT_TELEGRAM_API     (solo pruebas) otra URL base en vez de https://api.telegram.org
 */

export type Level = "critical" | "warning" | "info";

declare global {
  interface Env {
    ALERT_TELEGRAM_TOKEN?: string;
    ALERT_TELEGRAM_CHAT?: string;
    ALERT_ENV?: string;
    ALERT_HEARTBEAT_URL?: string;
    ALERT_TELEGRAM_API?: string;
  }
}

/** Qué significa cada evento y qué hacer. Ver la tabla de docs/monitoreo.md. */
const CATALOG: Record<string, { level: Level; title: string; action: string }> = {
  "webhook.bad_signature": { level: "critical", title: "Webhook de Wompi con firma inválida", action: "Alguien está mandando avisos falsos o cambió el secreto de eventos. Revisar WOMPI_EVENTS_SECRET y el origen." },
  "payment.amount_mismatch": { level: "critical", title: "Pago aprobado con monto distinto al pedido", action: "NO despachar. Comparar el monto en el panel de Wompi con el pedido y devolver o cobrar la diferencia." },
  "payment.double": { level: "critical", title: "Cobro doble en un pedido", action: "Devolver una de las transacciones desde el panel de Wompi." },
  "payment.late": { level: "warning", title: "Pago aprobado después de vencer la reserva", action: "Verificar que haya stock o cupo; si no, contactar al comprador y ofrecer cambio o devolución." },
  "payment.voided": { level: "warning", title: "Pago anulado en Wompi de un pedido ya despachado", action: "El paquete ya salió: contactar al comprador y a One True para recuperar la mercancía o acordar el cobro." },
  "payment.refunded": { level: "warning", title: "Pago anulado en Wompi: pedido devuelto", action: "El pedido no se había despachado: quedó como devuelto y las unidades volvieron al stock. Confirmar que no se despache." },
  "payment.reconciled": { level: "warning", title: "Pago confirmado por conciliación (no llegó el aviso de Wompi)", action: "El pedido quedó bien. Si se repite, revisar la URL de eventos y el secreto de eventos en el panel de Wompi." },
  "payment.pending_long": { level: "warning", title: "Pago pendiente hace más de una hora", action: "Consultar la transacción en el panel de Wompi; el pedido sigue reservado mientras tanto." },
  "stock.negative": { level: "warning", title: "Stock por debajo de cero", action: "Se vendió más de lo que había. Revisar inventario con One True y contactar a los compradores afectados." },
  "api.supabase_down": { level: "critical", title: "La base de datos no responde", action: "Revisar el estado de Supabase (nube o VPS). Mientras tanto nadie puede comprar." },
  "api.db_error": { level: "critical", title: "Una función de la base de datos falló", action: "Es un error de código o de datos, no una caída. Revisar el mensaje y los registros; si es el webhook, Wompi reintentará cuando se corrija." },
  "api.wompi_down": { level: "warning", title: "La API de Wompi falla", action: "Revisar status de Wompi. Los pagos se confirmarán por webhook cuando vuelva." },
  "webhook.paypal_bad_signature": { level: "critical", title: "Webhook de PayPal con firma inválida", action: "PayPal no reconoce el aviso. Revisar PAYPAL_WEBHOOK_ID y el origen; puede ser alguien mandando avisos falsos." },
  "payment.chargeback": { level: "critical", title: "Contracargo o devolución parcial en PayPal", action: "El pedido quedó en revisión. Revisar el caso en el Centro de resoluciones de PayPal antes de despachar o responder." },
  "api.paypal_down": { level: "warning", title: "La API de PayPal falla", action: "Revisar status de PayPal y las llaves (PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET). Los pagos aprobados se capturan en la conciliación." },
  "api.exception": { level: "warning", title: "Error no controlado en el Worker", action: "Revisar los registros del Worker en Cloudflare (Observability)." },
  "auth.failed_logins": { level: "warning", title: "Varios intentos fallidos de entrar al panel", action: "Si no fue alguien del equipo, puede ser un ataque. A los 5 fallos la cuenta se bloquea 15 minutos." },
  "auth.locked": { level: "critical", title: "Cuenta del panel bloqueada por intentos fallidos", action: "Confirmar con la persona; si no fue ella, cambiar su contraseña y revisar el acceso." },
  "auth.mfa_enrolled": { level: "warning", title: "Se vinculó una app autenticadora al panel", action: "Confirmar que fue la persona indicada. Si no, desactivarla en Personal de inmediato." },
  "auth.mfa_blocked": { level: "warning", title: "Intento de entrar sin app autenticadora vinculada", action: "Contraseña correcta pero sin TOTP ni permiso para vincular. Si la persona lo necesita, reiniciar su TOTP desde Personal." },
  "auth.new_ip_login": { level: "warning", title: "Inicio de sesión desde una conexión nueva", action: "Confirmar con la persona que fue ella." },
  "auth.password_changed": { level: "warning", title: "Cambio de contraseña en el panel", action: "Confirmar con la persona que fue ella." },
  "auth.staff_changed": { level: "warning", title: "Cambio en el personal del panel", action: "Revisar en Personal que el cambio sea correcto." },
  "mail.failed": { level: "warning", title: "No se pudo enviar un correo", action: "Se reintenta solo (hasta 5 veces). Si sigue: revisar RESEND_API_KEY, el dominio verificado en Resend y MAIL_FROM." },
  "mail.bounced": { level: "warning", title: "Un correo rebotó (no llegó)", action: "El correo del comprador puede estar mal escrito. Contactarlo por WhatsApp con el número del pedido y confirmar su correo." },
  "mail.complained": { level: "warning", title: "Un cliente marcó un correo como spam", action: "Revisar el contenido del correo en el panel (Correos). Si se repite, afecta la entrega de todos los correos." },
  "cron.failed": { level: "warning", title: "Falló la tarea programada", action: "Las reservas vencidas no se están liberando. Revisar registros del Worker." },
};

const ICON: Record<Level, string> = { critical: "🔴", warning: "🟠", info: "🔵" };
const LABEL: Record<Level, string> = { critical: "CRÍTICO", warning: "ATENCIÓN", info: "INFO" };

export interface Alert {
  code: string;
  message?: string;
  order?: { id?: string | null; number?: string | null } | null;
  data?: Record<string, unknown>;
  /** Para agrupar: el mismo código con la misma clave cuenta como el mismo problema */
  key?: string;
  level?: Level;
}

/** Freno en memoria cuando Supabase no responde (por instancia del Worker) */
const lastDirect = new Map<string, number>();
const DIRECT_WINDOW_MS = 15 * 60 * 1000;

export async function notify(env: Env, a: Alert): Promise<void> {
  const def = CATALOG[a.code] ?? { level: a.level ?? "warning", title: a.code, action: "" };
  const level = a.level ?? def.level;
  const key = a.key ?? a.order?.id ?? "";
  let send = false;
  let count = 1;

  try {
    const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/ops_record`, {
      method: "POST",
      headers: supabaseHeaders(env),
      body: JSON.stringify({
        p_code: a.code, p_level: level, p_title: def.title, p_message: a.message ?? null,
        p_data: a.data ?? null, p_order: a.order?.id ?? null, p_key: key,
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) throw new Error(`ops_record ${r.status}`);
    const res = (await r.json()) as { notify: boolean; count: number };
    send = res.notify;
    count = res.count;
  } catch (e) {
    // Sin base: avisar igual, pero no más de una vez por ventana y por problema
    console.error("ops_record", String(e), a.code);
    const k = `${a.code}|${key}`;
    const last = lastDirect.get(k) ?? 0;
    send = level !== "info" && Date.now() - last > DIRECT_WINDOW_MS;
    if (send) lastDirect.set(k, Date.now());
  }

  console.log(JSON.stringify({ alert: a.code, level, key, send, message: a.message }));
  if (send) await telegram(env, format(env, level, def.title, def.action, a, count));
}

/** Código de alerta según la respuesta de Supabase: 5xx o sin respuesta = caída; 4xx = bug o dato raro */
export const dbAlertCode = (status: number) => (status >= 500 || status === 0 ? "api.supabase_down" : "api.db_error");

/** Avisa cada alerta que devolvió confirm_payment */
export async function notifyPaymentAlerts(env: Env, res: { alerts?: string[]; id?: string; number?: string } | null, source: string) {
  for (const code of res?.alerts ?? []) {
    await notify(env, { code, order: { id: res?.id, number: res?.number }, data: { origen: source } });
  }
}

function format(env: Env, level: Level, title: string, action: string, a: Alert, count: number): string {
  const lines = [
    `${ICON[level]} <b>${LABEL[level]} · ${esc(env.ALERT_ENV || "develop")}</b>`,
    `<b>${esc(title)}</b>`,
  ];
  if (a.message) lines.push(esc(a.message.slice(0, 600)));
  if (a.order?.number) lines.push(`Pedido: <code>${esc(a.order.number)}</code>`);
  for (const [k, v] of Object.entries(a.data ?? {}).slice(0, 6)) {
    lines.push(`${esc(k)}: <code>${esc(String(typeof v === "object" ? JSON.stringify(v) : v).slice(0, 120))}</code>`);
  }
  if (action) lines.push(`➜ ${esc(action)}`);
  if (count > 1) lines.push(`<i>×${count} desde el último aviso</i>`);
  return lines.join("\n");
}

async function telegram(env: Env, text: string) {
  if (!env.ALERT_TELEGRAM_TOKEN || !env.ALERT_TELEGRAM_CHAT) {
    console.warn("alerta sin Telegram configurado");
    return;
  }
  try {
    const r = await fetch(`${env.ALERT_TELEGRAM_API || "https://api.telegram.org"}/bot${env.ALERT_TELEGRAM_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: env.ALERT_TELEGRAM_CHAT, text, parse_mode: "HTML", disable_web_page_preview: true }),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) console.error("telegram", r.status, (await r.text()).slice(0, 200));
  } catch (e) {
    console.error("telegram", String(e));
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Encabezados para la API REST de Supabase (nube: sb_secret_ en apikey; VPS: JWT también en Authorization) */
export function supabaseHeaders(env: Env): Record<string, string> {
  const key = env.SUPABASE_SECRET_KEY ?? "";
  return {
    apikey: key,
    ...(key.startsWith("eyJ") ? { authorization: `Bearer ${key}` } : {}),
    "content-type": "application/json",
  };
}
