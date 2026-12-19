/**
 * Antes de las pruebas de integración: simuladores (Wompi, Resend, Telegram), base D1 local de la
 * cola de webhooks y el Worker con `wrangler dev` apuntando al Supabase local.
 * Supabase local ya debe estar arriba con el esquema cargado (scripts/pruebas-integracion.sh).
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { MOCK_PORT, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY, WORKER, WORKER_PORT, WORKER_VARS } from "./entorno";
import { iniciarSimuladores } from "./simuladores";

const ROOT = path.resolve(__dirname, "../..");
const TMP = path.join(ROOT, "tests/.tmp");
const WRANGLER = path.join(ROOT, "node_modules/wrangler/bin/wrangler.js");

function wrangler(args: string[]) {
  execFileSync(process.execPath, [WRANGLER, ...args], { cwd: ROOT, stdio: "pipe", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
}

export default async function setup() {
  if (!SUPABASE_SECRET_KEY || !SUPABASE_PUBLISHABLE_KEY) {
    throw new Error("Faltan las llaves del Supabase local. Corre las pruebas con: npm run test:integracion");
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });

  // wrangler.jsonc sirve ./out: si no se compiló el sitio, basta una página vacía (las pruebas solo usan /api)
  const out = path.join(ROOT, "out");
  if (!fs.existsSync(path.join(out, "index.html"))) {
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, "index.html"), "<!doctype html><title>ci</title>");
  }

  const mocks = await iniciarSimuladores(MOCK_PORT);

  const persist = path.join(TMP, "wrangler");
  wrangler(["d1", "execute", "onetrue-outbox-pruebas", "--local", "--persist-to", persist, "--file", "worker/outbox.sql"]);

  const envFile = path.join(TMP, "worker.env");
  fs.writeFileSync(envFile, Object.entries(WORKER_VARS).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");

  const log = fs.openSync(path.join(TMP, "wrangler-dev.log"), "w");
  const dev: ChildProcess = spawn(process.execPath, [
    WRANGLER, "dev", "--port", String(WORKER_PORT), "--ip", "127.0.0.1", "--persist-to", persist,
    "--env-file", envFile, "--test-scheduled", "--show-interactive-dev-session=false",
  ], { cwd: ROOT, stdio: ["ignore", log, log], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });

  // Espera a que el Worker responda y vea la base
  const hasta = Date.now() + 90_000;
  let ultimo = "";
  while (Date.now() < hasta) {
    if (dev.exitCode !== null) break;
    try {
      const r = await fetch(`${WORKER}/api/health`);
      if (r.ok) { ultimo = ""; break; }
      ultimo = `${r.status} ${await r.text()}`;
    } catch (e) { ultimo = String(e); }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (ultimo || dev.exitCode !== null) {
    const salida = fs.readFileSync(path.join(TMP, "wrangler-dev.log"), "utf8").slice(-3000);
    await teardown(dev, mocks);
    throw new Error(`El Worker no arrancó (${ultimo || `salió con ${dev.exitCode}`}).\n${salida}`);
  }

  return () => teardown(dev, mocks);
}

async function teardown(dev: ChildProcess, mocks: { close: (cb: () => void) => void }) {
  if (dev.pid && dev.exitCode === null) {
    // wrangler abre workerd como proceso hijo: hay que cerrar el árbol completo
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/pid", String(dev.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* ya cerró */ }
    } else {
      dev.kill("SIGTERM");
    }
  }
  await new Promise<void>((r) => mocks.close(() => r()));
}
