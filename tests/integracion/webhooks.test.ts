/** Webhooks firmados: Wompi (checksum SHA256) y Resend (Svix HMAC). */
import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  alertasDesde, api, crearPedido, enviarWebhook, esperar, eventoWompi, iniciarPago, limpiarSimuladores, pool,
  productoDePrueba, registro, sql, stock, transaccion,
} from "./ayudas";
import { SECRETS } from "./entorno";

afterAll(() => pool.end());
beforeEach(() => limpiarSimuladores());

async function intentoDePago(stockInicial = 5) {
  const sku = await productoDePrueba({ stock: stockInicial });
  const o = await crearPedido([{ sku, qty: 1 }]);
  const p = await iniciarPago(o.data.id);
  return { sku, orden: o.data, ref: p.data.reference as string, centavos: p.data.amountInCents as number };
}

describe("webhook de Wompi", () => {
  it("evento válido: pedido pagado y stock descontado", async () => {
    const { sku, orden, ref, centavos } = await intentoDePago();
    const r = await enviarWebhook(eventoWompi(transaccion(ref, centavos)));
    expect(r.status).toBe(200);
    expect(r.data.ok).toBe(true);
    expect((await api(`/api/orders/${orden.id}`)).data.status).toBe("paid");
    expect(await stock(sku)).toBe(4);
  });

  it("el mismo evento repetido no duplica el pago ni descuenta dos veces", async () => {
    const { sku, orden, ref, centavos } = await intentoDePago();
    const ev = eventoWompi(transaccion(ref, centavos));
    for (let i = 0; i < 3; i++) expect((await enviarWebhook(ev)).status).toBe(200);
    const pagos = await sql("select 1 from onetrue.payments where order_id = $1", [orden.id]);
    expect(pagos).toHaveLength(1);
    expect(await stock(sku)).toBe(4);
    // Un solo correo de confirmación aunque el aviso llegue tres veces
    const { correos } = await esperar(async () => { const g = await registro(); return g.correos.length >= 2 && g; });
    expect(correos.filter((c) => [].concat(c.to).join().includes("@example.com"))).toHaveLength(1);
  });

  it("firma falsa: 401, el pedido no cambia y se alerta a Telegram", async () => {
    const desde = new Date();
    const { orden, ref, centavos } = await intentoDePago();
    const r = await enviarWebhook(eventoWompi(transaccion(ref, centavos), { secreto: "secreto-equivocado" }));
    expect(r.status).toBe(401);
    expect((await api(`/api/orders/${orden.id}`)).data.status).toBe("pending");
    expect((await alertasDesde(desde)).map((a) => a.code)).toContain("webhook.bad_signature");
    const { alertas } = await esperar(async () => { const g = await registro(); return g.alertas.length > 0 && g; });
    expect(JSON.stringify(alertas)).toMatch(/firma|signature/i);
  });

  it("evento manipulado después de firmado (otro monto) → 401", async () => {
    const { ref, centavos } = await intentoDePago();
    const ev = eventoWompi(transaccion(ref, centavos));
    ev.data.transaction.amount_in_cents = 100;
    expect((await enviarWebhook(ev)).status).toBe(401);
  });

  it("referencia que no es nuestra: 200 sin tocar nada (Wompi deja de insistir)", async () => {
    const r = await enviarWebhook(eventoWompi(transaccion(`OTRA-${randomUUID().slice(0, 6)}-1`, 100000)));
    expect(r.status).toBe(200);
  });

  it("evento de producción en el entorno de pruebas: se ignora", async () => {
    const { orden, ref, centavos } = await intentoDePago();
    const r = await enviarWebhook(eventoWompi(transaccion(ref, centavos), { environment: "prod" }));
    expect(r.data.ignored).toBe("environment");
    expect((await api(`/api/orders/${orden.id}`)).data.status).toBe("pending");
  });

  it("monto distinto al total (firmado por Wompi): pedido en revisión", async () => {
    const { orden, ref } = await intentoDePago();
    expect((await enviarWebhook(eventoWompi(transaccion(ref, 500)))).status).toBe(200);
    const [o] = await sql<{ needs_review: boolean; review_reason: string }>("select needs_review, review_reason from onetrue.orders where id = $1", [orden.id]);
    expect(o).toEqual({ needs_review: true, review_reason: "amount" });
  });

  it("anulación (VOIDED) de un pedido sin despachar: devuelto y stock de vuelta", async () => {
    const { sku, orden, ref, centavos } = await intentoDePago();
    const tx = transaccion(ref, centavos);
    await enviarWebhook(eventoWompi(tx));
    expect(await stock(sku)).toBe(4);
    await enviarWebhook(eventoWompi({ ...tx, status: "VOIDED" }));
    expect((await api(`/api/orders/${orden.id}`)).data.status).toBe("refunded");
    expect(await stock(sku)).toBe(5);
  });

  it("JSON roto → 400; GET → 405", async () => {
    expect((await api("/api/wompi/webhook", { method: "POST", body: "{roto" })).status).toBe(400);
    expect((await api("/api/wompi/webhook")).status).toBe(405);
  });
});

describe("webhook de Resend (Svix)", () => {
  function firmar(body: string, opciones: { ts?: number; secreto?: string } = {}) {
    const id = `msg_${randomUUID()}`;
    const ts = String(opciones.ts ?? Math.floor(Date.now() / 1000));
    const clave = Buffer.from((opciones.secreto ?? SECRETS.RESEND_WEBHOOK_SECRET).replace(/^whsec_/, ""), "base64");
    const firma = createHmac("sha256", clave).update(`${id}.${ts}.${body}`).digest("base64");
    return { "svix-id": id, "svix-timestamp": ts, "svix-signature": `v1,${firma}` };
  }
  const body = JSON.stringify({ type: "email.delivered", created_at: new Date().toISOString(), data: { email_id: `re_${randomUUID()}` } });

  it("firma válida → 200", async () => {
    expect((await api("/api/resend/webhook", { method: "POST", body, headers: firmar(body) })).status).toBe(200);
  });

  it("firma con otro secreto → 401", async () => {
    const h = firmar(body, { secreto: "whsec_" + Buffer.from("otro").toString("base64") });
    expect((await api("/api/resend/webhook", { method: "POST", body, headers: h })).status).toBe(401);
  });

  it("firma vieja (más de 5 minutos) → 401", async () => {
    const h = firmar(body, { ts: Math.floor(Date.now() / 1000) - 600 });
    expect((await api("/api/resend/webhook", { method: "POST", body, headers: h })).status).toBe(401);
  });
});
