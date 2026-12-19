/**
 * Plantillas de correo de la tienda. DUEÑO DEL DISEÑO: Mateo (docs/tareas/Equipo.md).
 * Diego conecta el envío (worker/mail.ts); aquí solo se arma { subject, html, text }.
 *
 * Reglas para editar:
 *  - Estilos en línea y tablas: Gmail y Outlook ignoran <style> y casi todo el CSS moderno.
 *  - Ancho máximo 600 px, imágenes con URL absoluta (https://onetrueinc.com/...), texto alternativo siempre.
 *  - Todo dato del pedido pasa por esc(): viene de lo que escribió el comprador.
 *  - Mantener la versión de texto (text): algunos clientes y filtros de spam la usan.
 *  - Nada de datos de pago (tarjeta, banco) ni documento de identidad.
 *
 * Diseño: negro y rojo de One True, titulares condensados en mayúscula, tarjeta del pedido y seguimiento
 * por pasos. La marca va como texto (no como imagen) para que se vea igual aunque el cliente bloquee imágenes.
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
  /** Pago aprobado: monto real cobrado y tarifa de pago (puede ser en USD con PayPal) */
  paid?: { provider: string; currency: "COP" | "USD"; amount_minor: number | null; fee_minor: number } | null;
}
export interface Mail { subject: string; html: string; text: string }

const BRAND = { site: "https://onetrueinc.com", red: "#d7141e", ink: "#0a0a0b", gray: "#f2f2f3", mid: "#6b6b73", line: "#e3e3e6" };
const DISPLAY = "'Barlow Condensed','Arial Narrow','Helvetica Neue',Arial,sans-serif";
const BODY = "Arial,Helvetica,sans-serif";
const MONO = "'SFMono-Regular',Consolas,Menlo,monospace";
const INSTAGRAM = "https://www.instagram.com/onetrue.inc/";

const cop = (n: number) => "$" + n.toLocaleString("es-CO") + " COP";
/** Monto en centavos de su moneda: COP sin decimales, USD con dos */
const money = (minor: number, currency: string) =>
  currency === "USD" ? `US$ ${(minor / 100).toFixed(2)}` : cop(Math.round(minor / 100));
const PROVIDER: Record<string, string> = { wompi: "Wompi", paypal: "PayPal" };
/** Si el comprador pagó una tarifa de pago, las líneas "Tarifa de pago" y "Total pagado" */
const feeRows = (o: MailOrder) => {
  const p = o.paid;
  if (!p || !p.fee_minor || p.amount_minor == null) return null;
  return { fee: money(p.fee_minor, p.currency), total: money(p.amount_minor, p.currency), via: PROVIDER[p.provider] ?? p.provider };
};
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const first = (name: string) => esc((name || "").trim().split(/\s+/)[0] || "");
const address = (o: MailOrder) => (o.ship_to ? [o.ship_to.address, o.ship_to.details, o.ship_to.city, o.ship_to.department].filter(Boolean).join(", ") : "Recoges en One True");

/** Color y talla a partir del SKU (CÓDIGO-COLOR-TALLA): "Negro · Talla M". La talla única no se muestra. */
const COLOR: Record<string, string> = { NEG: "Negro", BLA: "Blanco", CAF: "Café" };
function variant(i: MailOrder["items"][number]): string {
  const m = i.sku.match(/^[A-Z0-9]+-([A-Z]{3})-[A-Z0-9]+$/);
  const color = m ? COLOR[m[1]] : undefined;
  const size = i.size && i.size !== "U" ? `Talla ${i.size}` : "";
  return [color, size].filter(Boolean).join(" · ");
}

/** Pequeña etiqueta roja en mayúscula (sobre el titular) */
const kicker = (t: string) => `<p style="margin:0 0 10px;font-family:${DISPLAY};font-size:14px;font-weight:700;letter-spacing:3px;text-transform:uppercase;color:${BRAND.red}">${esc(t)}</p>`;
/** Titular grande */
const headline = (t: string) => `<h1 style="margin:0 0 14px;font-family:${DISPLAY};font-size:40px;line-height:40px;font-weight:800;text-transform:uppercase;color:${BRAND.ink}">${t}</h1>`;
const para = (t: string, color: string = BRAND.ink) => `<p style="margin:0 0 14px;font-family:${BODY};font-size:15px;line-height:23px;color:${color}">${t}</p>`;

/** Seguimiento por pasos: los primeros `done` pasos van en rojo */
function steps(labels: string[], done: number): string {
  const w = Math.floor(100 / labels.length);
  const cells = labels.map((l, n) => `<td width="${w}%" style="padding:0 3px 0 0">
<div style="height:5px;line-height:5px;font-size:0;background:${n < done ? BRAND.red : BRAND.line}">&nbsp;</div>
<p style="margin:8px 0 0;font-family:${DISPLAY};font-size:13px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:${n < done ? BRAND.ink : BRAND.mid}">${esc(l)}</p></td>`).join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 24px"><tr>${cells}</tr></table>`;
}

/** Marco común: franja roja, encabezado negro con la marca, contenido y pie negro */
function layout(preheader: string, body: string): string {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>One True</title></head>
<body style="margin:0;padding:0;background:${BRAND.red};font-family:${BODY};color:${BRAND.ink}">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${BRAND.red}" style="background:${BRAND.red}"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="max-width:600px;background:#ffffff">
<tr><td bgcolor="${BRAND.ink}" style="background:${BRAND.ink};padding:22px 32px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="font-family:${DISPLAY};font-size:32px;line-height:32px;font-weight:800;letter-spacing:3px;text-transform:uppercase;color:#ffffff">One <span style="color:${BRAND.red}">True</span></td>
<td align="right" style="font-family:${DISPLAY};font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#8b8b93">Merch oficial</td>
</tr></table></td></tr>
<tr><td bgcolor="#ffffff" style="background:#ffffff;padding:36px 32px 32px">${body}</td></tr>
<tr><td bgcolor="${BRAND.ink}" style="background:${BRAND.ink};padding:26px 32px;font-family:${BODY};font-size:12px;line-height:19px;color:#9a9aa2">
<p style="margin:0 0 10px;font-family:${DISPLAY};font-size:16px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#ffffff">La casa del verdadero boxeo</p>
<p style="margin:0 0 14px"><a href="${INSTAGRAM}" style="color:#ffffff;text-decoration:underline">Instagram</a> &nbsp;·&nbsp; <a href="${BRAND.site}/es/tienda/" style="color:#ffffff;text-decoration:underline">Tienda</a> &nbsp;·&nbsp; <a href="${BRAND.site}/es/legal/devoluciones/" style="color:#ffffff;text-decoration:underline">Cambios y devoluciones</a> &nbsp;·&nbsp; <a href="${BRAND.site}/es/legal/privacidad/" style="color:#ffffff;text-decoration:underline">Privacidad</a></p>
<p style="margin:0">One True Inc. · Medellín, Colombia<br>Recibes este correo porque hiciste una compra en <a href="${BRAND.site}" style="color:#9a9aa2">onetrueinc.com</a>. Si tienes dudas, responde a este mensaje.</p>
</td></tr></table></td></tr></table></body></html>`;
}

/** Tarjeta gris con el número de pedido */
const orderCard = (number: string, inner = "") => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${BRAND.gray}" style="background:${BRAND.gray};margin:0 0 22px"><tr><td style="padding:16px 20px">
<p style="margin:0 0 4px;font-family:${DISPLAY};font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:${BRAND.mid}">Número de pedido</p>
<p style="margin:0;font-family:${MONO};font-size:20px;font-weight:700;color:${BRAND.ink}">${esc(number)}</p>${inner}
</td></tr></table>`;

function itemsTable(o: MailOrder): string {
  const rows = o.items.map((i) => {
    const v = variant(i);
    return `<tr>
<td style="padding:12px 0;border-bottom:1px solid ${BRAND.line};font-family:${BODY};font-size:15px;line-height:20px"><b>${esc(i.name)}</b>${v ? `<br><span style="font-size:13px;color:${BRAND.mid}">${esc(v)} · Cantidad ${i.qty}</span>` : `<br><span style="font-size:13px;color:${BRAND.mid}">Cantidad ${i.qty}</span>`}</td>
<td align="right" valign="top" style="padding:12px 0;border-bottom:1px solid ${BRAND.line};font-family:${BODY};font-size:15px;white-space:nowrap">${cop(i.unit_price_cop * i.qty)}</td></tr>`;
  }).join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 6px">${rows}
<tr><td style="padding:12px 0 4px;font-family:${BODY};font-size:14px;color:${BRAND.mid}">Envío</td><td align="right" style="padding:12px 0 4px;font-family:${BODY};font-size:14px;color:${BRAND.mid}">${o.shipping_cop ? cop(o.shipping_cop) : "Gratis"}</td></tr>
${(() => {
  const f = feeRows(o);
  const small = (label: string, value: string) => `<tr><td style="padding:4px 0;font-family:${BODY};font-size:14px;color:${BRAND.mid}">${esc(label)}</td><td align="right" style="padding:4px 0;font-family:${BODY};font-size:14px;color:${BRAND.mid}">${esc(value)}</td></tr>`;
  const big = (label: string, value: string) => `<tr><td style="padding:6px 0;font-family:${DISPLAY};font-size:22px;font-weight:800;text-transform:uppercase">${esc(label)}</td><td align="right" style="padding:6px 0;font-family:${DISPLAY};font-size:22px;font-weight:800">${esc(value)}</td></tr>`;
  if (!f) return big("Total", cop(o.total_cop));
  return small("Pedido", cop(o.total_cop)) + small(`Tarifa de pago (${f.via})`, f.fee) + big("Total pagado", f.total);
})()}</table>`;
}

/** Bloque "A dónde va": borde rojo a la izquierda */
const shipBlock = (o: MailOrder, title = "Entrega") => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0 0"><tr><td style="border-left:4px solid ${BRAND.red};padding:2px 0 2px 16px">
<p style="margin:0 0 4px;font-family:${DISPLAY};font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:${BRAND.mid}">${esc(title)}</p>
<p style="margin:0;font-family:${BODY};font-size:14px;line-height:21px">${esc(address(o))}</p></td></tr></table>`;

/** Botón rojo (tabla: funciona también en Outlook) */
const button = (label: string, url: string) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 0"><tr><td bgcolor="${BRAND.red}" style="background:${BRAND.red}">
<a href="${esc(url)}" style="display:inline-block;padding:14px 28px;font-family:${DISPLAY};font-size:16px;font-weight:800;letter-spacing:2px;text-transform:uppercase;color:#ffffff;text-decoration:none">${esc(label)}</a></td></tr></table>`;

const itemsText = (o: MailOrder) =>
  o.items.map((i) => { const v = variant(i); return `- ${i.name}${v ? ` (${v})` : ""} x${i.qty}: ${cop(i.unit_price_cop * i.qty)}`; }).join("\n") +
  `\nEnvío: ${o.shipping_cop ? cop(o.shipping_cop) : "Gratis"}` +
  ((f) => f ? `\nPedido: ${cop(o.total_cop)}\nTarifa de pago (${f.via}): ${f.fee}\nTotal pagado: ${f.total}` : `\nTotal: ${cop(o.total_cop)}`)(feeRows(o));

/** Al comprador, cuando el pago queda aprobado */
export function orderPaid(o: MailOrder): Mail {
  const when = o.preorder
    ? "Es una preventa: la producimos al cerrar la preventa y te escribimos cuando salga, con la guía de envío."
    : "Te escribimos de nuevo cuando lo despachemos, con la transportadora y el número de guía.";
  return {
    subject: `Pedido ${o.number} confirmado · One True`,
    html: layout(`Recibimos tu pago del pedido ${o.number}.`, `
${kicker("Pedido confirmado")}
${headline(`¡Gracias, ${first(o.buyer.name)}!`)}
${para("Recibimos tu pago y tu pedido ya está en marcha.")}
${steps(["Pago confirmado", o.preorder ? "En producción" : "En preparación", "Enviado"], 1)}
${orderCard(o.number)}
${itemsTable(o)}
${shipBlock(o)}
${para(esc(when), BRAND.mid).replace("margin:0 0 14px", "margin:22px 0 0")}
${button("Ver la tienda", `${BRAND.site}/es/tienda/`)}`),
    text: `¡Gracias, ${o.buyer.name}!\n\nRecibimos tu pago. Tu pedido es el ${o.number}.\n${when}\n\n${itemsText(o)}\n\nEntrega: ${address(o)}\n\nOne True · onetrueinc.com`,
  };
}

/** Al comprador, cuando se marca "enviado" con transportadora y guía */
export function orderShipped(o: MailOrder): Mail {
  return {
    subject: `Tu pedido ${o.number} va en camino · One True`,
    html: layout(`Tu pedido ${o.number} salió con ${o.carrier ?? "la transportadora"}.`, `
${kicker("Va en camino")}
${headline("Tu pedido ya salió")}
${para(`${first(o.buyer.name)}, despachamos tu pedido <b>${esc(o.number)}</b>.`)}
${steps(["Pago confirmado", "Preparado", "Enviado"], 3)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${BRAND.ink}" style="background:${BRAND.ink};margin:0 0 6px"><tr><td style="padding:20px 22px">
<p style="margin:0 0 4px;font-family:${DISPLAY};font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#8b8b93">Transportadora</p>
<p style="margin:0 0 16px;font-family:${DISPLAY};font-size:26px;font-weight:800;text-transform:uppercase;color:#ffffff">${esc(o.carrier)}</p>
<p style="margin:0 0 4px;font-family:${DISPLAY};font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#8b8b93">Número de guía</p>
<p style="margin:0;font-family:${MONO};font-size:22px;font-weight:700;letter-spacing:1px;color:#ffffff">${esc(o.tracking)}</p>
</td></tr></table>
${shipBlock(o, "Dirección de entrega")}
${para("Con este número puedes seguir el envío en la página de la transportadora. Si algo no cuadra, responde a este correo.", BRAND.mid).replace("margin:0 0 14px", "margin:22px 0 0")}`),
    text: `Tu pedido va en camino\n\n${o.buyer.name}, despachamos tu pedido ${o.number}.\nTransportadora: ${o.carrier}\nNúmero de guía: ${o.tracking}\nDirección: ${address(o)}\n\nOne True · onetrueinc.com`,
  };
}

/** A One True, por cada venta pagada (para despachar) */
export function saleNotice(o: MailOrder, panelUrl: string): Mail {
  const review = o.needs_review ? "Este pedido quedó PARA REVISIÓN en el panel (pagado tarde u otra novedad): no despachar sin revisarlo." : "";
  return {
    subject: `Nueva venta ${o.number} · ${cop(o.total_cop)}`,
    html: layout(`Nueva venta en la tienda: ${o.number}.`, `
${kicker("Nueva venta")}
${headline(esc(cop(o.total_cop)))}
${review ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px"><tr><td bgcolor="#fdecec" style="background:#fdecec;border-left:4px solid ${BRAND.red};padding:12px 16px;font-family:${BODY};font-size:14px;line-height:21px;color:#8a0e14"><b>Revisar antes de despachar.</b> ${esc(review)}</td></tr></table>` : ""}
${orderCard(o.number, `<p style="margin:14px 0 0;font-family:${BODY};font-size:15px;line-height:22px"><b>${esc(o.buyer.name)}</b><br>${esc(o.buyer.email)}${o.buyer.phone ? `<br>${esc(o.buyer.phone)}` : ""}</p>`)}
${itemsTable(o)}
${shipBlock(o, "Enviar a")}
${button("Ver en el panel", panelUrl)}`),
    text: `Nueva venta: ${o.number}\n${review}\n${o.buyer.name} · ${o.buyer.email}${o.buyer.phone ? ` · ${o.buyer.phone}` : ""}\n${address(o)}\n\n${itemsText(o)}\n\nPanel: ${panelUrl}`,
  };
}
