/**
 * Vista previa de los correos con datos de ejemplo (para diseñar sin montar nada).
 *   npm run emails:preview   → emails/.preview/*.html (abrir en el navegador)
 */
import fs from "node:fs";
import path from "node:path";
import { orderPaid, orderShipped, saleNotice } from "../emails/pedido.ts";

const sample = {
  number: "OT-2026-482913", paid_at: new Date().toISOString(),
  buyer: { name: "Ana María Pérez", email: "ana@example.com", phone: "+573001234567" },
  ship_to: { address: "Calle 10 # 43-20", details: "Apto 301", city: "Medellín", department: "Antioquia" },
  shipping_method: "nacional", subtotal_cop: 280000, shipping_cop: 15000, total_cop: 295000,
  carrier: "Servientrega", tracking: "SV123456789", needs_review: false, preorder: true,
  items: [
    { name: "Camiseta TrueBoxing 2do aniversario", sku: "CT2A2026-NEG-M", size: "M", qty: 1, unit_price_cop: 140000 },
    { name: "Camiseta TrueBoxing 2do aniversario", sku: "CT2A2026-NEG-L", size: "L", qty: 1, unit_price_cop: 140000 },
  ],
};
const out = path.resolve("emails/.preview");
fs.mkdirSync(out, { recursive: true });
const files = {
  "1-confirmacion.html": orderPaid(sample),
  "2-enviado.html": orderShipped(sample),
  "3-aviso-venta.html": saleNotice(sample, "https://pruebas.onetrueinc.com/admin/#pedidos"),
  "4-aviso-venta-en-revision.html": saleNotice({ ...sample, needs_review: true }, "https://pruebas.onetrueinc.com/admin/#pedidos"),
};
for (const [name, mail] of Object.entries(files)) {
  fs.writeFileSync(path.join(out, name), `<!-- Asunto: ${mail.subject} -->\n${mail.html}`);
  fs.writeFileSync(path.join(out, name.replace(".html", ".txt")), `Asunto: ${mail.subject}\n\n${mail.text}`);
}
console.log(`✓ ${Object.keys(files).length} correos en ${path.relative(process.cwd(), out)}`);
