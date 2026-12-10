/**
 * Cola persistente de webhooks de Wompi en Cloudflare D1, fuera del VPS (docs/plan-contingencia.md §5, bloque C3).
 *
 *  1. wompiWebhook guarda cada evento con firma válida ANTES de llamar a la base (save).
 *  2. Si confirm_payment responde bien, lo marca aplicado (markApplied).
 *  3. El cron reintenta los que no se aplicaron (VPS caído, base lenta): replayPending.
 *  4. Tras restaurar un backup antiguo, se vuelven a aplicar los eventos posteriores al punto
 *     restaurado: `update wompi_events set applied_at = null where received_at >= '<fecha>'`
 *     (docs/backup-externo-b2.md §8). confirm_payment es idempotente: repetir no duplica.
 *
 * D1 en vez de R2: R2 exige tarjeta; D1 es gratis en el plan Workers Free (100.000 escrituras al día).
 * Sin el binding OUTBOX todo sigue funcionando como antes (sin cola).
 * Tabla: worker/outbox.sql.
 */
import { rpc } from "./lib";

declare global {
  interface Env {
    OUTBOX?: D1Database;
  }
}

export type WompiTx = Record<string, unknown>;

/** Id estable del evento: la misma transacción en el mismo estado es el mismo evento. */
function eventId(tx: WompiTx): string | null {
  const id = tx?.id, status = tx?.status;
  if (typeof id !== "string" || !id || typeof status !== "string" || !status) return null;
  return `${id}:${status}`.slice(0, 120);
}

/** Guarda el evento. Si D1 falla, no frena el webhook: se sigue directo a la base. */
export async function save(env: Env, tx: WompiTx, raw: string): Promise<string | null> {
  const id = eventId(tx);
  if (!env.OUTBOX || !id) return null;
  try {
    await env.OUTBOX.prepare(
      "insert into wompi_events (id, reference, received_at, body) values (?1, ?2, ?3, ?4) on conflict(id) do nothing",
    ).bind(id, String(tx.reference ?? "").slice(0, 120), new Date().toISOString(), raw.slice(0, 60_000)).run();
    return id;
  } catch (e) {
    console.error("outbox save", String(e));
    return null;
  }
}

export async function markApplied(env: Env, id: string | null, note?: string): Promise<void> {
  if (!env.OUTBOX || !id) return;
  try {
    await env.OUTBOX.prepare("update wompi_events set applied_at = ?2, note = ?3 where id = ?1")
      .bind(id, new Date().toISOString(), note ?? null).run();
  } catch (e) {
    console.error("outbox mark", String(e));
  }
}

/**
 * Cron: aplica los eventos guardados que no se aplicaron (más de 2 min, para no pisar al webhook
 * en curso). Devuelve los resultados para que el llamador mande correos y alertas como el webhook.
 */
export async function replayPending(
  env: Env,
  apply: (tx: WompiTx) => Promise<"applied" | "ignored" | "retry">,
): Promise<{ applied: number; failed: number }> {
  const out = { applied: 0, failed: 0 };
  if (!env.OUTBOX) return out;
  const cutoff = new Date(Date.now() - 2 * 60_000).toISOString();
  const { results } = await env.OUTBOX.prepare(
    "select id, body from wompi_events where applied_at is null and received_at < ?1 and attempts < 50 order by received_at limit 20",
  ).bind(cutoff).all<{ id: string; body: string }>();

  for (const row of results ?? []) {
    let tx: WompiTx = {};
    try { tx = (JSON.parse(row.body) as { data?: { transaction?: WompiTx } }).data?.transaction ?? {}; } catch { /* cuerpo dañado */ }
    const r = await apply(tx);
    if (r === "retry") {
      out.failed++;
      await env.OUTBOX.prepare("update wompi_events set attempts = attempts + 1 where id = ?1").bind(row.id).run();
      break; // la base sigue fallando: no insistir con los demás en esta pasada
    }
    out.applied++;
    await markApplied(env, row.id, r === "ignored" ? "ignored" : "replayed");
  }

  // Retención: 120 días de eventos aplicados (los reembolsos y disputas llegan semanas después)
  const old = new Date(Date.now() - 120 * 86_400_000).toISOString();
  await env.OUTBOX.prepare("delete from wompi_events where applied_at is not null and received_at < ?1").bind(old).run();
  return out;
}

/** Eventos atascados (para alertar): sin aplicar desde hace más de 30 min. */
export async function stuckCount(env: Env): Promise<number> {
  if (!env.OUTBOX) return 0;
  const cutoff = new Date(Date.now() - 30 * 60_000).toISOString();
  const r = await env.OUTBOX.prepare("select count(*) as n from wompi_events where applied_at is null and received_at < ?1")
    .bind(cutoff).first<{ n: number }>();
  return r?.n ?? 0;
}

/** Llama a confirm_payment para un evento guardado. */
export async function confirmFromOutbox(env: Env, tx: WompiTx) {
  return rpc(env, "confirm_payment", { p_tx: tx, p_source: "webhook", p_order: null });
}
