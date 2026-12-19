/** Pagos con Wompi (simulado): firma de integridad, verificación de la transacción, correos y reintentos. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  alertasDesde, api, crearPedido, dispararCron, esperar, iniciarPago, limpiarSimuladores, pool, productoDePrueba,
  registro, sha256, sql, stock, transaccion, wompiTiene,
} from "./ayudas";
import { SECRETS } from "./entorno";

// Este archivo prueba el flujo sin tarifa de pago (la tarifa la cubre tarifa.test.ts)
beforeAll(() => sql("update onetrue.payment_fees set active = false"));
afterAll(async () => { await sql("update onetrue.payment_fees set active = true"); await pool.end(); });
beforeEach(() => limpiarSimuladores());

async function pedidoListo(opciones: { stock?: number; precio?: number } = {}) {
  const sku = await productoDePrueba({ stock: opciones.stock ?? 5, precio: opciones.precio ?? 100000 });
  const r = await crearPedido([{ sku, qty: 1 }]);
  expect(r.status).toBe(201);
  return { sku, orden: r.data };
}

describe("iniciar pago", () => {
  it("firma de integridad = SHA256(referencia + centavos + moneda + expiración + secreto)", async () => {
    const { orden } = await pedidoListo();
    const p = await iniciarPago(orden.id);
    expect(p.status).toBe(200);
    expect(p.data.publicKey).toBe(SECRETS.WOMPI_PUBLIC_KEY);
    expect(p.data.amountInCents).toBe(orden.total_cop * 100);
    expect(p.data.currency).toBe("COP");
    expect(p.data.reference).toBe(`${orden.number}-1`);
    const esperada = sha256(`${p.data.reference}${p.data.amountInCents}${p.data.currency}${p.data.expirationTime}${SECRETS.WOMPI_INTEGRITY_SECRET}`);
    expect(p.data.signature.integrity).toBe(esperada);
    // La expiración del Widget es la de la reserva
    expect(new Date(p.data.expirationTime).getTime()).toBe(new Date(orden.expires_at).getTime());
  });

  it("cada intento tiene una referencia nueva", async () => {
    const { orden } = await pedidoListo();
    const a = await iniciarPago(orden.id);
    const b = await iniciarPago(orden.id);
    expect(a.data.reference).not.toBe(b.data.reference);
    expect(b.data.reference).toBe(`${orden.number}-2`);
  });

  it("pago desde otro sitio → 403", async () => {
    const { orden } = await pedidoListo();
    const r = await api(`/api/orders/${orden.id}/pay`, { method: "POST", headers: { origin: "https://otro-sitio.com" } });
    expect(r.status).toBe(403);
  });
});

describe("resultado del pago (?tx=)", () => {
  it("aprobado: pedido pagado, stock descontado, correo al cliente y aviso de venta", async () => {
    const { sku, orden } = await pedidoListo({ stock: 5 });
    const p = await iniciarPago(orden.id);
    const tx = transaccion(p.data.reference, p.data.amountInCents);
    await wompiTiene(tx);

    const r = await api(`/api/orders/${orden.id}?tx=${tx.id}`);
    expect(r.status).toBe(200);
    expect(r.data.status).toBe("paid");
    expect(r.data.alerts).toEqual([]);
    expect(await stock(sku)).toBe(4);

    const { correos } = await esperar(async () => {
      const reg = await registro();
      return reg.correos.length >= 2 && reg;
    });
    const destinos = correos.map((c) => [].concat(c.to).join(","));
    expect(destinos.some((d) => d.includes("@example.com"))).toBe(true);
    expect(destinos).toContain("ventas@ci.test");

    // Pagar otra vez un pedido ya pagado
    const otra = await iniciarPago(orden.id);
    expect(otra.status).toBe(409);
    expect(otra.data.error).toBe("already_paid");
  });

  it("no se le cree al navegador: una transacción de otro pedido no lo paga", async () => {
    const a = await pedidoListo();
    const b = await pedidoListo();
    const pa = await iniciarPago(a.orden.id);
    const tx = transaccion(pa.data.reference, pa.data.amountInCents);
    await wompiTiene(tx);
    const r = await api(`/api/orders/${b.orden.id}?tx=${tx.id}`);
    expect(r.data.status).toBe("pending");
    // Ni una transacción que Wompi no conoce
    expect((await api(`/api/orders/${b.orden.id}?tx=ci-no-existe`)).data.status).toBe("pending");
  });

  it("rechazado: el pedido sigue reservado y se puede reintentar con otra referencia", async () => {
    const { sku, orden } = await pedidoListo({ stock: 5 });
    const p1 = await iniciarPago(orden.id);
    const rechazo = transaccion(p1.data.reference, p1.data.amountInCents, "DECLINED");
    await wompiTiene(rechazo);
    const r1 = await api(`/api/orders/${orden.id}?tx=${rechazo.id}`);
    expect(r1.data.status).toBe("pending");
    expect(r1.data.payment.status).toBe("declined");
    expect(await stock(sku)).toBe(5);

    const p2 = await iniciarPago(orden.id);
    expect(p2.status).toBe(200);
    const ok = transaccion(p2.data.reference, p2.data.amountInCents);
    await wompiTiene(ok);
    expect((await api(`/api/orders/${orden.id}?tx=${ok.id}`)).data.status).toBe("paid");
    expect(await stock(sku)).toBe(4);
  });

  it("PSE pendiente: la reserva no vence mientras Wompi diga PENDING", async () => {
    const { orden } = await pedidoListo();
    const p = await iniciarPago(orden.id);
    const pend = transaccion(p.data.reference, p.data.amountInCents, "PENDING", { payment_method_type: "PSE" });
    await wompiTiene(pend);
    await api(`/api/orders/${orden.id}?tx=${pend.id}`);
    await sql("update onetrue.orders set expires_at = now() - interval '1 minute' where id = $1", [orden.id]);
    await sql("select public.checkout_expire_orders()");
    expect((await api(`/api/orders/${orden.id}`)).data.status).toBe("pending");

    // El banco aprueba después
    await wompiTiene({ ...pend, status: "APPROVED" });
    const r = await api(`/api/orders/${orden.id}?tx=${pend.id}`);
    expect(r.data.status).toBe("paid");
  });

  it("monto distinto al total: pedido en revisión y alerta", async () => {
    const desde = new Date();
    const { orden } = await pedidoListo();
    const p = await iniciarPago(orden.id);
    const tx = transaccion(p.data.reference, 100);
    await wompiTiene(tx);
    const r = await api(`/api/orders/${orden.id}?tx=${tx.id}`);
    expect(r.data.alerts).toContain("payment.amount_mismatch");
    const [o] = await sql<{ needs_review: boolean; review_reason: string }>("select needs_review, review_reason from onetrue.orders where id = $1", [orden.id]);
    expect(o).toEqual({ needs_review: true, review_reason: "amount" });
    const codigos = (await alertasDesde(desde)).map((a) => a.code);
    expect(codigos).toContain("payment.amount_mismatch");
  });
});

describe("conciliación (webhook perdido)", () => {
  it("el cron encuentra en Wompi un pago que nunca llegó por webhook", async () => {
    const desde = new Date();
    const { orden } = await pedidoListo();
    const p = await iniciarPago(orden.id);
    await wompiTiene(transaccion(p.data.reference, p.data.amountInCents));
    // La conciliación mira intentos de más de 5 minutos
    await sql("update onetrue.payment_refs set created_at = now() - interval '10 minutes' where reference = $1", [p.data.reference]);

    await dispararCron();
    const pagado = await esperar(async () => (await api(`/api/orders/${orden.id}`)).data.status === "paid", 10_000);
    expect(pagado).toBe(true);
    const codigos = (await alertasDesde(desde)).map((a) => a.code);
    expect(codigos).toContain("payment.reconciled");
  });
});
