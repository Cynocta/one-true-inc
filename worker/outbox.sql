-- Cola de webhooks de Wompi en Cloudflare D1 (worker/outbox.ts). Se puede correr varias veces.
--   npx wrangler d1 execute <base> --remote --file worker/outbox.sql
create table if not exists wompi_events (
  id          text primary key,          -- <id de transacción>:<estado>
  reference   text not null,
  received_at text not null,             -- ISO 8601 UTC
  body        text not null,             -- evento completo, tal como llegó (firma ya verificada)
  applied_at  text,                      -- null = falta aplicarlo en Postgres
  attempts    integer not null default 0,
  note        text
);
create index if not exists wompi_events_pending on wompi_events (applied_at, received_at);
create index if not exists wompi_events_reference on wompi_events (reference);
