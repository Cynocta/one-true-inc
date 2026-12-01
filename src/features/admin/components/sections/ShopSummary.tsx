"use client";

/**
 * Resumen de ventas de la tienda (solo admin). Se arma en el navegador con GET /api/admin/shop/export
 * (worker/admin.ts → admin_shop_export): pedidos pagados con su producto, medio de pago y totales.
 * Esa llamada queda en la bitácora del servidor, así que se hace una vez al abrir y al pulsar "Actualizar".
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { skuInfo } from "@/features/shop/data/merch";
import { adminFetch, authMessage } from "@/features/admin/lib/session";
import { Columns, compact, HBars } from "../charts";
import { Card, downloadCsv, Empty, Stat } from "../ui";
import s from "../admin.module.css";

/** Una fila de admin_shop_export (los nombres vienen en español desde la base) */
interface ExportRow {
  pedido: string; pagado: string | null; comprador: string | null; ciudad: string | null; departamento: string | null;
  productos: string | null; subtotal: number; envio: number; total: number; medio: string | null; despacho: string | null;
}

const COP = (n: number) => "$" + Math.round(n).toLocaleString("es-CO");
const METHOD: Record<string, string> = { CARD: "Tarjeta", PSE: "PSE", NEQUI: "Nequi", BANCOLOMBIA_TRANSFER: "Bancolombia", BANCOLOMBIA_QR: "QR Bancolombia", DAVIPLATA: "Daviplata", PCOL: "Puntos Colombia" };
const methodName = (m: string | null) => (m ? METHOD[m.toUpperCase()] ?? m : "Sin dato");
const PCT_KEY = "ot-admin-participacion";

/** Día en hora de Colombia (YYYY-MM-DD) */
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Bogota" });

/** "CT2A2026-NEG-M ×2, GR001-NEG-U ×1" → [{ sku, qty }] */
function lines(productos: string | null) {
  return (productos ?? "").split(",").flatMap((p) => {
    const m = p.trim().match(/^(\S+)\s*×(\d+)$/);
    return m ? [{ sku: m[1], qty: Number(m[2]) }] : [];
  });
}

export function ShopSummary() {
  const [rows, setRows] = useState<ExportRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState("");

  const load = useCallback(() => {
    setBusy(true);
    adminFetch<ExportRow[]>("/shop/export").then((d) => { setRows(d); setError(null); }, (e) => setError(authMessage(e))).finally(() => setBusy(false));
  }, []);
  useEffect(load, [load]);
  useEffect(() => { try { setPct(localStorage.getItem(PCT_KEY) ?? ""); } catch { /* sin almacenamiento */ } }, []);
  const savePct = (v: string) => { setPct(v); try { localStorage.setItem(PCT_KEY, v); } catch { /* sin almacenamiento */ } };

  const sum = useMemo(() => {
    if (!rows) return null;
    // el export incluye devueltos: se reconocen porque su despacho quedó en "returned"
    const sold = rows.filter((r) => r.despacho !== "returned");
    const returned = rows.length - sold.length;
    const sum = (f: (r: ExportRow) => number, list = sold) => list.reduce((a, r) => a + (f(r) || 0), 0);

    const perDay = new Map<string, number>();
    sold.forEach((r) => r.pagado && perDay.set(dayOf(r.pagado), (perDay.get(dayOf(r.pagado)) ?? 0) + r.total));
    const days = [...perDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-30);

    const perProduct = new Map<string, number>();
    const perVariant = new Map<string, { label: string; units: number }>();
    sold.forEach((r) => lines(r.productos).forEach(({ sku, qty }) => {
      const info = skuInfo(sku);
      const name = info ? info.product.name.es : sku;
      perProduct.set(name, (perProduct.get(name) ?? 0) + qty);
      const label = info ? `${info.product.name.es} · ${info.color.name.es}${info.size ? ` · ${info.size}` : ""}` : sku;
      perVariant.set(sku, { label, units: (perVariant.get(sku)?.units ?? 0) + qty });
    }));

    const perMethod = new Map<string, number>();
    sold.forEach((r) => perMethod.set(methodName(r.medio), (perMethod.get(methodName(r.medio)) ?? 0) + r.total));

    const perCity = new Map<string, number>();
    sold.forEach((r) => r.ciudad && perCity.set(r.ciudad, (perCity.get(r.ciudad) ?? 0) + 1));

    const units = [...perProduct.values()].reduce((a, b) => a + b, 0);
    return {
      orders: sold.length, returned, units,
      total: sum((r) => r.total), subtotal: sum((r) => r.subtotal), shipping: sum((r) => r.envio),
      days, perProduct: [...perProduct.entries()].sort((a, b) => b[1] - a[1]),
      perVariant: [...perVariant.values()].sort((a, b) => b.units - a.units),
      perMethod: [...perMethod.entries()].sort((a, b) => b[1] - a[1]),
      perCity: [...perCity.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6),
    };
  }, [rows]);

  const share = sum && pct && Number(pct) > 0 ? Math.round((sum.subtotal * Number(pct)) / 100) : null;

  const exportSummary = () => {
    if (!sum) return;
    downloadCsv(`resumen-tienda-${new Date().toISOString().slice(0, 10)}.csv`, [
      ["Concepto", "Valor"],
      ["Pedidos pagados (sin devueltos)", sum.orders], ["Pedidos devueltos", sum.returned], ["Unidades", sum.units],
      ["Productos (COP)", sum.subtotal], ["Envíos cobrados (COP)", sum.shipping], ["Total cobrado (COP)", sum.total],
      ...(share !== null ? [[`Participación ${pct}% sobre productos (COP)`, share]] : []),
      [], ["Día", "Ventas (COP)"], ...sum.days.map(([d, v]) => [d, v]),
      [], ["Producto · color · talla", "Unidades"], ...sum.perVariant.map((v) => [v.label, v.units]),
      [], ["Medio de pago", "Total (COP)"], ...sum.perMethod,
    ]);
  };

  return (
    <>
      {error && <p className={`${s.warnText}`} role="alert">{error}</p>}
      {!rows ? <p className={s.note}>{busy ? "Cargando…" : ""}</p> : !sum || !rows.length ? <Empty>Todavía no hay pedidos pagados.</Empty> : (
        <>
          <div className={s.kpis4}>
            <Stat label="Total cobrado" value={COP(sum.total)} sub={`${COP(sum.subtotal)} en productos + ${COP(sum.shipping)} de envío`} />
            <Stat label="Pedidos pagados" value={sum.orders.toLocaleString("es-CO")} sub={sum.returned ? `${sum.returned} devuelto(s) no cuentan` : "sin devoluciones"} delay={0.05} />
            <Stat label="Unidades vendidas" value={sum.units.toLocaleString("es-CO")} delay={0.1} />
            <Stat label="Ticket promedio" value={COP(sum.orders ? sum.total / sum.orders : 0)} delay={0.15} />
          </div>

          <div className={s.grid}>
            <Card title="Ventas por día" sub="Total cobrado, hora Colombia (últimos 30 días con ventas)" className={s.span12}
              action={<div className={s.cardActions}>
                <button className={s.ghostBtn} onClick={load} disabled={busy}>{busy ? "Actualizando…" : "↻ Actualizar"}</button>
                <button className={s.ghostBtn} onClick={exportSummary}>⤓ Resumen CSV</button>
              </div>}>
              <Columns values={sum.days.map(([, v]) => v)} labels={sum.days.map(([d]) => d.slice(5))} format={(n) => COP(n)} />
            </Card>

            <Card title="Por producto, color y talla" sub="Unidades vendidas" className={s.span6} delay={0.05}>
              <HBars rows={sum.perVariant.slice(0, 10).map((v) => ({ label: v.label, value: v.units }))} />
            </Card>

            <Card title="Por medio de pago" sub="Total cobrado" className={s.span6} delay={0.1}>
              <HBars rows={sum.perMethod.map(([label, value]) => ({ label, value }))} format={(n) => "$" + compact(n)} />
            </Card>

            <Card title="Ciudades" sub="Pedidos por ciudad de envío" className={s.span6} delay={0.15}>
              {sum.perCity.length ? <HBars rows={sum.perCity.map(([label, value]) => ({ label, value }))} /> : <p className={s.note}>Sin ciudades registradas.</p>}
            </Card>

            <Card title="Para liquidar la participación" sub="Se calcula sobre el valor de los productos (sin envío) de los pedidos pagados" className={s.span6} delay={0.2}>
              <div className={s.inlineForm}>
                <input type="number" min={0} max={100} step="0.5" placeholder="% de participación" value={pct} onChange={(e) => savePct(e.target.value)} aria-label="Porcentaje de participación" />
              </div>
              <p className={s.note} style={{ marginTop: 12 }}>
                {share === null ? "Escribe el porcentaje acordado con One True para ver el valor." : <>Sobre <b>{COP(sum.subtotal)}</b> en productos, el {pct}% es <b>{COP(share)}</b>.</>}
              </p>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
