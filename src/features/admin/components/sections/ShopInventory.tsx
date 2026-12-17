"use client";

/** Inventario de la tienda: stock físico por talla, reservado (pedidos sin pagar), vendido y preventa. */
import { useCallback, useEffect, useState } from "react";
import { adminFetch, authMessage, type Me } from "@/features/admin/lib/session";
import { Card, Empty } from "../ui";
import s from "../admin.module.css";

interface Variant { sku: string; size: string | null; color: string | null; price_cop: number; stock: number | null; reserved: number; sold: number }
interface Product { code: string; name: string; sale_mode: string; active: boolean; preorder_limit: number | null; preorder_taken: number; variants: Variant[] | null }

/** Colores y tallas como se muestran en el panel */
const COLOR: Record<string, string> = { negro: "Negro", blanco: "Blanco", cafe: "Café" };
const SIZE = (s: string | null) => (s === "U" ? "Única" : s ?? "—");

const RANK: Record<Me["role"], number> = { owner: 50, admin: 40, ops: 30, door: 20, readonly: 10 };

export function ShopInventory({ me }: { me: Me }) {
  const [items, setItems] = useState<Product[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const canStock = RANK[me.role] >= RANK.ops;
  const canLimit = RANK[me.role] >= RANK.admin;

  const load = useCallback(() => { adminFetch<Product[]>("/shop/inventory").then(setItems, (e) => setError(authMessage(e))); }, []);
  useEffect(load, [load]);

  const save = async (sku: string, body: { stock?: number | null; preorderLimit?: number }) => {
    setError(null);
    try { await adminFetch(`/shop/inventory/${encodeURIComponent(sku)}`, { method: "PATCH", body }); setEdit({}); load(); }
    catch (e) { setError((e as { code?: string }).code === "below_taken" ? "El cupo no puede quedar por debajo de lo ya vendido o reservado." : authMessage(e)); }
  };

  return (
    <div className={s.grid}>
      {error && <p className={`${s.warnText} ${s.span12}`} role="alert">{error}</p>}
      {!items ? <p className={s.note}>Cargando…</p> : !items.length ? <Empty>No hay productos de tienda.</Empty> : items.map((p) => {
        const first = p.variants?.[0]?.sku ?? "";
        return (
          <Card key={p.code} className={s.span12} title={`${p.name} · ${p.code}`}
            sub={p.sale_mode === "preorder" ? `Preventa: ${p.preorder_taken} de ${p.preorder_limit ?? "sin tope"} comprometidas (pagadas + reservadas)` : "Venta con stock"}>
            {p.sale_mode === "preorder" && canLimit && (
              <div className={s.inlineForm}>
                <input type="number" min={p.preorder_taken} placeholder="Nuevo cupo de preventa" value={edit[`limit:${p.code}`] ?? ""} onChange={(e) => setEdit({ ...edit, [`limit:${p.code}`]: e.target.value })} aria-label="Cupo de preventa" />
                <button className={s.tinyBtn} disabled={!edit[`limit:${p.code}`]} onClick={() => save(first, { preorderLimit: Number(edit[`limit:${p.code}`]) })}>Guardar cupo</button>
              </div>
            )}
            <div className={s.tableWrap}>
              <table className={`${s.table} ${s.cards}`}>
                <thead><tr><th>Color</th><th>Talla</th><th>SKU</th><th className={s.num}>Stock físico</th><th className={s.num}>Reservado</th><th className={s.num}>Disponible</th><th className={s.num}>Vendido</th>{canStock && <th>Ajustar stock</th>}</tr></thead>
                <tbody>
                  {p.variants?.map((v) => {
                    const avail = v.stock === null ? null : v.stock - v.reserved;
                    return (
                      <tr key={v.sku}>
                        <td data-label="Color">{v.color ? COLOR[v.color] ?? v.color : "—"}</td>
                        <td data-label="Talla"><b>{SIZE(v.size)}</b></td>
                        <td data-label="SKU" className={s.mono}>{v.sku}</td>
                        <td data-label="Stock físico" className={s.num}>{v.stock ?? <span className={s.muted}>sin control</span>}</td>
                        <td data-label="Reservado" className={s.num}>{v.reserved}</td>
                        <td data-label="Disponible" className={s.num}>{avail === null ? "—" : avail <= 0 ? <span className={s.badgeBad}>{avail}</span> : avail <= 3 ? <span className={s.badgeWarn}>{avail}</span> : avail}</td>
                        <td data-label="Vendido" className={s.num}>{v.sold}</td>
                        {canStock && (
                          <td>
                            <div className={s.cardActions}>
                              <input type="number" min={0} style={{ width: 80 }} value={edit[v.sku] ?? ""} placeholder={String(v.stock ?? "")} onChange={(e) => setEdit({ ...edit, [v.sku]: e.target.value })} aria-label={`Stock ${v.sku}`} />
                              <button className={s.tinyBtn} disabled={edit[v.sku] === undefined || edit[v.sku] === ""} onClick={() => save(v.sku, { stock: Number(edit[v.sku]) })}>Guardar</button>
                              {v.stock !== null && <button className={s.tinyBtn} onClick={() => { if (window.confirm(`¿Quitar el control de stock de ${v.sku}? Se podrá vender sin límite (salvo el cupo de preventa).`)) save(v.sku, { stock: null }); }}>Sin control</button>}
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className={s.note}>Stock físico = unidades que hay. Al confirmarse un pago se descuentan solas. Reservado = pedidos esperando pago (se liberan si vencen). Cada ajuste queda en la bitácora.</p>
          </Card>
        );
      })}
    </div>
  );
}
