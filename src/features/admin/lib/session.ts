/**
 * Llamadas del panel a /api/admin/* (worker/admin.ts).
 * La sesión vive en una cookie HttpOnly que este código no puede leer: aquí no hay tokens.
 * Toda llamada lleva x-ot-admin: 1 (el Worker rechaza las que no lo traen).
 */

export type Role = "owner" | "admin" | "ops" | "door" | "readonly";
export interface Me { name: string; email: string; role: Role }

export const ROLE_LABEL: Record<Role, string> = {
  owner: "Cynocta (dueño)",
  admin: "Administrador",
  ops: "Operación",
  door: "Puerta",
  readonly: "Solo lectura",
};

export class AdminError extends Error {
  constructor(public code: string, public status: number) { super(code); }
}

/** Se dispara cuando el servidor dice que la sesión ya no vale (venció o la cerraron) */
export const SESSION_LOST = "ot-admin-session-lost";

export async function adminFetch<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api/admin${path}`, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "x-ot-admin": "1", ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new AdminError("network", 0);
  }
  const data = (await r.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!r.ok) {
    const code = data?.error ?? "server";
    if (r.status === 401 && path !== "/login" && path !== "/totp" && path !== "/me") window.dispatchEvent(new Event(SESSION_LOST));
    throw new AdminError(code, r.status);
  }
  return data as T;
}

export const AUTH_ERRORS: Record<string, string> = {
  credentials: "Correo o contraseña incorrectos.",
  locked: "Demasiados intentos fallidos. Espera 15 minutos y vuelve a intentar.",
  code: "Código incorrecto. Revisa la hora del celular y usa el código actual.",
  expired: "Pasaron más de 5 minutos. Vuelve a ingresar tu contraseña.",
  mfa_blocked: "Tu cuenta no tiene la app autenticadora vinculada. Pide a un administrador que la habilite.",
  mfa_required: "Falta verificar el código de la app autenticadora.",
  config: "El panel todavía no está configurado en este ambiente.",
  network: "Sin conexión. Revisa tu internet.",
  weak_password: "La contraseña nueva debe tener al menos 12 caracteres y ser distinta de la actual.",
  forbidden: "Tu rol no permite hacer esto.",
  self: "No puedes cambiar tu propio rol ni desactivarte.",
  last_owner: "Debe quedar al menos un dueño activo.",
  exists: "Ya existe una cuenta con ese correo.",
  invalid: "Revisa los datos.",
  server: "Algo falló. Intenta de nuevo; el equipo ya recibió una alerta.",
};

export const authMessage = (e: unknown) => AUTH_ERRORS[e instanceof AdminError ? e.code : "server"] ?? AUTH_ERRORS.server;
