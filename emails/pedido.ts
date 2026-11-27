/**
 * Plantillas de correo de la tienda. DUEÑO DEL DISEÑO: Mateo (docs/equipo.md).
 * Diego conecta el envío (worker/mail.ts); aquí solo se arma { subject, html, text }.
 *
 * Reglas para editar:
 *  - Estilos en línea y tablas: Gmail y Outlook ignoran <style> y casi todo el CSS moderno.
 *  - Ancho máximo 600 px, imágenes con URL absoluta (https://onetrueinc.com/...), texto alternativo siempre.
 *  - Todo dato del pedido pasa por esc(): viene de lo que escribió el comprador.
 *  - Mantener la versión de texto (text): algunos clientes y filtros de spam la usan.
 *  - Nada de datos de pago (tarjeta, banco) ni documento de identidad.
 */

export interface MailOrder {
  number: string;
  paid_at: string | null;
  buyer: { name: string; email: string; phone: string | null };
  ship_to: { address?: string; details?: string; city?: string; department?: string } | null;
  shipping_method: string | null;
  subtotal_cop: number;
  shipping_cop: number;
  total_cop: number;
  carrier: string | null;
  tracking: string | null;
  needs_review: boolean;
  preorder: boolean;
  items: { name: string; sku: string; size: string | null; qty: number; unit_price_cop: number }[];
}
export interface Mail { subject: string; html: string; text: string }

const BRAND = { site: "https://onetrueinc.com", red: "#d7141e", ink: "#0a0a0b", gray: "#f2f2f3", mid: "#6b6b73" };
const cop = (n: number) => "$" + n.toLocaleString("es-CO") + " COP";
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const first = (name: string) => esc((name || "").trim().split(/\s+/)[0] || "");
const address = (o: MailOrder) => (o.ship_to ? [o.ship_to.address, o.ship_to.details, o.ship_to.city, o.ship_to.department].filter(Boolean).join(", ") : "Recoges en One True");

/** Marco común: encabezado negro con la marca, contenido y pie */
function layout(preheader: string, body: string): string {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>One True</title></head>
<body style="margin:0;padding:0;background:${BRAND.gray};font-family:Arial,Helvetica,sans-serif;color:${BRAND.ink}">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.gray}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff">
<tr><td style="background:${BRAND.ink};padding:20px 28px;color:#ffffff;font-size:22px;font-weight:bold;letter-spacing:1px">ONE TRUE</td></tr>
<tr><td style="padding:28px">${body}</td></tr>
<tr><td style="padding:18px 28px;background:${BRAND.gray};color:${BRAND.mid};font-size:12px;line-height:18px">
One True · Medellín, Colombia · <a href="${BRAND.site}" style="color:${BRAND.mid}">onetrueinc.com</a><br>
Recibes este correo porque hiciste una compra. Si tienes dudas, responde a este mensaje.
</td></tr></table></td></tr></table></body></html>`;
}

function itemsTable(o: MailOrder): string {
  const rows = o.items.map((i) => `<tr>
<td style="padding:8px 0;border-bottom:1px solid #e3e3e6">${esc(i.name)}${i.size ? ` · talla ${esc(i.size)}` : ""} × ${i.qty}</td>
<td align="right" style="padding:8px 0;border-bottom:1px solid #e3e3e6;white-space:nowrap">${cop(i.unit_price_cop * i.qty)}</td></tr>`).join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;margin:16px 0">${rows}
<tr><td style="padding:8px 0;color:${BRAND.mid}">Envío</td><td align="right" style="padding:8px 0;color:${BRAND.mid}">${o.shipping_cop ? cop(o.shipping_cop) : "Gratis"}</td></tr>
<tr><td style="padding:8px 0;font-weight:bold;font-size:16px">Total</td><td align="right" style="padding:8px 0;font-weight:bold;font-size:16px">${cop(o.total_cop)}</td></tr></table>`;
}

const itemsText = (o: MailOrder) =>
  o.items.map((i) => `- ${i.name}${i.size ? ` (talla ${i.size})` : ""} x${i.qty}: ${cop(i.unit_price_cop * i.qty)}`).join("\n") +
  `\nEnvío: ${o.shipping_cop ? cop(o.shipping_cop) : "Gratis"}\nTotal: ${cop(o.total_cop)}`;

/** Al comprador, cuando el pago queda aprobado */
export function orderPaid(o: MailOrder): Mail {
  const when = o.preorder
    ? "Es una preventa: la producimos al cerrar la preventa y te escribimos cuando salga con la guía de envío."
    : "Te escribimos de nuevo cuando lo despachemos, con la transportadora y el número de guía.";
  return {
    subject: `Pedido ${o.number} confirmado · One True`,
    html: layout(`Recibimos tu pago del pedido ${o.number}.`, `
<h1 style="margin:0 0 8px;font-size:24px">¡Gracias, ${first(o.buyer.name)}!</h1>
<p style="margin:0 0 8px;font-size:15px;line-height:22px">Recibimos tu pago. Tu pedido es el <b>${esc(o.number)}</b>.</p>
<p style="margin:0 0 8px;font-size:15px;line-height:22px">${esc(when)}</p>
${itemsTable(o)}
<p style="margin:0;font-size:14px;line-height:20px;color:${BRAND.mid}"><b style="color:${BRAND.ink}">Entrega:</b> ${esc(address(o))}</p>`),
    text: `¡Gracias, ${o.buyer.name}!\n\nRecibimos tu pago. Tu pedido es el ${o.number}.\n${when}\n\n${itemsText(o)}\n\nEntrega: ${address(o)}\n\nOne True · onetrueinc.com`,
  };
}

/** Al comprador, cuando se marca "enviado" con transportadora y guía */
export function orderShipped(o: MailOrder): Mail {
  return {
    subject: `Tu pedido ${o.number} va en camino · One True`,
    html: layout(`Tu pedido ${o.number} salió con ${o.carrier ?? "la transportadora"}.`, `
<h1 style="margin:0 0 8px;font-size:24px">Tu pedido va en camino</h1>
<p style="margin:0 0 16px;font-size:15px;line-height:22px">${first(o.buyer.name)}, despachamos tu pedido <b>${esc(o.number)}</b>.</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="background:${BRAND.gray};width:100%"><tr><td style="padding:16px;font-size:15px;line-height:24px">
<b>Transportadora:</b> ${esc(o.carrier)}<br><b>Número de guía:</b> <span style="font-family:monospace;font-size:16px">${esc(o.tracking)}</span>
</td></tr></table>
<p style="margin:16px 0 0;font-size:14px;line-height:20px;color:${BRAND.mid}"><b style="color:${BRAND.ink}">Dirección:</b> ${esc(address(o))}</p>`),
    text: `Tu pedido va en camino\n\n${o.buyer.name}, despachamos tu pedido ${o.number}.\nTransportadora: ${o.carrier}\nNúmero de guía: ${o.tracking}\nDirección: ${address(o)}\n\nOne True · onetrueinc.com`,
  };
}

/** A One True, por cada venta pagada (para despachar) */
export function saleNotice(o: MailOrder, panelUrl: string): Mail {
  const review = o.needs_review ? "⚠ Este pedido quedó PARA REVISIÓN en el panel (pagado tarde u otra novedad): no despachar sin revisarlo." : "";
  return {
    subject: `Nueva venta ${o.number} · ${cop(o.total_cop)}`,
    html: layout(`Nueva venta en la tienda: ${o.number}.`, `
<h1 style="margin:0 0 8px;font-size:22px">Nueva venta: ${esc(o.number)}</h1>
${review ? `<p style="margin:0 0 12px;padding:10px 12px;background:#fdecec;color:#8a0e14;font-size:14px">${esc(review)}</p>` : ""}
<p style="margin:0;font-size:15px;line-height:22px"><b>${esc(o.buyer.name)}</b> · ${esc(o.buyer.email)}${o.buyer.phone ? ` · ${esc(o.buyer.phone)}` : ""}</p>
<p style="margin:4px 0 0;font-size:14px;line-height:20px;color:${BRAND.mid}">${esc(address(o))}</p>
${itemsTable(o)}
<p style="margin:0"><a href="${esc(panelUrl)}" style="display:inline-block;background:${BRAND.red};color:#ffffff;padding:12px 20px;text-decoration:none;font-weight:bold">Ver en el panel</a></p>`),
    text: `Nueva venta: ${o.number}\n${review}\n${o.buyer.name} · ${o.buyer.email}${o.buyer.phone ? ` · ${o.buyer.phone}` : ""}\n${address(o)}\n\n${itemsText(o)}\n\nPanel: ${panelUrl}`,
  };
}
