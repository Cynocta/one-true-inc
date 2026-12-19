/**
 * Servidor de mentira para lo que el Worker llama afuera: API de Wompi, Resend y Telegram.
 * Las pruebas lo manejan por HTTP (/__control/...), porque corre en el proceso de globalSetup.
 *
 *  GET  /wompi/transactions/:id             la transacción guardada con /__control/wompi
 *  GET  /wompi/transactions?reference=…      lista por referencia (conciliación)
 *  POST /resend/emails                       guarda el correo y responde un id
 *  POST /telegram/bot<token>/sendMessage     guarda la alerta
 *  POST /__control/wompi                     guarda o reemplaza una transacción (cuerpo = transacción)
 *  GET  /__control/registro                  { correos, alertas }
 *  POST /__control/limpiar                   borra correos, alertas y transacciones
 */
import http from "node:http";

type Tx = Record<string, unknown> & { id: string; reference: string };

export function iniciarSimuladores(port: number): Promise<http.Server> {
  const txs = new Map<string, Tx>();
  let correos: unknown[] = [];
  let alertas: unknown[] = [];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? JSON.parse(raw) : null;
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
      txs.clear(); correos = []; alertas = [];
      return send(200, { ok: true });
    }
    send(404, { error: "simulador: ruta desconocida", path: url.pathname });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
