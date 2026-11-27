/**
 * Acceso al panel /admin (docs/panel-seguridad.md).
 *
 *  POST  /api/admin/login         correo + contraseña → pide el código TOTP (o vincular la app la primera vez)
 *  POST  /api/admin/totp          código de 6 dígitos → sesión del panel
 *  POST  /api/admin/logout
 *  GET   /api/admin/me
 *  POST  /api/admin/password      cambiar la propia contraseña (pide la actual)
 *  GET   /api/admin/staff         personal (admin u owner)
 *  POST  /api/admin/staff         invitar: crea el usuario en Supabase Auth con contraseña temporal
 *  PATCH /api/admin/staff/:id     rol, activar/desactivar, reiniciar TOTP
 *  GET   /api/admin/shop/orders?filter=&q=&page=      pedidos de la tienda (ops+)
 *  GET   /api/admin/shop/orders/:id                   detalle con datos del comprador (ops+, bitácora)
 *  POST  /api/admin/shop/orders/:id/fulfillment       despacho: preparing | shipped | delivered | returned
 *  POST  /api/admin/shop/orders/:id/resolve           cerrar revisión con nota (admin+)
 *  POST  /api/admin/shop/orders/:id/refund            registrar devolución hecha en Wompi (admin+)
 *  GET   /api/admin/shop/export                       pedidos pagados para Excel (admin+, bitácora)
 *  GET   /api/admin/shop/inventory                    stock por talla y preventa (readonly+)
 *  PATCH /api/admin/shop/inventory/:sku               fijar stock (ops+) o cupo de preventa (admin+)
 *  GET   /api/admin/alerts[?all=1]  ·  POST /api/admin/alerts/:id/resolve   (admin+)
 *  GET   /api/admin/mails?filter=&q=&page=  ·  GET /api/admin/mails/:id   correos enviados (ops+)
 *
 * Seguridad:
 *  - Supabase Auth verifica contraseña y TOTP; sus tokens NUNCA llegan al navegador. Entre la contraseña
 *    y el código, el token aal1 viaja cifrado (AES-GCM) en una cookie HttpOnly de 5 minutos.
 *  - La sesión del panel es un token aleatorio de 256 bits en la cookie __Host-ot_admin
 *    (HttpOnly, Secure, SameSite=Strict). La base solo guarda su SHA-256 y valida sesión + rol en
 *    cada función (onetrue.require_staff), así que el Worker no es la única barrera.
 *  - Toda llamada exige el encabezado x-ot-admin (un sitio ajeno no puede mandarlo sin permiso CORS)
 *    y, si hay Origin, que sea el nuestro.
 *  - Mensaje de error idéntico para "no existe", "contraseña mala" y "no es personal".
 *
 * Config: SUPABASE_PUBLISHABLE_KEY (variable: sb_publishable_… o la anon del VPS)
 * Secreto: ADMIN_SESSION_SECRET (32+ bytes aleatorios en base64; cifra la cookie del paso TOTP)
 */
import { json, rpc, sha256 } from "./lib";
import { sendOrderMail } from "./mail";
import { notify, supabaseHeaders } from "./ops";

declare global {
  interface Env {
    SUPABASE_PUBLISHABLE_KEY?: string;
    ADMIN_SESSION_SECRET?: string;
  }
}

const SESSION = "__Host-ot_admin";
const PRE = "__Host-ot_mfa";
const SESSION_MAX_AGE = 12 * 60 * 60;
const PRE_MAX_AGE = 5 * 60;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = ["owner", "admin", "ops", "door", "readonly"];

const ERRORS: Record<string, number> = {
  unauthorized: 401, forbidden: 403, locked: 429, mfa_required: 403, self: 409, last_owner: 409, not_found: 404, name: 422,
  not_paid: 409, in_review: 409, transition: 409, tracking: 422, note: 422, not_in_review: 409, stock: 422, below_taken: 409,
};
const FULFILL = ["unfulfilled", "preparing", "shipped", "delivered", "returned"];
const FILTERS = ["despachar", "enviados", "revision", "pendientes", "todos"];
const SKU_RE = /^[A-Z0-9-]{2,40}$/;

type Pre = { t: string; u: string; e: string; f: string; m: "verify" | "enroll"; x: number };

/** Devuelve null si la ruta no es del panel. */
export async function adminRoute(req: Request, url: URL, env: Env): Promise<Response | null> {
  const path = url.pathname.replace(/\/+$/, "");
  if (!path.startsWith("/api/admin")) return null;

  // Anti-CSRF: encabezado propio obligatorio + Origin nuestro si viene
  const origin = req.headers.get("origin");
  if (req.headers.get("x-ot-admin") !== "1" || (origin && origin !== url.origin)) return deny(403, "origin");
  if (!env.SUPABASE_SECRET_KEY || !env.SUPABASE_PUBLISHABLE_KEY || !env.ADMIN_SESSION_SECRET) return deny(503, "config");

  const m = req.method;
  if (path === "/api/admin/login" && m === "POST") return login(req, env);
  if (path === "/api/admin/totp" && m === "POST") return totp(req, env);
  if (path === "/api/admin/logout" && m === "POST") return logout(req, env);
  if (path === "/api/admin/me" && m === "GET") return call(req, env, "admin_me", {});
  if (path === "/api/admin/password" && m === "POST") return changePassword(req, env);
  if (path === "/api/admin/staff" && m === "GET") return call(req, env, "admin_staff_list", {});
  if (path === "/api/admin/staff" && m === "POST") return addStaff(req, env);
  const st = path.match(/^\/api\/admin\/staff\/([^/]+)$/);
  if (st && m === "PATCH") return updateStaff(req, st[1], env);
  const shop = await shopRoute(req, path, url, env);
  if (shop) return shop;
  return deny(404, "not_found");
}

/* ---------------------------------------------------------------------- */
/* Inicio de sesión                                                        */
/* ---------------------------------------------------------------------- */

async function login(req: Request, env: Env): Promise<Response> {
  const body = await readJson<{ email?: string; password?: string }>(req);
  const email = String(body?.email ?? "").trim().toLowerCase().slice(0, 254);
  const password = String(body?.password ?? "");
  if (!EMAIL_RE.test(email) || password.length < 1 || password.length > 200) return deny(401, "credentials");
  const ip = await ipHash(req, env);

  const gate = await rpc(env, "admin_login_gate", { p_email: email, p_ip_hash: ip });
  if (!gate.ok) return rpcError(gate, env, { email });

  const tok = await auth(env, "/token?grant_type=password", { method: "POST", body: { email, password } });
  if (!tok.ok) return failed(env, email, ip, "password");
  const session = (await tok.json()) as { access_token: string; user: { id: string; factors?: { id: string; factor_type: string; status: string }[] } };
  const user = session.user;

  const staffRes = await rpc(env, "admin_staff_for_login", { p_user_id: user.id });
  const staff = staffRes.ok ? ((await staffRes.json()) as { allow_mfa_enroll: boolean; name: string } | null) : null;
  if (!staff) {
    await auth(env, "/logout", { method: "POST", token: session.access_token });
    return failed(env, email, ip, "not_staff");
  }

  const factors = user.factors ?? [];
  const verified = factors.find((f) => f.factor_type === "totp" && f.status === "verified");
  if (verified) {
    return withCookie(json({ step: "totp" }), await preCookie(env, { t: session.access_token, u: user.id, e: email, f: verified.id, m: "verify" }));
  }

  if (!staff.allow_mfa_enroll) {
    await rpc(env, "admin_login_record", { p_email: email, p_ip_hash: ip, p_ok: false, p_reason: "mfa_blocked" });
    await notify(env, { code: "auth.mfa_blocked", key: email, data: { correo: email } });
    await auth(env, "/logout", { method: "POST", token: session.access_token });
    return deny(403, "mfa_blocked");
  }

  // Primera vez (o TOTP reiniciado por un admin): vincular la app autenticadora
  for (const f of factors.filter((x) => x.status !== "verified")) {
    await auth(env, `/factors/${f.id}`, { method: "DELETE", token: session.access_token });
  }
  const enr = await auth(env, "/factors", {
    method: "POST", token: session.access_token,
    body: { factor_type: "totp", friendly_name: `Panel One True ${new Date().toISOString().slice(0, 16)}`, issuer: "One True" },
  });
  if (!enr.ok) {
    console.error("enroll", enr.status, (await enr.text()).slice(0, 200));
    return deny(502, "server");
  }
  const factor = (await enr.json()) as { id: string; totp: { qr_code: string; secret: string; uri: string } };
  // GoTrue entrega el SVG crudo (o ya como data:). Se manda como data: para un <img>, donde un SVG no ejecuta scripts.
  const qr = factor.totp.qr_code.startsWith("data:")
    ? factor.totp.qr_code
    : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(factor.totp.qr_code)}`;
  return withCookie(
    json({ step: "enroll", qr, secret: factor.totp.secret }),
    await preCookie(env, { t: session.access_token, u: user.id, e: email, f: factor.id, m: "enroll" }),
  );
}

async function totp(req: Request, env: Env): Promise<Response> {
  const pre = await readPre(req, env);
  if (!pre) return withCookie(deny(401, "expired"), clearCookie(PRE));
  const body = await readJson<{ code?: string }>(req);
  const code = String(body?.code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return deny(422, "code");
  const ip = await ipHash(req, env);

  const gate = await rpc(env, "admin_login_gate", { p_email: pre.e, p_ip_hash: ip });
  if (!gate.ok) return rpcError(gate, env, { email: pre.e });

  const ch = await auth(env, `/factors/${pre.f}/challenge`, { method: "POST", token: pre.t });
  if (!ch.ok) return withCookie(deny(401, "expired"), clearCookie(PRE));
  const { id: challengeId } = (await ch.json()) as { id: string };
  const vr = await auth(env, `/factors/${pre.f}/verify`, { method: "POST", token: pre.t, body: { challenge_id: challengeId, code } });
  if (!vr.ok) return failed(env, pre.e, ip, "totp", "code");
  const verified = (await vr.json()) as { access_token: string };

  // Lo que diga el token emitido por Supabase Auth (lo recibimos nosotros, servidor a servidor)
  const claims = jwtClaims(verified.access_token);
  if (claims?.aal !== "aal2" || claims?.sub !== pre.u) return deny(401, "mfa_required");

  if (pre.m === "enroll") {
    const en = await rpc(env, "admin_mfa_enrolled", { p_user_id: pre.u });
    if (!en.ok) return rpcError(en, env, {});
    await notify(env, { code: "auth.mfa_enrolled", key: pre.e, data: { correo: pre.e } });
  }

  const token = randomToken();
  const created = await rpc(env, "admin_session_create", {
    p_user_id: pre.u, p_aal: "aal2", p_token_hash: await sha256(token), p_ip_hash: ip,
    p_user_agent: (req.headers.get("user-agent") ?? "").slice(0, 300),
  });
  if (!created.ok) return rpcError(created, env, {});
  const me = (await created.json()) as { name: string; role: string; email: string; new_ip: boolean };
  await rpc(env, "admin_login_record", { p_email: pre.e, p_ip_hash: ip, p_ok: true, p_reason: "ok" });
  // No usamos los tokens de Supabase después de esto: se revocan
  await auth(env, "/logout", { method: "POST", token: verified.access_token });
  if (me.new_ip && pre.m === "verify") {
    await notify(env, { code: "auth.new_ip_login", key: `${pre.e}|${ip}`, data: { correo: pre.e, rol: me.role } });
  }

  const res = json({ ok: true, me: { name: me.name, role: me.role, email: me.email } });
  res.headers.append("set-cookie", cookie(SESSION, token, SESSION_MAX_AGE));
  res.headers.append("set-cookie", clearCookie(PRE));
  return res;
}

async function logout(req: Request, env: Env): Promise<Response> {
  const s = await sessionHash(req);
  if (s) await rpc(env, "admin_logout", { p_session: s });
  const res = json({ ok: true });
  res.headers.append("set-cookie", clearCookie(SESSION));
  res.headers.append("set-cookie", clearCookie(PRE));
  return res;
}

async function changePassword(req: Request, env: Env): Promise<Response> {
  const s = await sessionHash(req);
  const meRes = await rpc(env, "admin_me", { p_session: s });
  if (!meRes.ok) return rpcError(meRes, env, {});
  const me = (await meRes.json()) as { user_id: string; email: string };
  const body = await readJson<{ current?: string; next?: string }>(req);
  const current = String(body?.current ?? "");
  const next = String(body?.next ?? "");
  if (next.length < 12 || next.length > 200 || next === current) return deny(422, "weak_password");
  const ip = await ipHash(req, env);

  const gate = await rpc(env, "admin_login_gate", { p_email: me.email, p_ip_hash: ip });
  if (!gate.ok) return rpcError(gate, env, { email: me.email });
  const tok = await auth(env, "/token?grant_type=password", { method: "POST", body: { email: me.email, password: current } });
  if (!tok.ok) return failed(env, me.email, ip, "password_change", "credentials");
  await auth(env, "/logout", { method: "POST", token: ((await tok.json()) as { access_token: string }).access_token });

  const up = await auth(env, `/admin/users/${me.user_id}`, { method: "PUT", admin: true, body: { password: next } });
  if (!up.ok) {
    const t = await up.text();
    return deny(422, /weak|pwned|leaked|length/i.test(t) ? "weak_password" : "server");
  }
  await rpc(env, "admin_password_changed", { p_session: s });
  await notify(env, { code: "auth.password_changed", key: me.email, data: { correo: me.email } });
  return json({ ok: true });
}

/* ---------------------------------------------------------------------- */
/* Personal                                                                */
/* ---------------------------------------------------------------------- */

async function addStaff(req: Request, env: Env): Promise<Response> {
  const s = await sessionHash(req);
  const meRes = await rpc(env, "admin_me", { p_session: s });
  if (!meRes.ok) return rpcError(meRes, env, {});
  const me = (await meRes.json()) as { role: string; email: string };
  if (!["owner", "admin"].includes(me.role)) return deny(403, "forbidden");

  const body = await readJson<{ email?: string; name?: string; role?: string }>(req);
  const email = String(body?.email ?? "").trim().toLowerCase().slice(0, 254);
  const name = String(body?.name ?? "").trim().slice(0, 80);
  const role = String(body?.role ?? "");
  if (!EMAIL_RE.test(email) || name.length < 2 || !ROLES.includes(role)) return deny(422, "invalid");

  // Contraseña temporal fuerte; se muestra una sola vez a quien invita
  const temp = tempPassword();
  const cu = await auth(env, "/admin/users", { method: "POST", admin: true, body: { email, password: temp, email_confirm: true } });
  if (!cu.ok) {
    const t = await cu.text();
    return deny(/already|exists|registered/i.test(t) ? 409 : 502, /already|exists|registered/i.test(t) ? "exists" : "server");
  }
  const user = (await cu.json()) as { id: string };
  const add = await rpc(env, "admin_staff_add", { p_session: s, p_user_id: user.id, p_email: email, p_name: name, p_role: role });
  if (!add.ok) {
    await auth(env, `/admin/users/${user.id}`, { method: "DELETE", admin: true }); // deshacer
    return rpcError(add, env, {});
  }
  await notify(env, { code: "auth.staff_changed", key: `add|${email}`, data: { accion: "alta", correo: email, rol: role, por: me.email } });
  return json({ ok: true, user_id: user.id, temp_password: temp }, 201);
}

async function updateStaff(req: Request, id: string, env: Env): Promise<Response> {
  if (!UUID_RE.test(id)) return deny(404, "not_found");
  const s = await sessionHash(req);
  const body = await readJson<{ role?: string; active?: boolean; resetMfa?: boolean }>(req);
  const role = body?.role !== undefined ? String(body.role) : null;
  if (role !== null && !ROLES.includes(role)) return deny(422, "invalid");
  const active = typeof body?.active === "boolean" ? body.active : null;
  const resetMfa = body?.resetMfa === true;

  const r = await rpc(env, "admin_staff_update", { p_session: s, p_user_id: id, p_role: role, p_active: active, p_reset_mfa: resetMfa });
  if (!r.ok) return rpcError(r, env, {});
  const target = (await r.json()) as { email: string };

  // Lo mismo en Supabase Auth: desactivar = bloquear la cuenta; reiniciar TOTP = borrar sus factores
  if (active !== null) {
    await auth(env, `/admin/users/${id}`, { method: "PUT", admin: true, body: { ban_duration: active ? "none" : "876000h" } });
  }
  if (resetMfa) {
    const fr = await auth(env, `/admin/users/${id}/factors`, { method: "GET", admin: true });
    if (fr.ok) {
      for (const f of (await fr.json()) as { id: string }[]) {
        await auth(env, `/admin/users/${id}/factors/${f.id}`, { method: "DELETE", admin: true });
      }
    }
  }
  const me = await rpc(env, "admin_me", { p_session: s }).then((x) => (x.ok ? x.json() : null)) as { email?: string } | null;
  await notify(env, {
    code: "auth.staff_changed", key: `update|${id}|${Date.now()}`,
    data: { correo: target.email, ...(role ? { rol: role } : {}), ...(active !== null ? { activo: active } : {}), ...(resetMfa ? { totp: "reiniciado" } : {}), por: me?.email ?? "?" },
  });
  return json({ ok: true });
}

/* ---------------------------------------------------------------------- */
/* Tienda: pedidos, despacho, inventario y alertas                         */
/* ---------------------------------------------------------------------- */

async function shopRoute(req: Request, path: string, url: URL, env: Env): Promise<Response | null> {
  const m = req.method;
  const q = url.searchParams;
  if (path === "/api/admin/shop/orders" && m === "GET") {
    const filter = FILTERS.includes(q.get("filter") ?? "") ? q.get("filter") : "despachar";
    const page = Math.max(0, Math.min(Number.parseInt(q.get("page") ?? "0", 10) || 0, 1000));
    return call(req, env, "admin_shop_orders", { p_filter: filter, p_search: (q.get("q") ?? "").slice(0, 80) || null, p_limit: 50, p_offset: page * 50 });
  }
  const order = path.match(/^\/api\/admin\/shop\/orders\/([^/]+)(?:\/(fulfillment|resolve|refund))?$/);
  if (order) {
    if (!UUID_RE.test(order[1])) return deny(404, "not_found");
    if (!order[2] && m === "GET") return call(req, env, "admin_shop_order", { p_id: order[1] });
    if (order[2] === "fulfillment" && m === "POST") {
      const b = await readJson<{ status?: string; carrier?: string; tracking?: string; note?: string }>(req);
      if (!FULFILL.includes(String(b?.status))) return deny(422, "transition");
      const res = await call(req, env, "admin_shop_fulfill", {
        p_id: order[1], p_status: b!.status, p_carrier: str(b?.carrier, 60), p_tracking: str(b?.tracking, 80), p_note: str(b?.note, 500),
      });
      // Enviado con guía → correo al comprador (una sola vez por pedido)
      if (res.ok && b!.status === "shipped") await sendOrderMail(env, order[1], "order_shipped");
      return res;
    }
    if (order[2] === "resolve" && m === "POST") {
      const b = await readJson<{ note?: string }>(req);
      return call(req, env, "admin_order_resolve", { p_id: order[1], p_note: str(b?.note, 500) });
    }
    if (order[2] === "refund" && m === "POST") {
      // La devolución del dinero se hace en el panel de Wompi; aquí se registra (admin+)
      const b = await readJson<{ note?: string; restock?: boolean }>(req);
      return call(req, env, "admin_order_refund", { p_id: order[1], p_note: str(b?.note, 500), p_restock: b?.restock !== false });
    }
  }
  if (path === "/api/admin/shop/export" && m === "GET") return call(req, env, "admin_shop_export", {});
  if (path === "/api/admin/shop/inventory" && m === "GET") return call(req, env, "admin_inventory", {});
  const inv = path.match(/^\/api\/admin\/shop\/inventory\/([^/]+)$/);
  if (inv && m === "PATCH") {
    const sku = decodeURIComponent(inv[1]).toUpperCase();
    if (!SKU_RE.test(sku)) return deny(404, "not_found");
    const b = await readJson<{ stock?: number | null; preorderLimit?: number }>(req);
    const clear = b?.stock === null;
    const stock = Number.isInteger(b?.stock) ? (b!.stock as number) : null;
    const limit = Number.isInteger(b?.preorderLimit) ? (b!.preorderLimit as number) : null;
    if (!clear && stock === null && limit === null) return deny(422, "stock");
    return call(req, env, "admin_inventory_set", { p_sku: sku, p_stock: stock, p_clear_stock: clear, p_preorder_limit: limit });
  }
  if (path === "/api/admin/alerts" && m === "GET") return call(req, env, "admin_alerts", { p_open_only: q.get("all") !== "1" });
  // Correos enviados (ops+). El detalle trae el contenido y queda en la bitácora.
  if (path === "/api/admin/mails" && m === "GET") {
    const filter = ["todos", "fallidos", "rebotados", "pendientes"].includes(q.get("filter") ?? "") ? q.get("filter") : "todos";
    const page = Math.max(0, Math.min(Number.parseInt(q.get("page") ?? "0", 10) || 0, 1000));
    return call(req, env, "admin_mails", { p_filter: filter, p_search: (q.get("q") ?? "").slice(0, 80) || null, p_limit: 50, p_offset: page * 50 });
  }
  const mail = path.match(/^\/api\/admin\/mails\/(\d{1,12})$/);
  if (mail && m === "GET") return call(req, env, "admin_mail", { p_id: Number(mail[1]) });
  const al = path.match(/^\/api\/admin\/alerts\/(\d{1,12})\/resolve$/);
  if (al && m === "POST") return call(req, env, "admin_alert_resolve", { p_id: Number(al[1]) });
  return null;
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/* ---------------------------------------------------------------------- */
/* Utilidades                                                              */
/* ---------------------------------------------------------------------- */

/** Llama una función del panel con el hash de la sesión de la cookie */
async function call(req: Request, env: Env, fn: string, args: Record<string, unknown>): Promise<Response> {
  const r = await rpc(env, fn, { p_session: await sessionHash(req), ...args });
  if (!r.ok) return rpcError(r, env, {});
  return json(await r.json());
}

async function rpcError(r: Response, env: Env, ctx: { email?: string }): Promise<Response> {
  const err = (await r.json().catch(() => ({}))) as { message?: string };
  const code = err.message ?? "";
  if (code === "locked" && ctx.email) await notify(env, { code: "auth.locked", key: ctx.email, data: { correo: ctx.email } });
  if (code in ERRORS) {
    const res = deny(ERRORS[code], code);
    if (code === "unauthorized") res.headers.append("set-cookie", clearCookie(SESSION));
    return res;
  }
  console.error("admin rpc", r.status, code);
  await notify(env, { code: r.status >= 500 ? "api.supabase_down" : "api.db_error", key: "admin", message: `panel → ${r.status} ${code.slice(0, 200)}` });
  return deny(502, "server");
}

/** Fallo de credenciales: se registra, se alerta si se repite y se responde siempre igual */
async function failed(env: Env, email: string, ip: string, reason: string, error = "credentials"): Promise<Response> {
  const r = await rpc(env, "admin_login_record", { p_email: email, p_ip_hash: ip, p_ok: false, p_reason: reason });
  const n = r.ok ? Number(await r.json()) : 0;
  if (n >= 5) await notify(env, { code: "auth.locked", key: email, data: { correo: email, fallos: n } });
  else if (n >= 3) await notify(env, { code: "auth.failed_logins", key: email, data: { correo: email, fallos: n } });
  return deny(401, error);
}

type AuthInit = { method: string; body?: unknown; token?: string; admin?: boolean };
/** Supabase Auth (GoTrue). admin = con la llave secreta; token = como el usuario. */
function auth(env: Env, path: string, init: AuthInit): Promise<Response> {
  const headers: Record<string, string> = init.admin
    ? supabaseHeaders(env)
    : { apikey: env.SUPABASE_PUBLISHABLE_KEY!, "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) };
  return fetch(`${env.SUPABASE_URL}/auth/v1${path}`, {
    method: init.method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(10_000),
  });
}

function jwtClaims(token: string): { sub?: string; aal?: string } | null {
  try {
    const part = token.split(".")[1];
    return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")));
  } catch { return null; }
}

const deny = (status: number, error: string) => json({ error }, status);

async function readJson<T>(req: Request): Promise<T | null> {
  if (Number(req.headers.get("content-length") || 0) > 4_000) return null;
  try { return (await req.json()) as T; } catch { return null; }
}

function getCookie(req: Request, name: string): string | null {
  const raw = req.headers.get("cookie") ?? "";
  for (const part of raw.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return null;
}

async function sessionHash(req: Request): Promise<string | null> {
  const t = getCookie(req, SESSION);
  return t && /^[A-Za-z0-9_-]{43}$/.test(t) ? sha256(t) : null;
}

const cookie = (name: string, value: string, maxAge: number) =>
  `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
const clearCookie = (name: string) => `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
function withCookie(res: Response, c: string): Response { res.headers.append("set-cookie", c); return res; }

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** 32 bytes aleatorios → 43 caracteres base64url */
const randomToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

/** Contraseña temporal de 24 caracteres sin ambiguos (0/O, 1/l) */
function tempPassword(): string {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const out: string[] = [];
  const buf = crypto.getRandomValues(new Uint8Array(64));
  for (const b of buf) { if (b < 232) out.push(abc[b % abc.length]); if (out.length === 24) break; }
  return out.join("");
}

async function aesKey(env: Env): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ot-admin-pre|${env.ADMIN_SESSION_SECRET}`));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Cookie del paso TOTP: token aal1 de Supabase cifrado con AES-GCM, vence en 5 minutos */
async function preCookie(env: Env, p: Omit<Pre, "x">): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify({ ...p, x: Date.now() + PRE_MAX_AGE * 1000 }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), data));
  const all = new Uint8Array(iv.length + ct.length);
  all.set(iv); all.set(ct, iv.length);
  return cookie(PRE, b64url(all), PRE_MAX_AGE);
}

async function readPre(req: Request, env: Env): Promise<Pre | null> {
  const raw = getCookie(req, PRE);
  if (!raw || raw.length > 4000) return null;
  try {
    const all = fromB64url(raw);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, await aesKey(env), all.slice(12));
    const p = JSON.parse(new TextDecoder().decode(pt)) as Pre;
    return p.x > Date.now() && UUID_RE.test(p.u) ? p : null;
  } catch { return null; }
}

async function ipHash(req: Request, env: Env): Promise<string> {
  return sha256((req.headers.get("cf-connecting-ip") || "0.0.0.0") + (env.IP_SALT || "onetrue-admin"));
}
