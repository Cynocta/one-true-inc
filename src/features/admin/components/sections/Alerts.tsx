"use client";

/** Alertas del sistema (las mismas que llegan a Telegram, docs/monitoreo.md). Solo admin y owner. */
import { useCallback, useEffect, useState } from "react";
import { adminFetch, authMessage } from "@/features/admin/lib/session";
import { Card, Empty, Segmented } from "../ui";
import s from "../admin.module.css";

interface Alert { id: number; code: string; level: "critical" | "warning"; title: string; message: string | null; count: number; first_at: string; last_at: string; resolved_at: string | null; order: string | null }
const DATE = (iso: string) => new Date(iso).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short", timeZone: "America/Bogota" });

export function Alerts() {
  const [view, setView] = useState<"open" | "all">("open");
  const [items, setItems] = useState<Alert[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => { adminFetch<Alert[]>(`/alerts${view === "all" ? "?all=1" : ""}`).then(setItems, (e) => setError(authMessage(e))); }, [view]);
  useEffect(load, [load]);

  const resolve = async (id: number) => {
    try { await adminFetch(`/alerts/${id}/resolve`, { method: "POST", body: {} }); load(); } catch (e) { setError(authMessage(e)); }
  };

  return (
    <div className={s.grid}>
      <Card className={s.span12} title="Alertas" sub="Lo mismo que llega al grupo de Telegram de Cynocta. Marca como resuelta cuando ya se atendió."
        action={<Segmented label="Vista" value={view} onChange={setView} options={[{ id: "open", label: "Abiertas" }, { id: "all", label: "Todas" }]} />}>
        {error && <p className={s.warnText} role="alert">{error}</p>}
        {!items ? <p className={s.note}>Cargando…</p> : !items.length ? <Empty>Sin alertas abiertas. Todo en orden.</Empty> : (
          <div className={s.tableWrap}>
            <table className={`${s.table} ${s.cards}`}>
              <thead><tr><th>Nivel</th><th>Qué pasó</th><th>Pedido</th><th className={s.num}>Veces</th><th>Última vez</th><th /></tr></thead>
              <tbody>
                {items.map((a) => (
                  <tr key={a.id} className={a.resolved_at ? s.faded : ""}>
                    <td data-label="Nivel">{a.level === "critical" ? <span className={s.badgeBad}>Crítico</span> : <span className={s.badgeWarn}>Atención</span>}</td>
                    <td data-label="Qué pasó"><b>{a.title}</b>{a.message && <><br /><small className={s.muted}>{a.message}</small></>}</td>
                    <td data-label="Pedido" className={s.mono}>{a.order ?? "—"}</td>
                    <td data-label="Veces" className={s.num}>{a.count}</td>
                    <td data-label="Última vez">{DATE(a.last_at)}</td>
                    <td>{a.resolved_at ? <span className={s.badgeMuted}>Resuelta</span> : <button className={s.tinyBtn} onClick={() => resolve(a.id)}>Resuelta</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
