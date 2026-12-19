/** Pagos con PayPal (simulado): intento en USD, captura en el servidor, webhook verificado y conciliación. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  alertasDesde, api, capturarPayPal, crearPedido, dispararCron, esperar, iniciarPago, iniciarPayPal, limpiarSimuladores,
  paypalAprueba, paypalCambiaCaptura, paypalOrden, pool, productoDePrueba, registro, sql, stock, webhookPayPal,
} from "./ayudas";
import { SECRETS } from "./entorno";

// Envío nacional: 15 USD (en pesos son 15.000)
beforeAll(() => sql("update onetrue.shipping_methods set price_usd_cents = 1500 where code = 'nacional'"));
// Este archivo prueba el flujo sin tarifa de pago (la tarifa la cubre tarifa.test.ts)
beforeAll(() => sql("update onetrue.payment_fees set active = false"));
afterAll(async () => { await sql("update onetrue.payment_fees set active = true"); await pool.end(); });
beforeEach(() => limpiarSimuladores());

/** Pedido de 2 camisetas a 30 USD + envío 15 USD = 75 USD */
async function pedidoUsd(opciones: { stock?: number; usd?: number | null; qty?: number } = {}) {
  const sku = await productoDePrueba({ stock: opciones.stock ?? 5, usd: opciones.usd === undefined ? 3000 : opciones.usd });
  const r = await crearPedido([{ sku, qty: opciones.qty ?? 2 }]);
  expect(r.status).toBe(201);
  return { sku, orden: r.data };
}

/** Intento + aprobación del comprador en PayPal. Devuelve el id de la orden de PayPal. */
async function aprobado(orderId: string, resultado = "COMPLETED", valor?: string) {
  const p = await iniciarPayPal(orderId);
  expect(p.status).toBe(200);
  await paypalAprueba(p.data.id, resultado, valor);
  return p.data.id as string;
}

const estado = async (id: string) => (await api(`/api/orders/${id}`)).data.status;
const capturaDe = async (ppId: string) => (await paypalOrden(ppId)).purchase_units[0].payments.captures[0].id as string;
const eventoCaptura = (tipo: string, resource: Record<string, unknown>) => ({
  id: `WH-${Date.now()}`, event_type: tipo, resource_type: "capture", resource,
});

describe("catálogo e inicio", () => {
  it("el catálogo trae el client id del botón y los precios en USD", async () => {
    const sku = await productoDePrueba({ usd: 3000 });
    // El catálogo tiene caché de 10 s: esperar a que aparezca el producto recién creado
    const data = await esperar(async () => {
      const d = (await api("/api/shop/catalog")).data;
      return d.products.some((p: any) => p.variants.some((x: any) => x.sku === sku)) && d;
    }, 15000);
    const r = { data };
    expect(r.data.paypal).toEqual({ clientId: SECRETS.PAYPAL_CLIENT_ID });
    const v = r.data.products.flatMap((p: any) => p.variants).find((x: any) => x.sku === sku);
    expect(v.price_usd_cents).toBe(3000);
    expect(r.data.shipping.find((m: any) => m.code === "nacional").price_usd_cents).toBe(1500);
  }, 20000);

  it("congela el monto en USD y crea la orden de PayPal sin pedir otra dirección", async () => {
    const { orden } = await pedidoUsd();
    const p = await iniciarPayPal(orden.id);
    expect(p.status).toBe(200);
    expect(p.data).toMatchObject({ reference: `${orden.number}-1`, amountMinor: 7500, currency: "USD" });

    const pp = await paypalOrden(p.data.id);
    const pu = pp.body.purchase_units[0];
    expect(pu.custom_id).toBe(p.data.reference);
    expect(pu.amount).toMatchObject({ currency_code: "USD", value: "75.00" });
    expect(pu.amount.breakdown).toEqual({ item_total: { currency_code: "USD", value: "60.00" }, shipping: { currency_code: "USD", value: "15.00" } });
    expect(pp.body.application_context.shipping_preference).toBe("NO_SHIPPING");

    const [ref] = await sql("select provider, currency, amount_minor, provider_order from onetrue.payment_refs where reference = $1", [p.data.reference]);
    expect(ref).toEqual({ provider: "paypal", currency: "USD", amount_minor: "7500", provider_order: p.data.id });
  });

  it("Wompi y PayPal comparten la numeración de intentos", async () => {
    const { orden } = await pedidoUsd();
    expect((await iniciarPago(orden.id)).data.reference).toBe(`${orden.number}-1`);
    expect((await iniciarPayPal(orden.id)).data.reference).toBe(`${orden.number}-2`);
  });

  it("sin precio en USD no se puede pagar con PayPal (409) y no se crea intento", async () => {
    const { orden } = await pedidoUsd({ usd: null });
    const p = await iniciarPayPal(orden.id);
    expect(p.status).toBe(409);
    expect(p.data.error).toBe("usd_unavailable");
    expect(await sql("select 1 from onetrue.payment_refs where order_id = $1", [orden.id])).toHaveLength(0);
  });

  it("desde otro sitio → 403", async () => {
    const { orden } = await pedidoUsd();
    const r = await api(`/api/orders/${orden.id}/paypal`, { method: "POST", body: "{}", headers: { origin: "https://otro-sitio.com" } });
    expect(r.status).toBe(403);
  });
});

describe("captura", () => {
  it("aprobado: pedido pagado, stock descontado una vez, correos, y capturar otra vez no cobra doble", async () => {
    const { sku, orden } = await pedidoUsd();
    const ppId = await aprobado(orden.id);

    const c = await capturarPayPal(orden.id, ppId);
    expect(c.status).toBe(200);
    expect(c.data.status).toBe("paid");
    expect(await stock(sku)).toBe(3);

    const [pago] = await sql("select provider, method, status, currency, amount_minor from onetrue.payments where order_id = $1", [orden.id]);
    expect(pago).toEqual({ provider: "paypal", method: "paypal", status: "approved", currency: "USD", amount_minor: "7500" });

    const { correos } = await esperar(async () => { const g = await registro(); return g.correos.length >= 2 && g; });
    const destinos = correos.map((x) => [].concat(x.to).join(","));
    expect(destinos.some((d) => d.includes("@example.com"))).toBe(true);
    expect(destinos).toContain("ventas@ci.test");

    // El navegador repite el paso (doble clic, recarga): PayPal no captura dos veces y nada cambia
    const otra = await capturarPayPal(orden.id, ppId);
    expect(otra.data.status).toBe("paid");
    expect((await paypalOrden(ppId)).capturas).toBe(1);
    expect(await stock(sku)).toBe(3);
    expect(await sql("select 1 from onetrue.payments where order_id = $1", [orden.id])).toHaveLength(1);
  });

  it("sin aprobar en PayPal → 422 y el pedido sigue pendiente", async () => {
    const { orden } = await pedidoUsd();
    const p = await iniciarPayPal(orden.id);
    const c = await capturarPayPal(orden.id, p.data.id);
    expect(c.status).toBe(422);
    expect(await estado(orden.id)).toBe("pending");
  });

  it("id de PayPal mal formado → 422", async () => {
    const { orden } = await pedidoUsd();
    expect((await capturarPayPal(orden.id, "../../v1/otra-cosa")).status).toBe(422);
  });

  it("la orden de PayPal de otro pedido no paga este; la conciliación la aplica al pedido correcto", async () => {
    const a = await pedidoUsd();
    const b = await pedidoUsd();
    const ppA = await aprobado(a.orden.id);

    const c = await capturarPayPal(b.orden.id, ppA);
    expect(c.status).toBe(404);
    expect(await estado(b.orden.id)).toBe("pending");

    // Se capturó en PayPal pero no quedó registrado: el cron lo encuentra
    await sql("update onetrue.payment_refs set created_at = now() - interval '10 minutes' where order_id = $1", [a.orden.id]);
    await dispararCron();
    expect(await esperar(async () => (await estado(a.orden.id)) === "paid", 10_000)).toBe(true);
    expect(await estado(b.orden.id)).toBe("pending");
  });

  it("tarjeta rechazada dentro de PayPal → 402 con restart y el pedido sigue pendiente", async () => {
    const { orden } = await pedidoUsd();
    const ppId = await aprobado(orden.id, "INSTRUMENT_DECLINED");
    const c = await capturarPayPal(orden.id, ppId);
    expect(c.status).toBe(402);
    expect(c.data).toEqual({ error: "declined", restart: true });
    expect(await estado(orden.id)).toBe("pending");
  });

  it("captura rechazada: no paga; un intento nuevo sí", async () => {
    const { orden } = await pedidoUsd();
    const malo = await aprobado(orden.id, "DECLINED");
    const c = await capturarPayPal(orden.id, malo);
    expect(c.status).toBe(200);
    expect(c.data.status).toBe("pending");

    const bueno = await aprobado(orden.id);
    expect((await capturarPayPal(orden.id, bueno)).data.status).toBe("paid");
  });

  it("monto capturado distinto al congelado → revisión y alerta", async () => {
    const desde = new Date();
    const { orden } = await pedidoUsd();
    const ppId = await aprobado(orden.id, "COMPLETED", "1.00");
    await capturarPayPal(orden.id, ppId);
    const [o] = await sql("select needs_review, review_reason, status from onetrue.orders where id = $1", [orden.id]);
    expect(o).toEqual({ needs_review: true, review_reason: "amount", status: "pending" });
    expect((await alertasDesde(desde)).map((a) => a.code)).toContain("payment.amount_mismatch");
  });
});

describe("webhook de PayPal", () => {
  it("firma que PayPal no reconoce → 401 y alerta", async () => {
    const desde = new Date();
    const r = await webhookPayPal(eventoCaptura("PAYMENT.CAPTURE.COMPLETED", { id: "CAPCI0000000001" }), "firma-falsa");
    expect(r.status).toBe(401);
    expect((await alertasDesde(desde)).map((a) => a.code)).toContain("webhook.paypal_bad_signature");
  });

  it("COMPLETED repetido no duplica nada", async () => {
    const { sku, orden } = await pedidoUsd();
    const ppId = await aprobado(orden.id);
    await capturarPayPal(orden.id, ppId);
    const cap = await capturaDe(ppId);
    for (let i = 0; i < 3; i++) expect((await webhookPayPal(eventoCaptura("PAYMENT.CAPTURE.COMPLETED", { id: cap }))).status).toBe(200);
    expect(await sql("select 1 from onetrue.payments where order_id = $1", [orden.id])).toHaveLength(1);
    expect(await stock(sku)).toBe(3);
  });

  it("no le cree al cuerpo: un evento con monto inventado aplica lo que dice la API de PayPal", async () => {
    const { orden } = await pedidoUsd();
    const ppId = await aprobado(orden.id);
    await capturarPayPal(orden.id, ppId);
    const cap = await capturaDe(ppId);
    await webhookPayPal(eventoCaptura("PAYMENT.CAPTURE.COMPLETED", { id: cap, amount: { value: "0.01", currency_code: "USD" }, status: "COMPLETED" }));
    const [o] = await sql("select needs_review, status from onetrue.orders where id = $1", [orden.id]);
    expect(o).toEqual({ needs_review: false, status: "paid" });
  });

  it("devolución total (REFUNDED) de un pedido sin despachar → devuelto y stock de vuelta", async () => {
    const desde = new Date();
    const { sku, orden } = await pedidoUsd();
    const ppId = await aprobado(orden.id);
    await capturarPayPal(orden.id, ppId);
    const cap = await capturaDe(ppId);
    expect(await stock(sku)).toBe(3);

    await paypalCambiaCaptura(cap, "REFUNDED");
    // En las devoluciones el recurso es el reembolso; la captura viene en el enlace "up"
    const r = await webhookPayPal(eventoCaptura("PAYMENT.CAPTURE.REFUNDED", {
      id: "REFCI0000000001", status: "COMPLETED",
      links: [{ rel: "up", href: `https://api.sandbox.paypal.com/v2/payments/captures/${cap}` }],
    }));
    expect(r.status).toBe(200);
    expect(await estado(orden.id)).toBe("refunded");
    expect(await stock(sku)).toBe(5);
    expect((await alertasDesde(desde)).map((a) => a.code)).toContain("payment.refunded");
  });

  it("contracargo (REVERSED) → el pedido queda pagado pero en revisión, sin devolver stock solo", async () => {
    const desde = new Date();
    const { sku, orden } = await pedidoUsd();
    const ppId = await aprobado(orden.id);
    await capturarPayPal(orden.id, ppId);
    const cap = await capturaDe(ppId);
    await webhookPayPal(eventoCaptura("PAYMENT.CAPTURE.REVERSED", {
      id: "REFCI0000000002", links: [{ rel: "up", href: `https://api.sandbox.paypal.com/v2/payments/captures/${cap}` }],
    }));
    const [o] = await sql("select status, needs_review, review_reason from onetrue.orders where id = $1", [orden.id]);
    expect(o).toEqual({ status: "paid", needs_review: true, review_reason: "chargeback" });
    expect(await stock(sku)).toBe(3);
    expect((await alertasDesde(desde)).map((a) => a.code)).toContain("payment.chargeback");
  });

  it("eventos que no son de capturas se ignoran con 200", async () => {
    const r = await webhookPayPal({ id: "WH-x", event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: "PPCI0000009999" } });
    expect(r.status).toBe(200);
    expect(r.data.ignored).toBe("event");
  });
});

describe("conciliación", () => {
  it("el comprador aprobó y cerró la página antes de capturar: el cron captura y aplica", async () => {
    const desde = new Date();
    const { sku, orden } = await pedidoUsd();
    const ppId = await aprobado(orden.id);
    await sql("update onetrue.payment_refs set created_at = now() - interval '10 minutes' where order_id = $1", [orden.id]);
    await dispararCron();
    expect(await esperar(async () => (await estado(orden.id)) === "paid", 10_000)).toBe(true);
    expect((await paypalOrden(ppId)).capturas).toBe(1);
    expect(await stock(sku)).toBe(3);
    expect((await alertasDesde(desde)).map((a) => a.code)).toContain("payment.reconciled");
  });

  it("una orden de PayPal sin aprobar no se toca", async () => {
    const { orden } = await pedidoUsd();
    const p = await iniciarPayPal(orden.id);
    await sql("update onetrue.payment_refs set created_at = now() - interval '10 minutes' where order_id = $1", [orden.id]);
    await dispararCron();
    expect((await paypalOrden(p.data.id)).capturas).toBe(0);
    expect(await estado(orden.id)).toBe("pending");
  });
});
