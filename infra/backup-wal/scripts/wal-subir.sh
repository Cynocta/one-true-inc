#!/bin/bash
# Sube los segmentos de WAL terminados que archive_command dejó en $ARCHIVO.
# Corre cada minuto. Por archivo: comprime (zstd), sube SIN listar el destino (no gasta
# transacciones de listado) y solo si la subida terminó bien lo mueve a $SUBIDOS. Si falla
# (sin red, cuota llena) el segmento queda en $ARCHIVO y se reintenta en la próxima pasada:
# no se pierde nada mientras el disco del VPS exista.
# Integridad: con el backend b2, rclone manda el SHA-1 del archivo y B2 rechaza la subida si
# no coincide; además verificar.sh compara periódicamente con cryptcheck.
. "$(dirname "$0")/comun.sh"
exec 9>"$ESTADO/.wal-subir.lock"; flock -n 9 || exit 0

subidos=0
for f in $(ls "$ARCHIVO" | grep -E '^([0-9A-F]{24}(\.[0-9A-F]{8}\.backup)?|[0-9A-F]{8}\.history)$' | sort); do
  zstd -q -3 -f -c "$ARCHIVO/$f" > "$TMPW/$f.zst"
  if rclone copyto "$TMPW/$f.zst" "${REMOTO}wal/$f.zst" --no-check-dest "${RCLONE_OPTS[@]}"; then
    mv "$ARCHIVO/$f" "$SUBIDOS/$f"
    echo "$(date +%s) $f" > "$ESTADO/ultimo-wal"
    rm -f "$ESTADO/fallo-wal"
    subidos=$((subidos + 1))
  else
    echo "$(date +%s) $f" > "$ESTADO/fallo-wal"
    log "ERROR: no se pudo subir $f; queda en $ARCHIVO para reintentar"
    rm -f "$TMPW/$f.zst"; exit 1
  fi
  rm -f "$TMPW/$f.zst"
done
[ "$subidos" -gt 0 ] && log "subidos $subidos"
find "$SUBIDOS" -type f -mtime +"$DIAS_LOCAL" -delete
exit 0
