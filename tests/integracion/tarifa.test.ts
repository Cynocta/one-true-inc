/** Tarifa de pago a cargo del comprador (0018): Wompi y PayPal cobran total + tarifa, y se muestra antes de pagar. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { feeGross, type PaymentFee } from "../../src/features/shop/lib/fees";
import {
  api, capturarPayPal, crearPedido, esperar, iniciarPago, iniciarPayPal, limpiarSimuladores, paypalAprueba, paypalOrden, pool,
  productoDePrueba, sha256, sql, transaccion, wompiTiene,
} from "./ayudas";
import { SECRETS } from "./entorno";

const WOMPI: PaymentFee = { pct: 2.65, fixed_minor: 70000, tax_pct: 19 };
const PAYPAL: PaymentFee = { pct: 5.4, fixed_minor: 30, tax_pct: 0 };

beforeAll(async () => {
  await sql(`update onetrue.payment_fees set active = true, pct = 2.65, fixed_minor = 70000, tax_pct = 19 where provider = 'wompi'`);
  await sql(`update onetrue.payment_fees set active = true, pct = 5.4, fixed_minor = 30, tax_pct = 0 where provider = 'paypal'`);
  await sql("update onetrue.shipping_methods set price_usd_cents = 1500 where code = 'nacional'");
});
afterAll(() => pool.end());
beforeEach(() => limpiarSimuladores());

/** Camiseta de $169.900 (41 USD) + envío nacional $15.000 (15 USD) = $184.900 / 56 USD */
async function pedido() {
  const sku = await productoDePrueba({ stock: 5, precio: 169900, usd: 4100 });
  const r = await crearPedido([{ sku, qty: 1 }]);
  expect(r.status).toBe(201);
  return r.data as { id: string; number: string; total_cop: number };
}

describe("fórmula", () => {
  it("después de la comisión llega el valor completo del pedido", () => {
    const neto = 18490000;
    const total = feeGross(WOMPI, neto, 100);
    expect(total).toBe(19178100); // $191.781
    const comision = (WOMPI.pct / 100 * total + WOMPI.fixed_minor) * (1 + WOMPI.tax_pct / 100);
    expect(total - comision).toBeGreaterThanOrEqual(neto);
    expect(total - comision).toBeLessThan(neto + 100); // a lo sumo un peso de más por redondear
    expect(feeGross(PAYPAL, 5600)).toBe(5952);        // US$ 59.52
    expect(feeGross(null, 5600)).toBe(5600);
  });

  it("la base calcula lo mismo que el carrito", async () => {
    for (const neto of [100, 2500000, 18490000, 99999900]) {
      const [r] = await sql<{ g: string }>("select onetrue.fee_gross('wompi', $1, 100) as g", [neto]);
      expect(Number(r.g)).toBe(feeGross(WOMPI, neto, 100));
    }
    for (const neto of [1, 5600, 7500, 123456]) {
      const [r] = await sql<{ g: string }>("select onetrue.fee_gross('paypal', $1, 1) as g", [neto]);
      expect(Number(r.g)).toBe(feeGross(PAYPAL, neto));
    }
  });

  it("el catálogo trae las tasas para mostrarlas antes de pagar", async () => {
    // El catálogo tiene caché de 10 s: puede venir la copia de un archivo anterior con la tarifa apagada
    const fees = await esperar(async () => (await api("/api/shop/catalog")).data.fees?.wompi && (await api("/api/shop/catalog")).data.fees, 15000);
    expect(fees.wompi).toEqual(WOMPI);
    expect(fees.paypal).toEqual(PAYPAL);
  }, 20000);
});

describe("Wompi", () => {
  it("cobra total + tarifa, firmado, y queda congelado en el intento", async () => {
    const o = await pedido();
    const p = await iniciarPago(o.id);
    expect(p.status).toBe(200);
    expect(p.data.amountInCents).toBe(19178100);
    expect(p.data.feeInCents).toBe(19178100 - 18490000);
    const firma = sha256(`${p.data.reference}${p.data.amountInCents}COP${p.data.expirationTime}${SECRETS.WOMPI_INTEGRITY_SECRET}`);
    expect(p.data.signature.integrity).toBe(firma);
    const [ref] = await sql("select amount_minor, fee_minor from onetrue.payment_refs where reference = $1", [p.data.reference]);
    expect(ref).toEqual({ amount_minor: "19178100", fee_minor: "688100" });
  });

  it("pagado con la tarifa: el pedido y el correo muestran pedido, tarifa y total pagado", async () => {
    const o = await pedido();
    const p = await iniciarPago(o.id);
    const tx = transaccion(p.data.reference, p.data.amountInCents);
    await wompiTiene(tx);
    const r = await api(`/api/orders/${o.id}?tx=${tx.id}`);
    expect(r.data.status).toBe("paid");
    expect(r.data.alerts).toEqual([]);
    expect(r.data.payment).toMatchObject({ provider: "wompi", currency: "COP", amount_minor: 19178100, fee_minor: 688100 });
    const [m] = await sql<{ d: any }>("select onetrue.mail_order_data($1) as d", [o.id]);
    expect(m.d.paid).toEqual({ provider: "wompi", currency: "COP", amount_minor: 19178100, fee_minor: 688100 });
  });

  it("pagar solo el pedido, sin la tarifa, no lo marca pagado: queda en revisión", async () => {
    const o = await pedido();
    const p = await iniciarPago(o.id);
    const tx = transaccion(p.data.reference, o.total_cop * 100);
    await wompiTiene(tx);
    const r = await api(`/api/orders/${o.id}?tx=${tx.id}`);
    expect(r.data.status).not.toBe("paid");
    expect(r.data.alerts).toContain("payment.amount_mismatch");
  });

  it("las tasas se cambian en la base sin desplegar", async () => {
    await sql("update onetrue.payment_fees set pct = 3, fixed_minor = 0, tax_pct = 0 where provider = 'wompi'");
    try {
      const o = await pedido();
      const p = await iniciarPago(o.id);
      expect(p.data.amountInCents).toBe(feeGross({ pct: 3, fixed_minor: 0, tax_pct: 0 }, 18490000, 100));
    } finally {
      await sql("update onetrue.payment_fees set pct = 2.65, fixed_minor = 70000, tax_pct = 19 where provider = 'wompi'");
    }
  });
});

describe("PayPal", () => {
  it("la orden de PayPal lleva la tarifa aparte (handling) y el desglose suma el total", async () => {
    const o = await pedido();
    const p = await iniciarPayPal(o.id);
    expect(p.status).toBe(200);
    expect(p.data).toMatchObject({ amountMinor: 5952, feeMinor: 352, currency: "USD" });
    const pu = (await paypalOrden(p.data.id)).purchase_units[0];
    expect(pu.amount.value).toBe("59.52");
    expect(pu.amount.breakdown).toEqual({
      item_total: { currency_code: "USD", value: "41.00" },
      shipping: { currency_code: "USD", value: "15.00" },
      handling: { currency_code: "USD", value: "3.52" },
    });
  });

  it("captura de total + tarifa: pagado, con la tarifa registrada", async () => {
    const o = await pedido();
    const p = await iniciarPayPal(o.id);
    await paypalAprueba(p.data.id);
    const c = await capturarPayPal(o.id, p.data.id);
    expect(c.status).toBe(200);
    expect(c.data.status).toBe("paid");
    expect(c.data.payment).toMatchObject({ provider: "paypal", currency: "USD", amount_minor: 5952, fee_minor: 352 });
  });
});
