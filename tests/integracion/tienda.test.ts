/** Tienda: catálogo, pedidos y reglas que decide el servidor (precio, stock, preventa, idempotencia). */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { api, comprador, crearPedido, envio, iniciarPago, ipNueva, pool, productoDePrueba, sql, stock } from "./ayudas";
import { WORKER } from "./entorno";

afterAll(() => pool.end());

describe("catálogo", () => {
  it("lista los productos con precio por talla y métodos de envío", async () => {
    const r = await api("/api/shop/catalog");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toMatch(/max-age=\d+/);
    const camiseta = r.data.products.find((p: any) => p.code === "CT2A2026");
    expect(camiseta).toBeTruthy();
    expect(camiseta.variants.length).toBeGreaterThan(0);
    expect(camiseta.variants[0].price_cop).toBeGreaterThan(0);
  });

  it("rechaza métodos que no son GET", async () => {
    expect((await api("/api/shop/catalog", { method: "POST", body: "{}" })).status).toBe(405);
  });
});

describe("crear pedido", () => {
  it("el precio y el envío los pone el servidor, no el navegador", async () => {
    const sku = await productoDePrueba({ precio: 120000 });
    const r = await crearPedido([{ sku, qty: 2 }], { extra: { total_cop: 1, price_cop: 1, shipping_cop: 0 } });
    expect(r.status).toBe(201);
    expect(r.data.status).toBe("pending");
    expect(r.data.subtotal_cop).toBe(240000);
    expect(r.data.shipping_cop).toBe(15000);
    expect(r.data.total_cop).toBe(255000);
  });

  it("reserva stock mientras el pedido está pendiente y no lo descuenta hasta el pago", async () => {
    const sku = await productoDePrueba({ stock: 3 });
    const r = await crearPedido([{ sku, qty: 3 }]);
    expect(r.status).toBe(201);
    expect(await stock(sku)).toBe(3);
    // Las 3 quedaron reservadas: no cabe otra
    const otro = await crearPedido([{ sku, qty: 1 }]);
    expect(otro.status).toBe(409);
    expect(otro.data.error).toBe("out_of_stock");
  });

  it("última unidad pedida al tiempo: solo un pedido la obtiene", async () => {
    const sku = await productoDePrueba({ stock: 1 });
    const intentos = await Promise.all(Array.from({ length: 8 }, () => crearPedido([{ sku, qty: 1 }])));
    const estados = intentos.map((r) => r.status).sort();
    expect(estados.filter((s) => s === 201)).toHaveLength(1);
    expect(estados.filter((s) => s === 409)).toHaveLength(7);
  });

  it("preventa llena: error claro y sin pedido", async () => {
    const sku = await productoDePrueba({ preventa: 2 });
    const antes = await sql<{ n: string }>("select count(*) n from onetrue.orders");
    const r = await crearPedido([{ sku, qty: 3 }]);
    expect(r.status).toBe(409);
    expect(r.data).toEqual({ error: "preorder_full", detail: sku });
    const despues = await sql<{ n: string }>("select count(*) n from onetrue.orders");
    expect(despues[0].n).toBe(antes[0].n);
    // Dentro del cupo sí
    expect((await crearPedido([{ sku, qty: 2 }])).status).toBe(201);
    expect((await crearPedido([{ sku, qty: 1 }])).data.error).toBe("preorder_full");
  });

  it("la misma Idempotency-Key devuelve el mismo pedido (reintento de red)", async () => {
    const sku = await productoDePrueba();
    const idem = randomUUID();
    const ip = ipNueva();
    const a = await crearPedido([{ sku, qty: 1 }], { idem, ip });
    const b = await crearPedido([{ sku, qty: 1 }], { idem, ip });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.data.id).toBe(a.data.id);
    expect(b.data.replayed).toBe(true);
    expect((await crearPedido([{ sku, qty: 1 }], { idem: "no-es-uuid" })).status).toBe(422);
  });

  it("valida comprador, consentimiento, sku y dirección", async () => {
    const sku = await productoDePrueba();
    const pedir = (extra: Record<string, unknown>) =>
      api("/api/shop/orders", { method: "POST", body: JSON.stringify({ items: [{ sku, qty: 1 }], buyer: comprador(), shipping: envio, ...extra }) });

    expect((await pedir({ buyer: comprador({ phone: "123" }) })).data).toEqual({ error: "buyer", field: "phone" });
    expect((await pedir({ buyer: comprador({ consent: false }) })).data.error).toBe("consent");
    expect((await pedir({ buyer: comprador({ name: "Solo" }) })).data.error).toBe("buyer");
    expect((await pedir({ items: [{ sku: "NO-EXISTE-X", qty: 1 }] })).data.error).toBe("sku");
    expect((await pedir({ items: [] })).data.error).toBe("items");
    expect((await pedir({ shipping: { ...envio, address: "x" } })).data.error).toBe("address");
    expect((await pedir({ shipping: { ...envio, method: "teletransporte" } })).data.error).toBe("shipping");
  });

  it("bloquea pedidos de otro sitio, sin JSON o con el campo trampa para bots", async () => {
    const sku = await productoDePrueba();
    const body = JSON.stringify({ items: [{ sku, qty: 1 }], buyer: comprador(), shipping: envio });
    expect((await api("/api/shop/orders", { method: "POST", body, headers: { origin: "https://otro-sitio.com" } })).status).toBe(403);
    expect((await api("/api/shop/orders", { method: "POST", body, headers: { origin: WORKER } })).status).toBe(201);
    expect((await api("/api/shop/orders", { method: "POST", body, headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await api("/api/shop/orders", { method: "POST", body: "{no json" })).status).toBe(400);
    const bot = JSON.stringify({ items: [{ sku, qty: 1 }], buyer: comprador(), shipping: envio, website: "spam.com" });
    expect((await api("/api/shop/orders", { method: "POST", body: bot })).status).toBe(400);
  });

  it("límite de pedidos pendientes por IP en la base", async () => {
    const sku = await productoDePrueba({ stock: 50 });
    const ip = ipNueva();
    const estados: number[] = [];
    for (let i = 0; i < 6; i++) estados.push((await crearPedido([{ sku, qty: 1 }], { ip })).status);
    expect(estados.slice(0, 5)).toEqual([201, 201, 201, 201, 201]);
    expect(estados[5]).toBe(429);
  });
});

describe("reserva vencida", () => {
  it("al vencer no se puede pagar y el stock vuelve a estar disponible", async () => {
    const sku = await productoDePrueba({ stock: 1 });
    const r = await crearPedido([{ sku, qty: 1 }]);
    expect(r.status).toBe(201);
    await sql("update onetrue.orders set expires_at = now() - interval '1 minute' where id = $1", [r.data.id]);

    const pago = await iniciarPago(r.data.id);
    expect(pago.status).toBe(410);
    expect(pago.data.error).toBe("expired");
    expect((await api(`/api/orders/${r.data.id}`)).data.status).toBe("expired");

    await sql("select public.checkout_expire_orders()");
    expect((await crearPedido([{ sku, qty: 1 }])).status).toBe(201);
  });
});

describe("consultar pedido", () => {
  it("no expone datos del comprador", async () => {
    const sku = await productoDePrueba();
    const r = await crearPedido([{ sku, qty: 1 }]);
    const o = await api(`/api/orders/${r.data.id}`);
    expect(o.status).toBe(200);
    const texto = JSON.stringify(o.data);
    expect(texto).not.toContain("@example.com");
    expect(texto).not.toContain("1020304050");
    expect(texto).not.toContain("Calle 10");
  });

  it("id inexistente o mal formado → 404", async () => {
    expect((await api(`/api/orders/${randomUUID()}`)).status).toBe(404);
    expect((await api("/api/orders/123")).status).toBe(404);
  });
});
