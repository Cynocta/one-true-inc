"use client";

/** Pedidos de la tienda: lista, detalle, despacho y revisión. El servidor valida rol y transiciones. */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { skuInfo } from "@/features/shop/data/merch";
import { adminFetch, authMessage, type Me } from "@/features/admin/lib/session";
import { Card, downloadCsv, Drawer, Empty, Segmented } from "../ui";
import s from "../admin.module.css";

type Filter = "despachar" | "revision" | "pendientes" | "enviados" | "todos";
interface Row {
  id: string; number: string; created_at: string; paid_at: string | null; status: string; fulfillment: string | null;
  total_cop: number; buyer: string | null; city: string | null; needs_review: boolean; review_reason: string | null;
  tracking: string | null; units: number; items: string | null; payment: { status: string; method: string | null } | null;
}
interface Detail extends Row {
  buyer_detail: { name: string; email: string; phone: string; doc_type: string; doc: string } | null;
  ship_to: { address?: string; details?: string; city?: string; department?: string } | null;
  shipping_cop: number; subtotal_cop: number; carrier: string | null; fulfillment_note: string | null;
  lines: { sku: string; size: string; qty: number; unit_price_cop: number }[] | null;
  payments: { tx: string; reference: string; status: string; method: string | null; amount_cop: number; at: string }[] | null;
  history: { at: string; action: string; by: string | null; data: Record<string, unknown> | null }[] | null;
}

/** "Camiseta 2do aniversario · Negro · M" a partir del SKU (si no se reconoce, queda el SKU) */
const lineName = (sku: string, size: string) => { const i = skuInfo(sku); return i ? `${i.product.name.es} · ${i.color.name.es}${i.size && i.size !== "U" ? ` · ${i.size}` : ""}` : `${sku} · talla ${size}`; };
const COP = (n: number) => "$" + n.toLocaleString("es-CO");
const DATE = (iso: string | null) => (iso ? new Date(iso).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short", timeZone: "America/Bogota" }) : "—");
const FULFILL_LABEL: Record<string, string> = { unfulfilled: "Por preparar", preparing: "En preparación", shipped: "Enviado", delivered: "Entregado", returned: "Devuelto" };
const STATUS_LABEL: Record<string, string> = { paid: "Pagado", pending: "Pendiente de pago", expired: "Vencido", cancelled: "Cancelado", refunded: "Devuelto", declined: "Rechazado" };
const REVIEW_LABEL: Record<string, string> = { amount: "Monto distinto", late: "Pagado tarde", double_payment: "Cobro doble", voided: "Pago anulado", paid_after_refund: "Pagado después de devolver" };

function StatusBadge({ r }: { r: Row }) {
  if (r.needs_review) return <span className={s.badgeBad}>Revisar · {REVIEW_LABEL[r.review_reason ?? ""] ?? r.review_reason}</span>;
  if (r.status !== "paid") return <span className={r.status === "pending" ? s.badgeWarn : s.badgeMuted}>{STATUS_LABEL[r.status] ?? r.status}</span>;
  const f = r.fulfillment ?? "unfulfilled";
  return <span className={f === "delivered" || f === "shipped" ? s.badgeOk : f === "returned" ? s.badgeMuted : s.badgeWarn}>{FULFILL_LABEL[f]}</span>;
}

export function ShopOrders({ me }: { me: Me }) {
  const [filter, setFilter] = useState<Filter>("despachar");
  const [q, setQ] = useState("");
  const [data, setData] = useState<{ counts: Record<string, number>; rows: Row[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const manager = me.role === "owner" || me.role === "admin";

  const load = useCallback(() => {
    const p = new URLSearchParams({ filter, ...(q.trim() ? { q: q.trim() } : {}) });
    adminFetch<{ counts: Record<string, number>; rows: Row[] }>(`/shop/orders?${p}`).then((d) => { setData(d); setError(null); }, (e) => setError(authMessage(e)));
  }, [filter, q]);
  useEffect(() => { const t = setTimeout(load, q ? 300 : 0); return () => clearTimeout(t); }, [load, q]);

  const exportCsv = async () => {
    try {
      const rows = await adminFetch<Record<string, string | number | null>[]>("/shop/export");
      if (!rows.length) return;
      const cols = Object.keys(rows[0]);
      downloadCsv(`pedidos-tienda-${new Date().toISOString().slice(0, 10)}.csv`, [cols, ...rows.map((r) => cols.map((c) => r[c] ?? ""))]);
    } catch (e) { setError(authMessage(e)); }
  };

  const c = data?.counts ?? {};
  return (
    <div className={s.grid}>
      <Card className={s.span12} title="Pedidos de la tienda" sub="Pagados por despachar, en revisión y enviados. Al abrir un pedido queda registrado quién vio los datos del comprador."
        action={manager ? <button className={s.ghostBtn} onClick={exportCsv}>⤓ Exportar pagados</button> : undefined}>
        <div className={s.filters}>
          <Segmented label="Filtro" value={filter} onChange={setFilter} options={[
            { id: "despachar", label: `Por despachar${c.despachar ? ` (${c.despachar})` : ""}` },
            { id: "revision", label: `Revisar${c.revision ? ` (${c.revision})` : ""}` },
            { id: "pendientes", label: `Sin pagar${c.pendientes ? ` (${c.pendientes})` : ""}` },
            { id: "enviados", label: "Enviados" },
            { id: "todos", label: "Todos" },
          ]} />
          <input className={s.search} placeholder="Buscar pedido, nombre, correo o guía" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar" />
        </div>
        {error && <p className={s.warnText} role="alert">{error}</p>}
        {!data ? <p className={s.note}>Cargando…</p> : !data.rows.length ? <Empty>No hay pedidos en esta vista.</Empty> : (
          <div className={s.tableWrap}>
            <table className={`${s.table} ${s.cards} ${s.clickRows}`}>
              <thead><tr><th>Pedido</th><th>Fecha</th><th>Comprador</th><th>Ciudad</th><th>Tallas</th><th className={s.num}>Total</th><th>Estado</th></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} onClick={() => setOpenId(r.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") setOpenId(r.id); }}>
                    <td data-label="Pedido" className={s.mono}>{r.number}</td>
                    <td data-label="Fecha">{DATE(r.paid_at ?? r.created_at)}</td>
                    <td data-label="Comprador">{r.buyer ?? "—"}</td>
                    <td data-label="Ciudad">{r.city ?? "—"}</td>
                    <td data-label="Tallas">{r.items ?? "—"}</td>
                    <td data-label="Total" className={s.num}>{COP(r.total_cop)}</td>
                    <td data-label="Estado"><StatusBadge r={r} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <OrderDrawer id={openId} manager={manager} onClose={() => setOpenId(null)} onChanged={load} />
    </div>
  );
}

function OrderDrawer({ id, manager, onClose, onChanged }: { id: string | null; manager: boolean; onClose: () => void; onChanged: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ship, setShip] = useState({ carrier: "", tracking: "", note: "" });
  const [note, setNote] = useState("");
  const [refund, setRefund] = useState({ note: "", restock: true });
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!id) return;
    adminFetch<Detail>(`/shop/orders/${id}`).then((x) => { setD(x); setError(null); }, (e) => setError(authMessage(e)));
  }, [id]);
  useEffect(() => { setD(null); setShip({ carrier: "", tracking: "", note: "" }); setNote(""); setRefund({ note: "", restock: true }); load(); }, [load]);

  const act = async (path: string, body: unknown) => {
    setBusy(true); setError(null);
    try { await adminFetch(`/shop/orders/${id}/${path}`, { method: "POST", body }); load(); onChanged(); }
    catch (e) { setError(ERR[(e as { code?: string }).code ?? ""] ?? authMessage(e)); }
    finally { setBusy(false); }
  };
  const fulfill = (status: string, extra: object = {}) => act("fulfillment", { status, ...extra });
  const shipSubmit = (e: FormEvent) => { e.preventDefault(); fulfill("shipped", ship); };

  const f = d?.fulfillment ?? "unfulfilled";
  return (
    <Drawer open={!!id} onClose={onClose} title={d ? `Pedido ${d.number}` : "Pedido"}>
      {error && <p className={s.warnText} role="alert">{error}</p>}
      {!d ? <p className={s.note}>Cargando…</p> : (
        <div className={s.detail}>
          <p><StatusBadge r={d} /> {d.tracking && <span className={s.muted}> · {d.carrier} {d.tracking}</span>}</p>

          <dl className={s.dl}>
            <div><dt>Comprador</dt><dd>{d.buyer_detail?.name}</dd></div>
            <div><dt>Correo</dt><dd>{d.buyer_detail?.email}</dd></div>
            <div><dt>Celular</dt><dd>{d.buyer_detail?.phone}</dd></div>
            <div><dt>Documento</dt><dd>{d.buyer_detail?.doc_type} {d.buyer_detail?.doc}</dd></div>
            <div><dt>Envío</dt><dd>{d.ship_to ? [d.ship_to.address, d.ship_to.details, d.ship_to.city, d.ship_to.department].filter(Boolean).join(" · ") : "Recoge"}</dd></div>
            <div><dt>Pagado</dt><dd>{DATE(d.paid_at)}</dd></div>
          </dl>

          <div className={s.lines}>
            {d.lines?.map((l) => <div key={l.sku}><span>{lineName(l.sku, l.size)} × {l.qty}<br /><small className={s.muted}>{l.sku}</small></span><b>{COP(l.unit_price_cop * l.qty)}</b></div>)}
            <div><span>Envío</span><b>{COP(d.shipping_cop)}</b></div>
            <div className={s.linesTotal}><span>Total</span><b>{COP(d.total_cop)}</b></div>
          </div>

          {d.needs_review && manager && (
            <form className={s.inlineForm} onSubmit={(e) => { e.preventDefault(); act("resolve", { note }); }}>
              <input placeholder="Qué se hizo (p. ej. devolución de un cobro en Wompi)" value={note} onChange={(e) => setNote(e.target.value)} required minLength={5} />
              <button className={s.tinyBtn} disabled={busy}>Cerrar revisión</button>
            </form>
          )}
          {d.needs_review && !manager && <p className={s.note}>Este pedido está en revisión: lo cierra un administrador antes de despachar.</p>}

          {d.status === "paid" && (
            <div className={s.actionsRow}>
              {f === "unfulfilled" && <button className={s.tinyBtn} disabled={busy} onClick={() => fulfill("preparing")}>Marcar en preparación</button>}
              {f === "preparing" && <button className={s.tinyBtn} disabled={busy} onClick={() => fulfill("unfulfilled")}>Volver a por preparar</button>}
              {f === "shipped" && <button className={s.tinyBtn} disabled={busy} onClick={() => fulfill("delivered")}>Marcar entregado</button>}
              {(f === "shipped" || f === "delivered") && <button className={s.tinyBtn} disabled={busy} onClick={() => { if (window.confirm("¿Marcar como devuelto?")) fulfill("returned"); }}>Devuelto</button>}
            </div>
          )}
          {d.status === "paid" && !d.needs_review && (f === "unfulfilled" || f === "preparing") && (
            <form className={s.inlineForm} onSubmit={shipSubmit}>
              <input placeholder="Transportadora" value={ship.carrier} onChange={(e) => setShip({ ...ship, carrier: e.target.value })} required minLength={2} />
              <input placeholder="Número de guía" value={ship.tracking} onChange={(e) => setShip({ ...ship, tracking: e.target.value })} required minLength={3} />
              <button className={s.tinyBtn} disabled={busy}>Marcar enviado</button>
            </form>
          )}

          {d.status === "paid" && manager && (
            <>
              <h4 className={s.miniTitle}>Devolución</h4>
              <p className={s.note}>Primero devuelve el dinero en el panel de Wompi; aquí se registra para que el pedido y el stock queden al día.</p>
              <form className={s.inlineForm} onSubmit={(e) => {
                e.preventDefault();
                if (window.confirm(`¿Registrar la devolución del pedido ${d.number}? Pasará a "Devuelto"${refund.restock ? " y las unidades vuelven al stock" : ""}.`)) act("refund", refund);
              }}>
                <input placeholder="Motivo y referencia de la devolución en Wompi" value={refund.note} onChange={(e) => setRefund({ ...refund, note: e.target.value })} required minLength={5} />
                <label className={s.check}><input type="checkbox" checked={refund.restock} onChange={(e) => setRefund({ ...refund, restock: e.target.checked })} /> Devolver unidades al stock</label>
                <button className={s.tinyBtn} disabled={busy}>Registrar devolución</button>
              </form>
            </>
          )}

          {!!d.payments?.length && (
            <>
              <h4 className={s.miniTitle}>Pagos en Wompi</h4>
              <ul className={s.auditList}>
                {d.payments.map((p) => <li key={p.tx}><b>{p.status}</b> · {p.method ?? "?"} · {COP(p.amount_cop)} · <span className={s.mono}>{p.tx}</span> · {DATE(p.at)}</li>)}
              </ul>
            </>
          )}
          {!!d.history?.length && (
            <>
              <h4 className={s.miniTitle}>Historial</h4>
              <ul className={s.auditList}>
                {d.history.map((h, i) => <li key={i}>{DATE(h.at)} · {h.by ?? "sistema"} · {h.action}{h.data?.to ? ` → ${FULFILL_LABEL[String(h.data.to)] ?? h.data.to}` : ""}{h.data?.note ? ` · “${h.data.note}”` : ""}</li>)}
              </ul>
            </>
          )}
        </div>
      )}
    </Drawer>
  );
}

const ERR: Record<string, string> = {
  not_paid: "El pedido no está pagado.",
  in_review: "Primero hay que cerrar la revisión.",
  transition: "Ese cambio de estado no aplica ahora.",
  tracking: "Falta la transportadora o el número de guía.",
  note: "Escribe qué se hizo (mínimo 5 caracteres).",
  not_in_review: "Este pedido ya no está en revisión.",
};
