/**
 * Valores del entorno de pruebas automáticas. Todo es local y de mentira: ninguna llave de aquí
 * existe en Wompi, Resend, Telegram ni Supabase reales.
 *
 * Supabase local (tests/supabase, `supabase start`): las llaves las pone scripts/pruebas-integracion.sh
 * en el ambiente, leídas de `supabase status` (no se escriben aquí).
 */
export const WORKER_PORT = Number(process.env.WORKER_PORT ?? 8788);
export const MOCK_PORT = Number(process.env.MOCK_PORT ?? 8799);
export const WORKER = `http://127.0.0.1:${WORKER_PORT}`;
export const MOCK = `http://127.0.0.1:${MOCK_PORT}`;

export const DB_URL = process.env.DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
export const SUPABASE_URL = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
export const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY ?? "";
export const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY ?? "";

export const SECRETS = {
  WOMPI_PUBLIC_KEY: "pub_test_ci",
  WOMPI_INTEGRITY_SECRET: "test_integrity_ci",
  WOMPI_EVENTS_SECRET: "test_events_ci",
  WOMPI_PRIVATE_KEY: "prv_test_ci",
  // whsec_ + base64 de 24 bytes
  RESEND_WEBHOOK_SECRET: "whsec_" + Buffer.from("onetrue-ci-resend-secret").toString("base64"),
  ADMIN_SESSION_SECRET: Buffer.from("onetrue-ci-admin-session-secret!").toString("base64"),
  PAYPAL_CLIENT_ID: "ci-paypal-client",
  PAYPAL_CLIENT_SECRET: "ci-paypal-secret",
  PAYPAL_WEBHOOK_ID: "WH-CI",
};

/** Variables que recibe el Worker en `wrangler dev` (reemplazan las de wrangler.jsonc). */
export const WORKER_VARS: Record<string, string> = {
  SUPABASE_URL,
  SUPABASE_SECRET_KEY,
  SUPABASE_PUBLISHABLE_KEY,
  WOMPI_API_URL: `${MOCK}/wompi`,
  PAYPAL_API_URL: `${MOCK}/paypal`,
  ...SECRETS,
  ALERT_ENV: "ci",
  ALERT_TELEGRAM_API: `${MOCK}/telegram`,
  ALERT_TELEGRAM_TOKEN: "ci-token",
  ALERT_TELEGRAM_CHAT: "-100",
  RESEND_API_URL: `${MOCK}/resend`,
  RESEND_API_KEY: "re_ci",
  SITE_URL: WORKER,
  MAIL_FROM: "One True <pedidos@ci.test>",
  MAIL_REPLY_TO: "",
  ONETRUE_SALES_EMAIL: "ventas@ci.test",
  MAIL_REDIRECT_TO: "",
  TURNSTILE_SECRET_KEY: "",
  IP_SALT: "ci",
};
