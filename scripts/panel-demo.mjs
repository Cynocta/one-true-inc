/**
 * Demostración del panel SIN backend: sirve el sitio exportado (./out) y responde /api/admin/* con datos
 * inventados, ya con la sesión iniciada. Sirve para revisar el diseño en escritorio y celular.
 *   npm run build && npm run panel:demo      →  http://localhost:4455/admin/
 * Nada de esto toca Supabase ni Wompi. Las acciones (despachar, resolver, etc.) responden "ok" pero no cambian nada.
 */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const OUT = path.resolve("out");
const PORT = Number(process.env.PORT ?? 4455);
if (!fs.existsSync(path.join(OUT, "admin", "index.html"))) { console.error("Falta ./out. Corre primero: npm run build"); process.exit(1); }

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".txt": "text/plain", ".webp": "image/webp", ".jpg": "image/jpeg" };
const now = Date.now();
const iso = (h) => new Date(now - h * 3600e3).toISOString();

const rows = [
  { id: "1", number: "OT-10482", created_at: iso(3), paid_at: iso(3), status: "paid", fulfillment: "unfulfilled", total_cop: 184900, buyer: "Laura Hernández Gómez", city: "Medellín", needs_review: false, review_reason: null, tracking: null, units: 1, items: "M ×1", payment: { status: "APPROVED", method: "NEQUI" } },
  { id: "2", number: "OT-10481", created_at: iso(8), paid_at: iso(8), status: "paid", fulfillment: "preparing", total_cop: 354700, buyer: "Carlos Restrepo", city: "Bogotá", needs_review: false, review_reason: null, tracking: null, units: 2, items: "L ×1, U ×1", payment: { status: "APPROVED", method: "CARD" } },
  { id: "3", number: "OT-10480", created_at: iso(20), paid_at: iso(20), status: "paid", fulfillment: "unfulfilled", total_cop: 169900, buyer: "Andrés Mosquera", city: "Cali", needs_review: true, review_reason: "amount", tracking: null, units: 1, items: "XL ×1", payment: { status: "APPROVED", method: "PSE" } },
  { id: "4", number: "OT-10479", created_at: iso(30), paid_at: null, status: "pending", fulfillment: null, total_cop: 110000, buyer: "Valentina Cardona", city: "Pereira", needs_review: false, review_reason: null, tracking: null, units: 1, items: "U ×1", payment: null },
];
const exportRows = Array.from({ length: 40 }, (_, i) => ({ pedido: "OT-" + (10400 + i), pagado: iso(i * 11), comprador: "Comprador", ciudad: ["Medellín", "Bogotá", "Cali"][i % 3], departamento: "Antioquia", productos: i % 2 ? "CT2A2026-NEG-M ×1" : "CT2A2026-BLA-L ×1, GR001-NEG-U ×1", subtotal: 169900 + (i % 2) * 110000, envio: 15000, total: 184900 + (i % 2) * 110000, medio: ["CARD", "NEQUI", "PSE"][i % 3], despacho: "unfulfilled" }));

const api = {
  "/me": { name: "Mateo Bustamante", email: "demo@cynocta.co", role: "owner" },
  "/shop/orders": { counts: { despachar: 3, revision: 1, pendientes: 1, enviados: 8, todos: 40 }, rows },
  "/shop/export": exportRows,
  "/shop/inventory": [
    { code: "CT2A2026", name: "Camiseta 2do aniversario", sale_mode: "preorder", active: true, preorder_limit: 30, preorder_taken: 12,
      variants: ["NEG", "BLA", "CAF"].flatMap((c) => ["S", "M", "L", "XL"].map((s, i) => ({ sku: `CT2A2026-${c}-${s}`, size: s, color: { NEG: "negro", BLA: "blanco", CAF: "cafe" }[c], price_cop: 169900, stock: 10 - i * 3, reserved: i, sold: 2 + i }))) },
    { code: "GR001", name: "Gorra Collection 001", sale_mode: "preorder", active: true, preorder_limit: 20, preorder_taken: 4, variants: [{ sku: "GR001-NEG-U", size: "U", color: "negro", price_cop: 110000, stock: null, reserved: 0, sold: 4 }] },
  ],
  "/alerts": [
    { id: "a1", level: "critical", title: "Pago con monto distinto", message: "Wompi aprobó $169.900 y el pedido era $184.900", order: "OT-10480", count: 2, last_at: iso(2), resolved_at: null },
    { id: "a2", level: "warning", title: "Pago pendiente hace más de 1 hora", message: null, order: "OT-10479", count: 1, last_at: iso(5), resolved_at: null },
  ],
  "/mails": { counts: { all: 2 }, rows: [
    { id: "m1", kind: "order_paid", sent_at: iso(3), claimed_at: iso(3), to: "laura@correo.com", original_to: null, subject: "Recibimos tu pedido OT-10482", order: "OT-10482", status: "delivered", error: null },
    { id: "m2", kind: "order_shipped", sent_at: iso(9), claimed_at: iso(9), to: "carlos@correo.com", original_to: null, subject: "Tu pedido va en camino", order: "OT-10481", status: "bounced", error: null },
  ] },
  "/staff": [
    { user_id: "u1", name: "Mateo Bustamante", email: "demo@cynocta.co", role: "owner", mfa: true, pending_mfa: false, last_login_at: iso(1), sessions: 1, active: true },
    { user_id: "u2", name: "Diego Carrasquilla", email: "diego@cynocta.co", role: "admin", mfa: true, pending_mfa: false, last_login_at: iso(30), sessions: 0, active: true },
    { user_id: "u3", name: "Bodega One True", email: "bodega@onetrue.co", role: "ops", mfa: false, pending_mfa: true, last_login_at: null, sessions: 0, active: true },
  ],
};
const detail = (id) => {
  const r = rows.find((x) => x.id === id);
  return r && { ...r, buyer_detail: { name: r.buyer, email: "comprador@correo.com", phone: "3001234567", doc_type: "CC", doc: "1020304050" }, ship_to: { address: "Cra 43A # 1 Sur 100", details: "Apto 502", city: r.city, department: "Antioquia" }, shipping_cop: 15000, subtotal_cop: r.total_cop - 15000, carrier: null, fulfillment_note: null, lines: [{ sku: "CT2A2026-NEG-M", size: "M", qty: 1, unit_price_cop: r.total_cop - 15000 }], payments: [{ tx: "123-abc", reference: r.number + "-1", status: "APPROVED", method: "NEQUI", amount_cop: r.total_cop, at: iso(3) }], history: [{ at: iso(3), action: "paid", by: null, data: null }] };
};
const mailDetail = (id) => { const m = api["/mails"].rows.find((x) => x.id === id); return m && { ...m, html: "<p>Vista previa del correo</p>", events: [] }; };

const json = (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const p = decodeURIComponent(url.pathname);
  if (p.startsWith("/api/admin/")) {
    const k = p.slice("/api/admin".length);
    if (req.method !== "GET") return json(res, 200, { ok: true });
    if (api[k] !== undefined) return json(res, 200, api[k]);
    const o = k.match(/^\/shop\/orders\/(\w+)$/); if (o && detail(o[1])) return json(res, 200, detail(o[1]));
    const m = k.match(/^\/mails\/(\w+)$/); if (m && mailDetail(m[1])) return json(res, 200, mailDetail(m[1]));
    return json(res, 404, { error: "nf" });
  }
  if (p.startsWith("/api/")) return json(res, 503, { error: "config" });
  let f = path.join(OUT, p);
  if (!f.startsWith(OUT)) { res.writeHead(403); return res.end(); }
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html");
  if (!fs.existsSync(f)) { res.writeHead(404, { "content-type": "text/plain" }); return res.end("No encontrado"); }
  res.writeHead(200, { "content-type": MIME[path.extname(f)] ?? "application/octet-stream", "cache-control": "no-store" });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, "0.0.0.0", () => {
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
  console.log(`\nPanel de demostración (datos inventados)\n  Computador: http://localhost:${PORT}/admin/\n  Celular (mismo Wi-Fi): http://${lan ?? "<tu-IP>"}:${PORT}/admin/\n`);
});
