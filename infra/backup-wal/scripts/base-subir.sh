#!/bin/bash
# Backup físico completo (base para recuperar a un punto en el tiempo). Semanal.
# pg_basebackup -X fetch: el tar trae también el WAL mínimo para quedar consistente, así que
# la base se puede restaurar aunque falte el archivo de WAL (solo que sin PITR).
# Se sube cifrado, se verifica con cryptcheck y RECIÉN entonces se sube .ok: una carpeta sin
# .ok es una subida incompleta y no cuenta como válida.
# Conexión: PGHOST/PGUSER/PGPORT (rol con REPLICATION), o BASEBACKUP_CMD con el comando
# completo (en el VPS: "docker exec supabase-db pg_basebackup -U supabase_admin", por socket).
. "$(dirname "$0")/comun.sh"
BASEBACKUP_CMD=${BASEBACKUP_CMD:-pg_basebackup}
exec 9>"$ESTADO/.base.lock"; flock -n 9 || { log "otra base en curso"; exit 1; }
TS=$(date -u +%Y%m%dT%H%M%SZ)
W="$TMPW/base-$TS"; mkdir -p "$W"
trap 'rm -rf "$W"' EXIT

log "pg_basebackup"
mkdir -p "$W/raw"
# A stdout (-D -): un solo tar con los datos y el WAL mínimo (-X fetch).
$BASEBACKUP_CMD -D - -Ft -X fetch -c fast -l "onetrue $TS" > "$W/raw/base.tar"
tar -tf "$W/raw/base.tar" >/dev/null
inicio=$(tar -xOf "$W/raw/base.tar" backup_label | sed -n 's/^START WAL LOCATION: .*(file \([0-9A-F]\{24\}\))$/\1/p')
[ -n "$inicio" ] || { log "ERROR: no se pudo leer backup_label"; exit 1; }
mkdir -p "$W/subir"
for x in "$W"/raw/*; do zstd -q -3 -T0 -c "$x" > "$W/subir/$(basename "$x").zst"; done
( cd "$W/subir" && sha256sum -- * > SHA256SUMS )

log "subiendo base/$TS (inicio WAL $inicio, $(du -sh "$W/subir" | cut -f1))"
rclone copy "$W/subir" "${REMOTO}base/$TS" "${RCLONE_OPTS[@]}"
rclone cryptcheck "$W/subir" "${REMOTO}base/$TS" --one-way "${RCLONE_OPTS[@]}" -q
echo "$TS inicio_wal=$inicio" > "$W/ok"
rclone copyto "$W/ok" "${REMOTO}base/$TS/.ok" "${RCLONE_OPTS[@]}"
echo "$(date +%s) $TS $inicio" > "$ESTADO/ultima-base"
log "base válida: $TS"
