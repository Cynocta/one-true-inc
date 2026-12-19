#!/usr/bin/env bash
# Aplica las migraciones pendientes en el Supabase Cloud de PRUEBAS antes de desplegar (fase 2 de
# docs/plan-ci-pruebas.md). Lo corre GitHub Actions; también sirve a mano.
#
#   PRUEBAS_DB_URL=postgresql://...  bash scripts/migrar-pruebas.sh          aplica las pendientes
#   PRUEBAS_DB_URL=postgresql://...  bash scripts/migrar-pruebas.sh --plan   solo dice cuáles aplicaría
#
# - Lleva el registro en onetrue.migraciones_aplicadas (la crea si no existe; RLS activo, sin acceso público).
# - La primera vez, con la tabla vacía, marca como aplicadas las "base" de supabase/pruebas-migraciones.txt.
# - Salta las "omitir" de ese archivo.
# - Cada migración pendiente va en una sola transacción junto con su registro: si falla, no queda a medias
#   y el despliegue se detiene.
# - Se niega a correr contra la base de producción (api.onetrueinc.com / el VPS).
set -euo pipefail
cd "$(dirname "$0")/.."

PLAN=0
for a in "$@"; do [ "$a" = "--plan" ] && PLAN=1; done
: "${PRUEBAS_DB_URL:?Falta PRUEBAS_DB_URL (cadena de conexión del Supabase de pruebas)}"

case "$PRUEBAS_DB_URL" in
  *onetrueinc.com*|*187.4.215.164*) echo "✗ Eso parece la base de PRODUCCIÓN. Este script es solo para pruebas." >&2; exit 1 ;;
esac
if [ -n "${PRUEBAS_REF:-}" ] && [[ "$PRUEBAS_DB_URL" != *"$PRUEBAS_REF"* ]]; then
  echo "✗ La cadena de conexión no es del proyecto de pruebas ($PRUEBAS_REF)." >&2; exit 1
fi

LISTA=supabase/pruebas-migraciones.txt
psql_() { PGOPTIONS="-c client_min_messages=warning" psql "$PRUEBAS_DB_URL" -X -q -v ON_ERROR_STOP=1 "$@"; }

psql_ <<'SQL'
create table if not exists onetrue.migraciones_aplicadas (
  version    text primary key,
  archivo    text not null,
  origen     text not null check (origen in ('base', 'ci', 'manual')),
  aplicada_at timestamptz not null default now()
);
alter table onetrue.migraciones_aplicadas enable row level security;
revoke all on onetrue.migraciones_aplicadas from public, anon, authenticated;
SQL

if [ "$(psql_ -tAc 'select count(*) from onetrue.migraciones_aplicadas')" = "0" ]; then
  echo "▶ Registro vacío: se marca la línea base de $LISTA"
  for v in $(awk '$1 == "base" { print $2 }' "$LISTA"); do
    f=$(ls supabase/migrations/"$v"_*.sql 2>/dev/null | head -1)
    [ -n "$f" ] || { echo "✗ base $v: no existe en supabase/migrations" >&2; exit 1; }
    [ "$PLAN" = 1 ] && { echo "  (plan) base $v"; continue; }
    psql_ -c "insert into onetrue.migraciones_aplicadas (version, archivo, origen) values ('$v', '$(basename "$f")', 'base') on conflict do nothing"
  done
fi

APLICADAS=" $(psql_ -tAc "select string_agg(version, ' ') from onetrue.migraciones_aplicadas") "
OMITIR=" $(awk '$1 == "omitir" { printf "%s ", $2 }' "$LISTA") "
[ "$PLAN" = 1 ] && APLICADAS="$APLICADAS $(awk '$1 == "base" { printf "%s ", $2 }' "$LISTA")"

PENDIENTES=0
for f in $(ls supabase/migrations/[0-9][0-9][0-9][0-9]_*.sql | sort); do
  v=$(basename "$f" | cut -c1-4)
  [[ "$APLICADAS" == *" $v "* ]] && continue
  if [[ "$OMITIR" == *" $v "* ]]; then echo "  omitida $(basename "$f")"; continue; fi
  PENDIENTES=$((PENDIENTES + 1))
  if [ "$PLAN" = 1 ]; then echo "  (plan) aplicaría $(basename "$f")"; continue; fi
  echo "▶ Aplicando $(basename "$f")"
  { cat "$f"; printf "\nreset search_path;\ninsert into onetrue.migraciones_aplicadas (version, archivo, origen) values ('%s', '%s', 'ci');\n" "$v" "$(basename "$f")"; } \
    | psql_ --single-transaction
done

[ "$PENDIENTES" = 0 ] && echo "✓ Sin migraciones pendientes" || echo "✓ $PENDIENTES migración(es) $([ "$PLAN" = 1 ] && echo 'por aplicar' || echo 'aplicadas')"
