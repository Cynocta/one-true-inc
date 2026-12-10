#!/bin/bash
# Backup de Supabase self-hosted (OneTrue). Cron diario: /etc/cron.d/supabase-backup.
#   - base: pg_dump formato custom de la base "postgres" + roles
#   - storage: tar.gz de volumes/storage
#   - config: .env, overrides, Caddyfile, scripts y Edge Functions (tiene secretos: queda 600
#     y sale del VPS cifrado)
# Un backup es VÁLIDO solo si pasó la verificación; entonces lleva el archivo .ok.
#
# Regla: nunca se borra el último backup válido. La limpieza (local y externa) conserva
# siempre los MIN_VALIDOS más recientes que sean válidos, aunque sean viejos, y no corre
# si el backup de hoy falló.
#
# Copia externa: si existe el remoto rclone "$RCLONE_REMOTE" (crypt sobre Backblaze B2, ver
# configurar-b2.sh) se sube a dump/<fecha>/, se verifica con cryptcheck y recién entonces se
# sube .ok. Retención externa: 7 días + los domingos de las últimas 4 semanas.
# En B2 "borrar" = ocultar; la regla de ciclo de vida del bucket elimina lo oculto a los 7
# días. NUNCA usar "rclone purge": en B2 borra también lo oculto, sin vuelta atrás.
# Tamaño del bucket (con versiones ocultas, que también ocupan cuota) → monitor.sh, vía
# /var/lib/onetrue/bucket-bytes.
#
# Uso: backup.sh                    backup completo
#      backup.sh --solo-limpieza    solo aplica la retención local (para probarla)
set -euo pipefail
umask 077
DIR=/opt/supabase
DEST=${BACKUP_DEST:-$DIR/backups}
RETENCION_DIAS=${RETENCION_DIAS:-14}
RETENCION_EXTERNA_DIAS=${RETENCION_EXTERNA_DIAS:-7}
SEMANALES_DIAS=${SEMANALES_DIAS:-28}
MIN_VALIDOS=${MIN_VALIDOS:-3}
RCLONE_REMOTE=${RCLONE_REMOTE:-onetrue-backup:}
PREFIJO=${PREFIJO:-dump/}
log() { echo "$(date -u +%FT%TZ) $*"; }

# Borra backups locales vencidos sin tocar nunca los MIN_VALIDOS válidos más recientes.
limpiar_local() {
  local proteger d
  proteger=$(find "$DEST" -mindepth 2 -maxdepth 2 -name .ok -printf '%h\n' | sort | tail -n "$MIN_VALIDOS")
  [ -z "$proteger" ] && { log "AVISO: no hay ningún backup local válido; no se borra nada"; return; }
  for d in $(find "$DEST" -mindepth 1 -maxdepth 1 -type d -mtime +"$RETENCION_DIAS" | sort); do
    grep -qxF "$d" <<<"$proteger" && continue
    rm -rf "$d"; log "borrado local: $(basename "$d")"
  done
  # Intentos fallidos (sin .ok) de más de 2 días: no son backups, se limpian.
  for d in $(find "$DEST" -mindepth 1 -maxdepth 1 -type d -mtime +2 | sort); do
    [ -f "$d/.ok" ] || { rm -rf "$d"; log "borrado intento fallido: $(basename "$d")"; }
  done
}

# Igual en el remoto: las carpetas se llaman con la fecha (AAAAMMDDTHHMMSSZ), así que el orden
# alfabético es el cronológico. Solo cuentan las que tienen .ok.
limpiar_externo() {
  local corte corte_sem validas proteger d
  corte=$(date -u -d "-${RETENCION_EXTERNA_DIAS} days" +%Y%m%dT%H%M%SZ)
  corte_sem=$(date -u -d "-${SEMANALES_DIAS} days" +%Y%m%dT%H%M%SZ)
  validas=$(rclone lsf "$RCLONE_REMOTE$PREFIJO" --dirs-only 2>/dev/null | tr -d / | sort | while read -r d; do
    rclone lsf "$RCLONE_REMOTE$PREFIJO$d/.ok" >/dev/null 2>&1 && echo "$d"; done)
  proteger=$(tail -n "$MIN_VALIDOS" <<<"$validas")
  [ -z "$proteger" ] && { log "AVISO: no hay backups externos válidos; no se borra nada"; return; }
  for d in $(rclone lsf "$RCLONE_REMOTE$PREFIJO" --dirs-only | tr -d / | sort); do
    [[ "$d" < "$corte" ]] || continue
    grep -qxF "$d" <<<"$proteger" && continue
    # Semanal: el de cada domingo se queda SEMANALES_DIAS (si es válido).
    if [[ ! "$d" < "$corte_sem" ]] && [ "$(date -u -d "${d:0:8}" +%u)" = 7 ] && grep -qxF "$d" <<<"$validas"; then continue; fi
    rclone delete "$RCLONE_REMOTE$PREFIJO$d" --quiet && log "ocultado externo: $d"
  done
  rclone rmdirs "$RCLONE_REMOTE$PREFIJO" --leave-root --quiet || true   # carpetas vacías (en B2 no existen)
}

if [ "${1:-}" = "--solo-limpieza" ]; then limpiar_local; exit 0; fi

exec 9>/run/supabase-backup.lock; flock -n 9 || { echo "otro backup en curso"; exit 1; }
TS=$(date -u +%Y%m%dT%H%M%SZ)
OUT=$DEST/$TS
mkdir -p "$OUT"

log "pg_dump"
docker exec supabase-db pg_dump -U supabase_admin -d postgres -Fc -Z 6 > "$OUT/postgres.dump"
docker exec supabase-db pg_dumpall -U supabase_admin --roles-only > "$OUT/roles.sql"
gzip -9 "$OUT/roles.sql"

log "storage"
tar -C "$DIR/volumes" -czf "$OUT/storage.tar.gz" storage
log "config"
tar -C "$DIR" -czf "$OUT/config.tar.gz" .env .supabase-version docker-compose.onetrue.yml \
  docker-compose.onetrue-caddy.yml volumes/proxy/caddy-onetrue volumes/functions scripts

# Volumen db-config (/etc/postgresql-custom): pgsodium_root.key (clave maestra del Vault de
# Supabase: sin ella lo cifrado con pgsodium/Vault no se puede leer), zz-onetrue.conf,
# pg_hba.conf y archivar.sh. No está en .env ni en data/.
docker exec supabase-db tar -C /etc/postgresql-custom -czf - . > "$OUT/db-config.tar.gz"

( cd "$OUT" && sha256sum -- * > SHA256SUMS )

log "verificando"
docker exec -i supabase-db pg_restore -l < "$OUT/postgres.dump" > "$OUT/.toc"
tablas=$(grep -c " TABLE DATA onetrue " "$OUT/.toc" || true)
rm -f "$OUT/.toc"
[ "$tablas" -ge 10 ] || { log "ERROR: el dump solo trae $tablas tablas de onetrue"; exit 1; }
gzip -t "$OUT/roles.sql.gz" "$OUT/storage.tar.gz" "$OUT/config.tar.gz" "$OUT/db-config.tar.gz"
tar -tzf "$OUT/db-config.tar.gz" | grep -q pgsodium_root.key || { log "ERROR: falta pgsodium_root.key en db-config"; exit 1; }
( cd "$OUT" && sha256sum -c --quiet SHA256SUMS )
echo "$TS tablas_onetrue=$tablas" > "$OUT/.ok"
chmod 600 "$OUT"/* "$OUT/.ok"
log "local ok: $OUT ($(du -sh "$OUT" | cut -f1), $tablas tablas de onetrue)"

if rclone listremotes 2>/dev/null | grep -qx "$RCLONE_REMOTE"; then
  log "subiendo a $RCLONE_REMOTE$PREFIJO$TS"
  # .ok va al final: una carpeta externa sin .ok es una subida incompleta.
  rclone copy "$OUT" "$RCLONE_REMOTE$PREFIJO$TS" --exclude .ok --quiet
  rclone cryptcheck "$OUT" "$RCLONE_REMOTE$PREFIJO$TS" --exclude .ok --one-way --quiet
  rclone copyto "$OUT/.ok" "$RCLONE_REMOTE$PREFIJO$TS/.ok" --quiet
  log "externo ok (verificado)"
  limpiar_externo
  # Tamaño real del bucket (el remoto debajo del cifrado, con versiones ocultas).
  base=$(rclone config show "${RCLONE_REMOTE%:}" | awk -F' = ' '$1=="remote" {print $2}' | cut -d/ -f1)
  mkdir -p /var/lib/onetrue
  rclone size "$base" --b2-versions --json 2>/dev/null | jq -r .bytes > /var/lib/onetrue/bucket-bytes.tmp \
    && mv /var/lib/onetrue/bucket-bytes.tmp /var/lib/onetrue/bucket-bytes \
    && log "bucket (con versiones ocultas): $(numfmt --to=iec "$(cat /var/lib/onetrue/bucket-bytes)")"
else
  log "AVISO: sin copia externa (no existe el remoto $RCLONE_REMOTE)"
fi

limpiar_local
log "fin"
