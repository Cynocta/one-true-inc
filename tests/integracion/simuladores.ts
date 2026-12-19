/**
 * Servidor de mentira para lo que el Worker llama afuera: API de Wompi, Resend y Telegram.
 * Las pruebas lo manejan por HTTP (/__control/...), porque corre en el proceso de globalSetup.
 *
 *  GET  /wompi/transactions/:id             la transacción guardada con /__control/wompi
 *  GET  /wompi/transactions?reference=…      lista por referencia (conciliación)
 *  POST /resend/emails                       guarda el correo y responde un id
 *  POST /telegram/bot<token>/sendMessage     guarda la alerta
 *  PayPal (/paypal/…): token, crear orden, capturar, consultar orden y captura, verificar firma de webhook
 *  POST /__control/wompi                     guarda o reemplaza una transacción (cuerpo = transacción)
 *  POST /__control/paypal/aprobar            {id, resultado: COMPLETED|PENDING|DECLINED|INSTRUMENT_DECLINED, valor?}
 *  POST /__control/paypal/captura            {id (captura), status} cambia el estado de una captura
 *  GET  /__control/paypal/orden/:id          la orden guardada (para revisar lo que mandó el Worker)
 *  GET  /__control/registro                  { correos, alertas }
 *  POST /__control/limpiar                   borra correos, alertas y transacciones
 */
import { randomBytes } from "node:crypto";
import http from "node:http";

type Tx = Record<string, unknown> & { id: string; reference: string };
type PPCapture = { id: string; status: string; custom_id: string; amount: { value: string; currency_code: string }; supplementary_data: { related_ids: { order_id: string } } };
type PPOrder = { id: string; status: string; body: any; resultado?: string; valor?: string; capture?: PPCapture; capturas: number };

const PAYPAL = { client: "ci-paypal-client", secret: "ci-paypal-secret", token: "A21-ci-token", webhook: "WH-CI", firma: "firma-valida" };

export function iniciarSimuladores(port: number): Promise<http.Server> {
  const txs = new Map<string, Tx>();
  let correos: unknown[] = [];
  let alertas: unknown[] = [];
  const ppOrders = new Map<string, PPOrder>();
  const ppByRequest = new Map<string, string>();
  const ppCaptures = new Map<string, PPCapture>();
  const ppId = (p: string) => p + randomBytes(6).toString("hex").toUpperCase();
  const ppView = (o: PPOrder) => ({
    id: o.id, status: o.status,
    purchase_units: [{ ...o.body.purchase_units[0], payments: o.capture ? { captures: [ppCaptures.get(o.capture.id)] } : undefined }],
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: any = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };

    const tx = url.pathname.match(/^\/wompi\/transactions\/([^/]+)$/);
    if (tx && req.method === "GET") {
      const t = txs.get(decodeURIComponent(tx[1]));
      return t ? send(200, { data: t }) : send(404, { error: { type: "NOT_FOUND_ERROR" } });
    }
    if (url.pathname === "/wompi/transactions" && req.method === "GET") {
      const ref = url.searchParams.get("reference");
      return send(200, { data: [...txs.values()].filter((t) => t.reference === ref) });
    }
    if (url.pathname.startsWith("/paypal/")) {
      const path = url.pathname.slice("/paypal".length);
      const ppErr = (status: number, issue: string) => send(status, { name: "UNPROCESSABLE_ENTITY", details: [{ issue }] });
      if (path === "/v1/oauth2/token" && req.method === "POST") {
        const ok = req.headers.authorization === `Basic ${Buffer.from(`${PAYPAL.client}:${PAYPAL.secret}`).toString("base64")}`;
        return ok ? send(200, { access_token: PAYPAL.token, token_type: "Bearer", expires_in: 32400 }) : send(401, { error: "invalid_client" });
      }
      if (req.headers.authorization !== `Bearer ${PAYPAL.token}`) return send(401, { name: "AUTHENTICATION_FAILURE" });
      if (path === "/v2/checkout/orders" && req.method === "POST") {
        const rid = String(req.headers["paypal-request-id"] ?? "");
        const prev = rid && ppByRequest.get(rid);
        if (prev) return send(200, ppView(ppOrders.get(prev)!));
        // Como la API real: el desglose tiene que sumar el total (si no, AMOUNT_MISMATCH)
        const amount = (body as { purchase_units?: { amount?: { value?: string; breakdown?: Record<string, { value?: string }> } }[] })
          .purchase_units?.[0]?.amount;
        if (amount?.breakdown) {
          const suma = Object.values(amount.breakdown).reduce((t, x) => t + Math.round(Number(x?.value ?? 0) * 100), 0);
          if (suma !== Math.round(Number(amount.value) * 100)) return ppErr(422, "AMOUNT_MISMATCH");
        }
        const o: PPOrder = { id: ppId("PPCI"), status: "CREATED", body, capturas: 0 };
        ppOrders.set(o.id, o);
        if (rid) ppByRequest.set(rid, o.id);
        return send(201, ppView(o));
      }
      const cap = path.match(/^\/v2\/checkout\/orders\/([A-Z0-9]+)\/capture$/);
      if (cap && req.method === "POST") {
        const o = ppOrders.get(cap[1]);
        if (!o) return send(404, { name: "RESOURCE_NOT_FOUND", details: [{ issue: "INVALID_RESOURCE_ID" }] });
        if (o.status === "COMPLETED") return ppErr(422, "ORDER_ALREADY_CAPTURED");
        if (o.status !== "APPROVED") return ppErr(422, "ORDER_NOT_APPROVED");
        if (o.resultado === "INSTRUMENT_DECLINED") return ppErr(422, "INSTRUMENT_DECLINED");
        const pu = o.body.purchase_units[0];
        const c: PPCapture = {
          id: ppId("CAPCI"), status: o.resultado ?? "COMPLETED", custom_id: pu.custom_id,
          amount: { value: o.valor ?? pu.amount.value, currency_code: pu.amount.currency_code },
          supplementary_data: { related_ids: { order_id: o.id } },
        };
        ppCaptures.set(c.id, c);
        o.capture = c; o.capturas++; o.status = "COMPLETED";
        return send(201, ppView(o));
      }
      const ord = path.match(/^\/v2\/checkout\/orders\/([A-Z0-9]+)$/);
      if (ord && req.method === "GET") {
        const o = ppOrders.get(ord[1]);
        return o ? send(200, ppView(o)) : send(404, { name: "RESOURCE_NOT_FOUND" });
      }
      const capGet = path.match(/^\/v2\/payments\/captures\/([A-Z0-9]+)$/);
      if (capGet && req.method === "GET") {
        const c = ppCaptures.get(capGet[1]);
        return c ? send(200, c) : send(404, { name: "RESOURCE_NOT_FOUND" });
      }
      if (path === "/v1/notifications/verify-webhook-signature" && req.method === "POST") {
        const ok = body?.webhook_id === PAYPAL.webhook && body?.transmission_sig === PAYPAL.firma;
        return send(200, { verification_status: ok ? "SUCCESS" : "FAILURE" });
      }
      return send(404, { error: "simulador paypal: ruta desconocida", path });
    }
    if (url.pathname === "/__control/paypal/aprobar" && req.method === "POST") {
      const o = ppOrders.get(body.id);
      if (!o) return send(404, { error: "orden" });
      o.status = "APPROVED"; o.resultado = body.resultado; o.valor = body.valor;
      return send(200, { ok: true });
    }
    if (url.pathname === "/__control/paypal/captura" && req.method === "POST") {
      const c = ppCaptures.get(body.id);
      if (!c) return send(404, { error: "captura" });
      c.status = body.status;
      return send(200, { ok: true });
    }
    const ctlOrd = url.pathname.match(/^\/__control\/paypal\/orden\/([A-Z0-9]+)$/);
    if (ctlOrd) {
      const o = ppOrders.get(ctlOrd[1]);
      return o ? send(200, { ...ppView(o), capturas: o.capturas, body: o.body }) : send(404, { error: "orden" });
    }
    if (url.pathname === "/resend/emails" && req.method === "POST") {
      correos.push(body);
      return send(200, { id: `re_${correos.length}_${Date.now()}` });
    }
    if (/^\/telegram\/bot[^/]+\/sendMessage$/.test(url.pathname) && req.method === "POST") {
      alertas.push(body);
      return send(200, { ok: true, result: { message_id: alertas.length } });
    }
    if (url.pathname === "/__control/wompi" && req.method === "POST") {
      txs.set(body.id, body);
      return send(200, { ok: true });
    }
    if (url.pathname === "/__control/registro") return send(200, { correos, alertas });
    if (url.pathname === "/__control/limpiar" && req.method === "POST") {
      txs.clear(); correos = []; alertas = []; ppOrders.clear(); ppByRequest.clear(); ppCaptures.clear();
      return send(200, { ok: true });
    }
    send(404, { error: "simulador: ruta desconocida", path: url.pathname });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
