/** Seguridad de la base y del panel: nadie entra sin sesión, cada rol solo hace lo suyo. */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { api, pool, sql } from "./ayudas";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "./entorno";

afterAll(() => pool.end());

/** Miembro del equipo con TOTP ya vinculado y una sesión válida. Devuelve el hash de la sesión. */
async function sesion(role: string, opciones: { activo?: boolean } = {}) {
  const id = randomUUID();
  const email = `ci-${role}-${id.slice(0, 6)}@ci.test`;
  await sql("insert into auth.users (id, email, aud, role) values ($1, $2, 'authenticated', 'authenticated')", [id, email]);
  await sql(
    "insert into onetrue.staff (user_id, name, email, role, active, mfa_enrolled_at) values ($1, $2, $3, $4, true, now())",
    [id, `CI ${role}`, email, role],
  );
  const hash = createHash("sha256").update(randomBytes(32)).digest("hex");
  await sql("select public.admin_session_create($1, 'aal2', $2, 'ci', 'vitest')", [id, hash]);
  if (opciones.activo === false) await sql("update onetrue.staff set active = false where user_id = $1", [id]);
  return hash;
}

/** Llama una función del panel como lo hace el Worker y devuelve el error de Postgres, si hubo. */
async function panel(fn: string, args: unknown[]) {
  const ph = args.map((_, i) => `$${i + 1}`).join(", ");
  try {
    await sql(`select public.${fn}(${ph})`, args);
    return "ok";
  } catch (e) {
    return (e as Error).message;
  }
}

describe("API pública de la base", () => {
  it("con la llave publicable no se puede llamar ninguna función de la tienda ni del panel", async () => {
    for (const fn of ["shop_catalog", "shop_create_order", "confirm_payment", "checkout_get_order", "admin_shop_orders", "ops_ping"]) {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
        method: "POST",
        headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "content-type": "application/json" },
        body: "{}",
      });
      expect(r.status, fn).toBeGreaterThanOrEqual(400);
    }
  });

  it("con la llave publicable no se leen tablas (RLS)", async () => {
    for (const t of ["orders", "payments", "staff", "customers"]) {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${t}?select=*`, {
        headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "accept-profile": "onetrue" },
      });
      const filas = r.ok ? await r.json() : [];
      expect(Array.isArray(filas) ? filas.length : 0, t).toBe(0);
    }
  });
});

describe("panel: sesiones y roles (require_staff)", () => {
  it("sin sesión, con sesión inventada o de alguien desactivado → unauthorized", async () => {
    expect(await panel("admin_shop_orders", [null])).toBe("unauthorized");
    expect(await panel("admin_shop_orders", ["no-es-hash"])).toBe("unauthorized");
    expect(await panel("admin_shop_orders", ["a".repeat(64)])).toBe("unauthorized");
    expect(await panel("admin_shop_orders", [await sesion("ops", { activo: false })])).toBe("unauthorized");
  });

  it("sesión vencida o cerrada → unauthorized", async () => {
    const vencida = await sesion("admin");
    await sql("update onetrue.staff_sessions set expires_at = now() - interval '1 second' where token_hash = $1", [vencida]);
    expect(await panel("admin_shop_orders", [vencida])).toBe("unauthorized");

    const inactiva = await sesion("admin");
    await sql("update onetrue.staff_sessions set last_seen_at = now() - interval '31 minutes' where token_hash = $1", [inactiva]);
    expect(await panel("admin_shop_orders", [inactiva])).toBe("unauthorized");

    const cerrada = await sesion("admin");
    await sql("select public.admin_logout($1)", [cerrada]);
    expect(await panel("admin_shop_orders", [cerrada])).toBe("unauthorized");
  });

  it("cada rol solo hace lo suyo", async () => {
    const readonly = await sesion("readonly");
    const ops = await sesion("ops");
    const admin = await sesion("admin");

    // Inventario: desde readonly
    expect(await panel("admin_inventory", [readonly])).toBe("ok");
    // Pedidos con datos del comprador: desde ops
    expect(await panel("admin_shop_orders", [readonly])).toBe("forbidden");
    expect(await panel("admin_shop_orders", [ops])).toBe("ok");
    // Exportar y personal: solo admin
    expect(await panel("admin_shop_export", [ops])).toBe("forbidden");
    expect(await panel("admin_shop_export", [admin])).toBe("ok");
    expect(await panel("admin_staff_list", [ops])).toBe("forbidden");
    expect(await panel("admin_staff_list", [admin])).toBe("ok");
  });

  it("un admin no puede ascender a nadie a owner", async () => {
    const admin = await sesion("admin");
    const id = randomUUID();
    await sql("insert into auth.users (id, email, aud, role) values ($1, $2, 'authenticated', 'authenticated')", [id, `ci-nuevo-${id.slice(0, 6)}@ci.test`]);
    expect(await panel("admin_staff_add", [admin, id, `ci-nuevo-${id.slice(0, 6)}@ci.test`, "CI Nuevo", "owner"])).not.toBe("ok");
  });
});

describe("panel por el Worker", () => {
  const RUTAS = ["/api/admin/me", "/api/admin/shop/orders", "/api/admin/shop/export", "/api/admin/staff", "/api/admin/alerts", "/api/admin/mails"];
  const PANEL = { "x-ot-admin": "1" };

  it("anti-CSRF: sin el encabezado del panel o desde otro sitio → 403", async () => {
    for (const ruta of RUTAS) expect((await api(ruta)).status, ruta).toBe(403);
    expect((await api("/api/admin/me", { headers: { ...PANEL, origin: "https://otro-sitio.com" } })).status).toBe(403);
    const login = await api("/api/admin/login", { method: "POST", headers: { origin: "https://otro-sitio.com", ...PANEL }, body: "{}" });
    expect(login.status).toBe(403);
  });

  it("sin cookie de sesión todas las rutas responden 401", async () => {
    for (const ruta of RUTAS) expect((await api(ruta, { headers: PANEL })).status, ruta).toBe(401);
  });

  it("una cookie inventada tampoco entra", async () => {
    const r = await api("/api/admin/me", { headers: { ...PANEL, cookie: `__Host-ot_admin=${randomBytes(32).toString("base64url")}` } });
    expect(r.status).toBe(401);
  });
});

describe("consistencia", () => {
  it("los contadores de reservas cuadran con los pedidos (0014)", async () => {
    // Devuelve solo las filas descuadradas
    expect(await sql("select * from public.ops_counters_check()")).toEqual([]);
  });
});
