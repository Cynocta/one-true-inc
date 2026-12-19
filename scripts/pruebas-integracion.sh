#!/usr/bin/env bash
# Pruebas de integración (docs/plan-ci-pruebas.md, fase 1). Lo mismo en el PC (Git Bash) y en GitHub Actions.
#
#  1. Supabase local (tests/supabase): Postgres, PostgREST, GoTrue y Kong en Docker. Sin Studio, Storage ni Realtime.
#  2. Base desde cero con TODAS las migraciones y semillas (npm run db:bundle), como un proyecto nuevo.
#  3. Vitest arranca el Worker (wrangler dev) contra esa base, con Wompi, Resend y Telegram simulados.
#
# Uso:  npm run test:integracion            deja Supabase prendido (la siguiente corrida es más rápida)
#       npm run test:integracion -- --stop  lo apaga al terminar
# Requiere Docker. No toca ninguna base real: todo es local.
set -euo pipefail
cd "$(dirname "$0")/.."

WORKDIR=tests/supabase
DB_CONTAINER=supabase_db_onetrue-ci
STOP=0
for a in "$@"; do [ "$a" = "--stop" ] && STOP=1; done

echo "▶ Supabase local"
npx --yes supabase start --workdir "$WORKDIR" \
  -x realtime,storage-api,imgproxy,studio,mailpit,postgres-meta,edge-runtime,logflare,vector,supavisor >/dev/null

echo "▶ Base desde cero con todas las migraciones"
npx --yes supabase db reset --workdir "$WORKDIR" --no-seed >/dev/null
node scripts/sql-bundle.mjs >/dev/null
docker exec -i "$DB_CONTAINER" psql -U postgres -d postgres -q -v ON_ERROR_STOP=1 \
  < supabase/.bundle/entorno-completo.sql > /dev/null 2> tests-sql.log || { cat tests-sql.log; rm -f tests-sql.log; exit 1; }
grep -v "^NOTICE" tests-sql.log || true
rm -f tests-sql.log
TABLAS=$(docker exec "$DB_CONTAINER" psql -U postgres -tAc "select count(*) from information_schema.tables where table_schema='onetrue'")
echo "  esquema onetrue: $TABLAS tablas"

# Llaves del Supabase local (fijas de la CLI, pero se leen por si cambian)
eval "$(npx --yes supabase status --workdir "$WORKDIR" -o env | grep -E '^(DB_URL|API_URL|SECRET_KEY|PUBLISHABLE_KEY)=' | sed 's/^/export SB_/')"
export DB_URL="$SB_DB_URL" SUPABASE_URL="$SB_API_URL" SUPABASE_SECRET_KEY="$SB_SECRET_KEY" SUPABASE_PUBLISHABLE_KEY="$SB_PUBLISHABLE_KEY"

echo "▶ Pruebas"
set +e
npx vitest run --project integracion
CODE=$?
set -e

if [ "$CODE" -ne 0 ] && [ -f tests/.tmp/wrangler-dev.log ]; then
  echo "── últimas líneas de wrangler dev ──"
  tail -40 tests/.tmp/wrangler-dev.log
fi
[ "$STOP" = 1 ] && npx --yes supabase stop --workdir "$WORKDIR" --no-backup >/dev/null
exit "$CODE"
