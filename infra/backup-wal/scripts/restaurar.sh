#!/bin/bash
# Restaura desde el remoto en una carpeta nueva y levanta un Postgres temporal para verificar.
# Uso: restaurar.sh <carpeta-destino> [hasta "AAAA-MM-DD HH:MM:SS+00"] [base]
#   sin "hasta": reproduce todo el WAL disponible. Sin "base": la base válida más nueva que
#   empiece antes del objetivo (si hay objetivo) o la más nueva.
# Deja Postgres corriendo en el puerto 5433 (socket en /tmp) para las consultas de verificación;
# detenerlo con:  gosu postgres pg_ctl -D <carpeta>/data stop
# Debe correr como root en una máquina con los binarios de PostgreSQL 17 (no en producción).
. "$(dirname "$0")/comun.sh"
DEST=${1:?carpeta destino}; HASTA=${2:-}; BASE=${3:-}
[ -e "$DEST/data" ] && { log "ERROR: $DEST/data ya existe"; exit 1; }
if [ -z "$BASE" ]; then
  for b in $(bases_validas); do
    if [ -z "$HASTA" ] || [[ "$b" < "$(date -u -d "$HASTA" +%Y%m%dT%H%M%SZ)" ]]; then BASE=$b; fi
  done
fi
[ -n "$BASE" ] || { log "ERROR: no hay base válida anterior al objetivo"; exit 1; }
desde=$(inicio_base "$BASE")
log "base $BASE (WAL desde $desde), objetivo: ${HASTA:-todo el WAL}"

mkdir -p "$DEST/base" "$DEST/wal" "$DEST/data"
rclone copy "${REMOTO}base/$BASE" "$DEST/base" "${RCLONE_OPTS[@]}"
( cd "$DEST/base" && sha256sum -c --quiet SHA256SUMS )
zstd -q -d -c "$DEST/base/base.tar.zst" | tar -x -C "$DEST/data"
# Solo el WAL desde el inicio de la base (nombres >= desde).
rclone lsf "${REMOTO}wal/" "${RCLONE_OPTS[@]}" | awk -v d="$desde" 'substr($0,1,24) >= d || /history/' > "$DEST/lista"
rclone copy "${REMOTO}wal/" "$DEST/wal" --files-from "$DEST/lista" "${RCLONE_OPTS[@]}"
log "WAL bajado: $(wc -l < "$DEST/lista") archivos"

cat >> "$DEST/data/postgresql.auto.conf" <<EOF
# --- restauración $(date -u +%FT%TZ)
archive_mode = off
restore_command = 'test -f $DEST/wal/%f.zst && zstd -q -d -c $DEST/wal/%f.zst > %p'
recovery_target_action = 'promote'
EOF
[ -n "$HASTA" ] && echo "recovery_target_time = '$HASTA'" >> "$DEST/data/postgresql.auto.conf"
touch "$DEST/data/recovery.signal"
chown -R postgres:postgres "$DEST"; chmod 700 "$DEST/data"
gosu postgres pg_ctl -D "$DEST/data" -l "$DEST/postgres.log" -w -t 600 \
  -o "-p 5433 -c listen_addresses='' -c unix_socket_directories=/tmp" start
for _ in $(seq 1 120); do
  [ "$(gosu postgres psql -h /tmp -p 5433 -d postgres -qAtc 'select pg_is_in_recovery()' 2>/dev/null)" = f ] && break; sleep 1
done
gosu postgres psql -h /tmp -p 5433 -d postgres -qAtc 'select pg_is_in_recovery()' | grep -qx f \
  || { log "ERROR: la recuperación no terminó (ver $DEST/postgres.log)"; tail -20 "$DEST/postgres.log"; exit 1; }
log "restaurado y abierto: $(grep -E 'recovery stopping|redo done|last completed transaction' "$DEST/postgres.log" | tail -2 | sed 's/.*LOG: *//' | tr '\n' ' ')"
