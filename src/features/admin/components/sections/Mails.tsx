"use client";

/**
 * Correos enviados (ops+): copia exacta de cada correo y qué pasó después (Resend).
 * La vista previa va en un iframe con sandbox vacío: el HTML del correo no puede ejecutar
 * scripts ni tocar la sesión del panel.
 */
import { useCallback, useEffect, useState } from "react";
import { adminFetch, authMessage } from "@/features/admin/lib/session";
import { Card, Drawer, Empty, Segmented } from "../ui";
import s from "../admin.module.css";

type Filter = "todos" | "fallidos" | "rebotados" | "pendientes";
interface Row {
  id: number; kind: string; status: "sending" | "sent" | "failed"; to: string | null; original_to: string | null;
  subject: string | null; attempts: number; error: string | null; sent_at: string | null; claimed_at: string;
  last_event: string | null; last_event_at: string | null; order: string; order_id: string;
}
interface Detail extends Row {
  from: string | null; html: string | null; text: string | null; provider_id: string | null;
  events: { type: string; at: string; detail?: unknown }[];
}

const KIND: Record<string, string> = { order_paid: "Confirmación", sale_notice: "Aviso de venta", order_shipped: "Va en camino" };
const EVENT: Record<string, string> = {
  sent: "Enviado", delivered: "Entregado", delivery_delayed: "Demorado", opened: "Abierto", clicked: "Con clic",
  bounced: "Rebotó", complained: "Marcado como spam",
};
const DATE = (iso: string | null) => (iso ? new Date(iso).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short", timeZone: "America/Bogota" }) : "—");

function State({ r }: { r: Row }) {
  if (r.status === "failed") return <span className={s.badgeBad}>Falló{r.attempts > 1 ? ` (${r.attempts} intentos)` : ""}</span>;
  if (r.status === "sending") return <span className={s.badgeWarn}>Enviando</span>;
  const e = r.last_event;
  if (e === "bounced" || e === "complained") return <span className={s.badgeBad}>{EVENT[e]}</span>;
  if (e === "delivered" || e === "opened" || e === "clicked") return <span className={s.badgeOk}>{EVENT[e]}</span>;
  if (e === "delivery_delayed") return <span className={s.badgeWarn}>{EVENT[e]}</span>;
  return <span className={s.badgeMuted}>Enviado</span>;
}

export function Mails() {
  const [filter, setFilter] = useState<Filter>("todos");
  const [q, setQ] = useState("");
  const [data, setData] = useState<{ counts: Record<string, number>; rows: Row[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);

  const load = useCallback(() => {
    const p = new URLSearchParams({ filter, ...(q.trim() ? { q: q.trim() } : {}) });
    adminFetch<{ counts: Record<string, number>; rows: Row[] }>(`/mails?${p}`).then((d) => { setData(d); setError(null); }, (e) => setError(authMessage(e)));
  }, [filter, q]);
  useEffect(() => { const t = setTimeout(load, q ? 300 : 0); return () => clearTimeout(t); }, [load, q]);

  const c = data?.counts ?? {};
  return (
    <div className={s.grid}>
      <Card className={s.span12} title="Correos" sub="Copia de cada correo que envió la tienda y qué pasó después (entregado, rebotado, abierto). Abrir uno queda en la bitácora.">
        <div className={s.filters}>
          <Segmented label="Filtro" value={filter} onChange={setFilter} options={[
            { id: "todos", label: "Todos" },
            { id: "fallidos", label: `Fallidos${c.fallidos ? ` (${c.fallidos})` : ""}` },
            { id: "rebotados", label: `Rebotados o spam${c.rebotados ? ` (${c.rebotados})` : ""}` },
            { id: "pendientes", label: `Enviando${c.pendientes ? ` (${c.pendientes})` : ""}` },
          ]} />
          <input className={s.search} placeholder="Buscar pedido, correo o asunto" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar" />
        </div>
        {error && <p className={s.warnText} role="alert">{error}</p>}
        {!data ? <p className={s.note}>Cargando…</p> : !data.rows.length ? <Empty>No hay correos en esta vista.</Empty> : (
          <div className={s.tableWrap}>
            <table className={`${s.table} ${s.cards} ${s.clickRows}`}>
              <thead><tr><th>Fecha</th><th>Tipo</th><th>Para</th><th>Asunto</th><th>Pedido</th><th>Estado</th></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} onClick={() => setOpenId(r.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") setOpenId(r.id); }}>
                    <td data-label="Fecha">{DATE(r.sent_at ?? r.claimed_at)}</td>
                    <td data-label="Tipo">{KIND[r.kind] ?? r.kind}</td>
                    <td data-label="Para">{r.to ?? "—"}{r.original_to && <><br /><small className={s.muted}>iba para {r.original_to}</small></>}</td>
                    <td data-label="Asunto">{r.subject ?? "—"}</td>
                    <td data-label="Pedido" className={s.mono}>{r.order}</td>
                    <td data-label="Estado"><State r={r} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <MailDrawer id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}

function MailDrawer({ id, onClose }: { id: number | null; onClose: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"html" | "text">("html");

  useEffect(() => {
    setD(null); setError(null); setView("html");
    if (id === null) return;
    adminFetch<Detail>(`/mails/${id}`).then(setD, (e) => setError(authMessage(e)));
  }, [id]);

  return (
    <Drawer open={id !== null} onClose={onClose} title={d?.subject ?? "Correo"}>
      {error && <p className={s.warnText} role="alert">{error}</p>}
      {!d ? <p className={s.note}>Cargando…</p> : (
        <div className={s.detail}>
          <p><State r={d} /></p>
          <dl className={s.dl}>
            <div><dt>Tipo</dt><dd>{KIND[d.kind] ?? d.kind}</dd></div>
            <div><dt>Para</dt><dd>{d.to}{d.original_to ? ` (pruebas; iba para ${d.original_to})` : ""}</dd></div>
            <div><dt>De</dt><dd>{d.from}</dd></div>
            <div><dt>Pedido</dt><dd className={s.mono}>{d.order}</dd></div>
            <div><dt>Enviado</dt><dd>{DATE(d.sent_at)}</dd></div>
            <div><dt>Id en Resend</dt><dd className={s.mono}>{d.provider_id ?? "—"}</dd></div>
          </dl>
          {d.error && <p className={s.warnText}>Último error: {d.error}</p>}

          {!!d.events?.length && (
            <>
              <h4 className={s.miniTitle}>Qué pasó</h4>
              <ul className={s.auditList}>
                {d.events.map((e, i) => <li key={i}>{DATE(e.at)} · {EVENT[e.type] ?? e.type}{e.detail ? ` · ${JSON.stringify(e.detail).slice(0, 160)}` : ""}</li>)}
              </ul>
            </>
          )}

          <h4 className={s.miniTitle}>Contenido</h4>
          <Segmented label="Vista" value={view} onChange={setView} options={[{ id: "html", label: "Como lo vio" }, { id: "text", label: "Texto" }]} />
          {view === "html" ? (
            d.html
              ? <iframe title="Vista del correo" sandbox="" srcDoc={d.html} style={{ width: "100%", height: 560, border: "1px solid rgba(255,255,255,.08)", background: "#fff", marginTop: 10 }} />
              : <p className={s.note}>No hay copia guardada (correos enviados antes de activar esta sección).</p>
          ) : (
            <pre style={{ whiteSpace: "pre-wrap", fontSize: 13, marginTop: 10 }}>{d.text ?? "—"}</pre>
          )}
        </div>
      )}
    </Drawer>
  );
}
