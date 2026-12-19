import { describe, expect, it } from "vitest";
import { esc, orderPaid, orderShipped, saleNotice, type MailOrder } from "../../emails/pedido";

// Datos escritos por el comprador con HTML y comillas: nada de esto puede salir crudo en el correo
const ATAQUE = `<script>alert("x")</script><img src=x onerror='y'>`;

const pedido = (extra: Partial<MailOrder> = {}): MailOrder => ({
  number: "OT-10001",
  paid_at: "2026-12-19T15:00:00Z",
  buyer: { name: `Laura ${ATAQUE} Gómez`, email: "laura@example.com", phone: "+573001234567" },
  ship_to: { address: `Calle 1 ${ATAQUE}`, city: "Medellín", department: "Antioquia" },
  shipping_method: "nacional",
  subtotal_cop: 169900,
  shipping_cop: 15000,
  total_cop: 184900,
  carrier: `Servientrega ${ATAQUE}`,
  tracking: `123${ATAQUE}`,
  needs_review: false,
  preorder: false,
  items: [{ name: `Camiseta ${ATAQUE}`, sku: "CT2A2026-NEG-M", size: "M", qty: 1, unit_price_cop: 169900 }],
  ...extra,
});

describe("esc()", () => {
  it("escapa los cinco caracteres peligrosos", () => {
    expect(esc(`<a href="x" title='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  });
  it("tolera null y undefined", () => {
    expect(esc(null)).toBe("");
    expect(esc(undefined)).toBe("");
  });
});

describe("plantillas de correo", () => {
  const correos = {
    "pedido confirmado": orderPaid(pedido()),
    "pedido enviado": orderShipped(pedido()),
    "aviso de venta": saleNotice(pedido(), "https://pruebas.onetrueinc.com/admin/"),
  };

  for (const [nombre, m] of Object.entries(correos)) {
    it(`${nombre}: ningún dato del comprador sale sin escapar en el HTML`, () => {
      expect(m.html).not.toContain("<script>");
      expect(m.html).not.toContain("<img src=x");
      expect(m.html).not.toMatch(/onerror='y'/);
      expect(m.html).toContain("&lt;script&gt;");
    });
    it(`${nombre}: tiene asunto, HTML y texto plano`, () => {
      expect(m.subject.length).toBeGreaterThan(5);
      expect(m.html).toContain("</html>");
      expect(m.text.length).toBeGreaterThan(20);
      expect(m.html).toContain("OT-10001");
    });
  }

  it("el total va con formato de pesos", () => {
    expect(correos["pedido confirmado"].html).toMatch(/184\.900/);
  });

  it("la preventa cambia el segundo paso a «En producción»", () => {
    expect(orderPaid(pedido({ preorder: true })).html).toContain("En producción");
    expect(orderPaid(pedido({ preorder: false })).html).toContain("En preparación");
  });
});
