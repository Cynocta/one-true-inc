#!/bin/bash
# Revisa que el WAL en el remoto esté completo desde el inicio de la base válida más vieja
# hasta el último segmento subido. Diario. Sale con 1 (y lo dice) si hay huecos: en ese
# caso hay que lanzar una base nueva (base-subir.sh) para que el PITR vuelva a ser posible.
# Con --cryptcheck además compara contenido de wal/ contra la copia local reciente.
. "$(dirname "$0")/comun.sh"
bases=$(bases_validas)
[ -n "$bases" ] || { log "ERROR: no hay ninguna base válida en el remoto"; exit 1; }
vieja=$(head -1 <<<"$bases"); nueva=$(tail -1 <<<"$bases")
desde=$(inicio_base "$vieja")
segs=$(rclone lsf "${REMOTO}wal/" "${RCLONE_OPTS[@]}" | sed -n 's/^\([0-9A-F]\{24\}\)\.zst$/\1/p' | sort)
ultimo=$(tail -1 <<<"$segs")
[[ -n "$ultimo" && ! "$ultimo" < "$desde" ]] || { log "ERROR: no hay WAL desde $desde"; exit 1; }

huecos=0; s=$desde; n=0
declare -A hay; for x in $segs; do hay[$x]=1; done
while [[ ! "$s" > "$ultimo" ]]; do
  if [ -z "${hay[$s]:-}" ]; then log "HUECO: falta $s"; huecos=$((huecos + 1)); fi
  n=$((n + 1)); s=$(seg_siguiente "$s")
  [ "$huecos" -gt 20 ] && break
done
if [ "${1:-}" = "--cryptcheck" ] && [ -n "$(ls -A "$SUBIDOS" 2>/dev/null)" ]; then
  d="$TMPW/cc"; rm -rf "$d"; mkdir -p "$d"
  for f in "$SUBIDOS"/*; do zstd -q -3 -c "$f" > "$d/$(basename "$f").zst"; done
  rclone cryptcheck "$d" "${REMOTO}wal/" --one-way "${RCLONE_OPTS[@]}" -q || { log "ERROR: cryptcheck de wal/ falló"; huecos=$((huecos + 1)); }
  rm -rf "$d"
fi
echo "$(date +%s) bases=$(wc -l <<<"$bases") vieja=$vieja nueva=$nueva desde=$desde hasta=$ultimo segmentos=$n huecos=$huecos" > "$ESTADO/verificacion"
log "bases: $(wc -l <<<"$bases") ($vieja … $nueva); WAL $desde → $ultimo: $n segmentos, $huecos huecos"
[ "$huecos" -eq 0 ]
