#!/bin/bash
# Prueba de restauración REAL desde B2, en el VPS, sin tocar producción. Semanal (cron) o a mano.
#   1. Baja de B2 la base válida más nueva y todo el WAL desde su inicio (verifica sha256).
#   2. La levanta en un contenedor DESECHABLE con la misma imagen de Supabase, sin red ni
#      puertos, reproduciendo todo el WAL (o hasta HASTA="AAAA-MM-DD HH:MM:SS+00").
#   3. Compara conteos de las tablas de onetrue con producción (hasta el último WAL subido
#      pueden diferir en lo escrito en los últimos minutos: se informa, no se falla por eso).
# Sale con 1 si la base no abre o faltan tablas. Borra todo al terminar.
. "$(dirname "$0")/comun.sh"
IMAGEN=${IMAGEN:-$(docker inspect supabase-db --format '{{.Config.Image}}')}
HASTA=${HASTA:-}
C=onetrue-prueba-restauracion
W=$(mktemp -d /var/tmp/prueba-restauracion.XXXXXX)
trap 'docker rm -f $C >/dev/null 2>&1; rm -rf "$W"' EXIT

BASE=$(bases_validas | tail -1)
[ -n "$BASE" ] || { log "ERROR: no hay bases válidas"; exit 1; }
desde=$(inicio_base "$BASE")
log "base $BASE (WAL desde $desde), imagen $IMAGEN"
mkdir -p "$W/base" "$W/walz" "$W/wal" "$W/data"
rclone copy "${REMOTO}base/$BASE" "$W/base" "${RCLONE_OPTS[@]}"
( cd "$W/base" && sha256sum -c --quiet SHA256SUMS )
zstd -q -d -c "$W/base/base.tar.zst" | tar -x -C "$W/data"
rclone lsf "${REMOTO}wal/" "${RCLONE_OPTS[@]}" | awk -v d="$desde" 'substr($0,1,24) >= d || /history/' > "$W/lista"
rclone copy "${REMOTO}wal/" "$W/walz" --files-from "$W/lista" "${RCLONE_OPTS[@]}"
for f in "$W"/walz/*.zst; do zstd -q -d -c "$f" > "$W/wal/$(basename "$f" .zst)"; done
log "WAL bajado: $(ls "$W/wal" | wc -l) archivos, último $(ls "$W/wal" | grep -E '^[0-9A-F]{24}$' | tail -1)"

cat >> "$W/data/postgresql.auto.conf" <<EOF
# --- prueba de restauración
archive_mode = off
restore_command = 'cp /wal/%f %p'
recovery_target_action = 'promote'
EOF
[ -n "$HASTA" ] && echo "recovery_target_time = '$HASTA'" >> "$W/data/postgresql.auto.conf"
touch "$W/data/recovery.signal"
chown -R 100:101 "$W/data" "$W/wal"; chmod 700 "$W/data"
# Sin red, sin puertos, memoria acotada; config por defecto de la imagen (sin zz-onetrue).
docker run -d --name $C --network none --memory 1g -e POSTGRES_PASSWORD=x \
  -v "$W/data:/var/lib/postgresql/data" -v "$W/wal:/wal:ro" "$IMAGEN" \
  postgres -c config_file=/etc/postgresql/postgresql.conf -c shared_buffers=128MB >/dev/null
for _ in $(seq 1 180); do
  r=$(docker exec $C psql -U supabase_admin -h localhost -d postgres -qAtc 'select pg_is_in_recovery()' 2>/dev/null || true)
  [ "$r" = f ] && break; sleep 1
done
if [ "$r" != f ]; then log "ERROR: la restauración no abrió"; docker logs --tail 30 $C; exit 1; fi
log "restaurada y abierta: $(docker logs $C 2>&1 | grep -E 'redo done|last completed transaction|recovery stopping' | tail -1 | sed 's/.*LOG: *//')"

Q="select string_agg(relname||'='||n_live_tup, ' ' order by relname) from (select c.relname, (xpath('//n/text()', query_to_xml('select count(*) n from onetrue.'||quote_ident(c.relname), false, false, '')))[1]::text n_live_tup from pg_class c join pg_namespace s on s.oid=c.relnamespace where s.nspname='onetrue' and c.relkind='r') t"
rest=$(docker exec $C psql -U supabase_admin -h localhost -d postgres -qAtc "$Q")
prod=$(docker exec supabase-db psql -U supabase_admin -d postgres -qAtc "$Q")
nt=$(wc -w <<<"$rest")
[ "$nt" -ge 10 ] || { log "ERROR: la restauración solo tiene $nt tablas de onetrue"; exit 1; }
if [ "$rest" = "$prod" ]; then log "OK: $nt tablas de onetrue con los mismos conteos que producción"
else log "OK con diferencias (escrituras posteriores al último WAL subido):"; diff <(tr ' ' '\n' <<<"$rest") <(tr ' ' '\n' <<<"$prod") | grep '^[<>]' | head -10; fi
echo "$(date +%s) base=$BASE tablas=$nt" > "$ESTADO/ultima-restauracion"
