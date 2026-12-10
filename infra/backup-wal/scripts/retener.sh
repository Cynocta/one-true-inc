#!/bin/bash
# Retención en el remoto. Regla: nunca borrar el último backup válido ni el WAL que necesita.
#   - Conserva las MIN_BASES bases válidas más nuevas (y todas las posteriores).
#   - Solo borra bases más viejas que esas, y WAL anterior al inicio de la más vieja conservada.
#   - Si hay menos de MIN_BASES bases válidas, no borra nada.
#   - Carpetas de base sin .ok (subidas incompletas) de más de 2 días: se borran.
# Con el backend b2, "borrar" oculta: el archivo se recupera desde la consola hasta que la
# regla de ciclo de vida del bucket (daysFromHidingToDeleting) lo elimine.
# --simular: solo muestra qué borraría.
. "$(dirname "$0")/comun.sh"
SIM=0; [ "${1:-}" = "--simular" ] && SIM=1
bases=$(bases_validas)
total=$(grep -c . <<<"$bases" || true)
if [ "$total" -lt "$MIN_BASES" ]; then log "solo $total bases válidas (mínimo $MIN_BASES): no se borra nada"; exit 0; fi
conservar=$(tail -n "$MIN_BASES" <<<"$bases")
corte=$(inicio_base "$(head -1 <<<"$conservar")")
[ -n "$corte" ] || { log "ERROR: no se pudo leer el inicio de la base a conservar; no se borra nada"; exit 1; }

# Nunca "purge": en el backend b2 purge borra también las versiones ocultas (definitivo).
# "delete"/"deletefile" solo ocultan y la regla de ciclo de vida del bucket las elimina después.
borrar() {
  if [ "$SIM" = 1 ]; then log "(simulado) borraría $1"; return; fi
  if [ "$2" = carpeta ]; then rclone delete "${REMOTO}$1" "${RCLONE_OPTS[@]}"; else rclone deletefile "${REMOTO}$1" "${RCLONE_OPTS[@]}"; fi && log "ocultado $1"
}
for d in $bases; do grep -qxF "$d" <<<"$conservar" || borrar "base/$d" carpeta; done
limite=$(date -u -d '-2 days' +%Y%m%dT%H%M%SZ)
for d in $(rclone lsf "${REMOTO}base/" --dirs-only "${RCLONE_OPTS[@]}" | tr -d / | sort); do
  grep -qxF "$d" <<<"$bases" && continue
  [[ "$d" < "$limite" ]] && borrar "base/$d" carpeta
done
n=0
for f in $(rclone lsf "${REMOTO}wal/" "${RCLONE_OPTS[@]}" | grep -E '^[0-9A-F]{24}' | sort); do
  [[ "${f:0:24}" < "$corte" ]] || break
  borrar "wal/$f" archivo; n=$((n + 1))
done
log "conservadas $(tr '\n' ' ' <<<"$conservar")(WAL desde $corte); WAL borrados: $n"
