/** Utilidades compartidas del Worker (index.ts, admin.ts). */
import { notify, supabaseHeaders } from "./ops";

export const json = (data: unknown, status = 200, cache = "no-store") =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8", "cache-control": cache, "x-content-type-options": "nosniff",
      "x-frame-options": "DENY", "referrer-policy": "no-referrer",
    },
  });

/** Llama una función de Postgres por la API REST de Supabase con la llave secreta. */
export async function rpc(env: Env, fn: string, args: Record<string, unknown>): Promise<Response> {
  try {
    return await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: supabaseHeaders(env),
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    // Sin conexión con la base (caída, DNS, tiempo agotado)
    await notify(env, { code: "api.supabase_down", key: "connection", message: `${fn}: ${String(e).slice(0, 200)}` });
    throw e;
  }
}

export function clean(v: string | undefined, max: number): string | null {
  const s = (v ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return s ? s.slice(0, max) : null;
}

export async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
