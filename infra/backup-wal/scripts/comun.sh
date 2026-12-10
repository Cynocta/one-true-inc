#!/bin/bash
# Variables y funciones compartidas por los scripts de backup con WAL.
#   ARCHIVO   carpeta donde archive_command deja los segmentos terminados
#   SUBIDOS   copia local de lo ya subido (se borra a los DIAS_LOCAL días)
#   ESTADO    marcas para el monitor (último WAL subido, fallos)
#   REMOTO    remoto rclone cifrado (crypt sobre b2), p. ej. "onetrue-b2:"
#   MIN_BASES bases válidas que nunca se borran (y su WAL)
set -euo pipefail
umask 077
# En el VPS los valores van en /etc/onetrue/backup-wal.env (ver infra/vps/etc/).
[ -f /etc/onetrue/backup-wal.env ] && . /etc/onetrue/backup-wal.env
ARCHIVO=${ARCHIVO:-/archive}
SUBIDOS=${SUBIDOS:-/var/lib/backup-wal/subidos}
ESTADO=${ESTADO:-/var/lib/backup-wal/estado}
TMPW=${TMPW:-/var/lib/backup-wal/tmp}
REMOTO=${REMOTO:-onetrue-b2:}
MIN_BASES=${MIN_BASES:-2}
DIAS_LOCAL=${DIAS_LOCAL:-2}
RCLONE_OPTS=(--retries 3 --low-level-retries 5 --stats 0)
mkdir -p "$SUBIDOS" "$ESTADO" "$TMPW"
log() { echo "$(date -u +%FT%TZ) $(basename "$0"): $*"; }

# Segmento siguiente (segmentos de 16 MB: 256 por "log id").
seg_siguiente() {
  local s=$1 tli log seg
  tli=${s:0:8}; log=$((16#${s:8:8})); seg=$((16#${s:16:8}))
  seg=$((seg + 1)); if [ "$seg" -gt 255 ]; then seg=0; log=$((log + 1)); fi
  printf '%s%08X%08X' "$tli" "$log" "$seg"
}

# Bases válidas en el remoto (carpetas base/<fecha>/ con .ok), de la más vieja a la más nueva.
bases_validas() {
  local d
  for d in $(rclone lsf "${REMOTO}base/" --dirs-only "${RCLONE_OPTS[@]}" 2>/dev/null | tr -d / | sort); do
    rclone lsf "${REMOTO}base/$d/.ok" "${RCLONE_OPTS[@]}" >/dev/null 2>&1 && echo "$d"
  done
}

# Primer segmento de WAL que necesita una base (lo guarda base-subir.sh en .ok).
inicio_base() { rclone cat "${REMOTO}base/$1/.ok" "${RCLONE_OPTS[@]}" | sed -n 's/.*inicio_wal=\([0-9A-F]\{24\}\).*/\1/p'; }
