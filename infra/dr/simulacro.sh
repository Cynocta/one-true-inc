#!/bin/bash
# Simulacro de recuperación completa (C5, docs/backup-externo-b2.md §8) en el PC con Docker Desktop.
# Supone que el VPS desapareció: NO se conecta al VPS. Solo usa lo que tendríamos en un desastre:
#   - la llave MAESTRA de B2 (para crear una llave de solo lectura que vence en 1 día),
#   - las 2 contraseñas de cifrado de rclone desde TU copia guardada,
#   - el repo (este script) y el código oficial de Supabase en la versión del backup.
# Pasos: llave B2 → bajar el último dump y la última base física + WAL → verificar sha256 →
# configuración (.env, overrides, funciones) → Supabase en esa versión → Postgres desde la base
# física reproduciendo TODO el WAL (PITR al final) → Storage → levantar todo → pruebas por Kong.
# Mide el tiempo (RTO) y la última transacción recuperada (RPO). Al final BORRA todo: contenedores,
# volúmenes y la carpeta de trabajo (contiene el .env de producción). DR_CONSERVAR=1 para no borrar.
#
# Uso (Git Bash o PowerShell, raíz del repo, Docker Desktop abierto):  bash infra/dr/simulacro.sh
# Sin acceso a la copia guardada:  DR_CLAVES_VPS=1 bash infra/dr/simulacro.sh  (lee las claves del VPS;
# prueba todo menos que tu copia guardada sirva).
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: no reescribir rutas de contenedor (/w, /data…)
BUCKET=${BUCKET:-onetrue-backups-p6ge0x2z}
P=onetrue-dr
W="$HOME/onetrue-dr"
WW=$(cygpath -w "$W" 2>/dev/null || echo "$W")
RCLONE=rclone/rclone:1.76
T0=$(date +%s)
paso() { echo; echo "[$(( $(date +%s) - T0 )) s] $*"; }
falla() { echo; echo "SIMULACRO FALLIDO: $*"; exit 1; }

DC() { (cd "$W/stack" && docker compose -p $P -f docker-compose.yml -f docker-compose.kong.yml \
        -f docker-compose.onetrue.yml -f docker-compose.dr.yml "$@"); }
limpiar() {
  local rc=$?
  if [ "${DR_CONSERVAR:-0}" = 1 ]; then echo "DR_CONSERVAR=1: se deja todo en $W y los volúmenes onetrue-dr-*"; return; fi
  echo; echo "Limpiando (contenedores, volúmenes y $W)…"
  [ -f "$W/stack/docker-compose.dr.yml" ] && DC down -v --remove-orphans >/dev/null 2>&1 || true
  docker volume rm -f onetrue-dr-trabajo onetrue-dr-data onetrue-dr-dbconfig >/dev/null 2>&1 || true
  rm -rf "$W"
  echo "Limpio."; exit $rc
}

docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 || falla "Docker no está corriendo (abre Docker Desktop)."
[ -e "$W" ] && falla "$W ya existe (simulacro anterior a medias). Bórralo o corre con DR_CONSERVAR=1 para revisarlo."
for v in $(docker volume ls -q | grep '^onetrue-dr' || true); do falla "Ya existe el volumen $v: bórralo antes (docker volume rm $v)."; done
trap limpiar EXIT
mkdir -p "$W"

# ---------------------------------------------------------------- 1. Claves (nunca a disco salvo la llave temporal)
echo "Bucket: $BUCKET (BUCKET=... para otro)"
docker volume create onetrue-dr-trabajo >/dev/null
rc() { docker run --rm -i -e RCLONE_CONFIG=/dev/null --env-file "$WW\\rclone.env" -v onetrue-dr-trabajo:/w $RCLONE "$@"; }
if [ "${DR_CLAVES_VPS:-0}" = 1 ]; then
  # Variante sin la copia guardada: toma del VPS la llave B2 y las contraseñas (ya ofuscadas) de su
  # rclone.conf, sin mostrarlas. Es la ÚNICA conexión al VPS; NO prueba que tu copia guardada sirva.
  umask 077
  ssh -o BatchMode=yes onetrue 'awk -F" = " "/^\[/{s=\$0} s==\"[b2-onetrue]\"&&\$1==\"account\"{print \"RCLONE_CONFIG_B2_ACCOUNT=\"\$2} s==\"[b2-onetrue]\"&&\$1==\"key\"{print \"RCLONE_CONFIG_B2_KEY=\"\$2} s==\"[onetrue-backup]\"&&\$1==\"password\"{print \"RCLONE_CONFIG_DR_PASSWORD=\"\$2} s==\"[onetrue-backup]\"&&\$1==\"password2\"{print \"RCLONE_CONFIG_DR_PASSWORD2=\"\$2}" /root/.config/rclone/rclone.conf' > "$W/rclone.env"
  [ "$(grep -c . "$W/rclone.env")" = 4 ] || falla "no se pudo leer la configuración de rclone del VPS"
  printf '%s\n' "RCLONE_CONFIG_B2_TYPE=b2" "RCLONE_CONFIG_DR_TYPE=crypt" "RCLONE_CONFIG_DR_REMOTE=b2:$BUCKET/supabase" >> "$W/rclone.env"
  echo "  claves tomadas del VPS (modo DR_CLAVES_VPS: no prueba tu copia guardada)"
  T0=$(date +%s)
else
read -rp  "keyID MAESTRO de B2: " MID; MID=$(echo "$MID" | tr -d '[:space:]')
read -rsp "applicationKey MAESTRA (no se muestra): " MKEY; echo
read -rsp "Contraseña de cifrado 1 (rclone crypt password, de tu copia guardada): " PW1; echo
read -rsp "Contraseña de cifrado 2 (rclone crypt password2): " PW2; echo
[[ "$MID" =~ ^[0-9a-f]{12,30}$ ]] && [ ${#MKEY} -ge 20 ] || falla "keyID o applicationKey con formato inesperado."
[ -n "$PW1" ] && [ -n "$PW2" ] || falla "faltan las contraseñas de cifrado."
T0=$(date +%s)   # el RTO cuenta desde aquí (lo de antes es escribir)

paso "1/9 Llave B2 de solo lectura para este bucket (vence en 24 h)"
export B2_APPLICATION_KEY_ID="$MID" B2_APPLICATION_KEY="$MKEY" OT_BUCKET="$BUCKET"
LLAVE=$(docker run --rm -e B2_APPLICATION_KEY_ID -e B2_APPLICATION_KEY -e OT_BUCKET --entrypoint sh backblazeit/b2:latest -c \
  'b2 account authorize >/dev/null && b2 key create --bucket "$OT_BUCKET" --duration 86400 "onetrue-dr-$(date +%Y%m%d%H%M)" listBuckets,listFiles,readFiles' 2>&1) \
  || { unset B2_APPLICATION_KEY B2_APPLICATION_KEY_ID; falla "B2 rechazó la llave maestra o el bucket: $(echo "$LLAVE" | tail -1)"; }
unset B2_APPLICATION_KEY B2_APPLICATION_KEY_ID MKEY
read -r KID KAPP <<<"$(echo "$LLAVE" | tail -1)"
[[ "$KID" =~ ^[0-9a-f]{20,30}$ ]] || falla "no se pudo leer la llave creada."
echo "  llave temporal creada (solo lectura, 24 h)"

# rclone sin archivo de configuración: todo por variables, en un env-file que se borra al final
O1=$(printf %s "$PW1" | docker run -i --rm $RCLONE obscure -); O2=$(printf %s "$PW2" | docker run -i --rm $RCLONE obscure -)
unset PW1 PW2
umask 077
printf '%s\n' "RCLONE_CONFIG_B2_TYPE=b2" "RCLONE_CONFIG_B2_ACCOUNT=$KID" "RCLONE_CONFIG_B2_KEY=$KAPP" \
  "RCLONE_CONFIG_DR_TYPE=crypt" "RCLONE_CONFIG_DR_REMOTE=b2:$BUCKET/supabase" \
  "RCLONE_CONFIG_DR_PASSWORD=$O1" "RCLONE_CONFIG_DR_PASSWORD2=$O2" > "$W/rclone.env"
unset KAPP O1 O2 LLAVE
fi

paso "2/9 Contraseñas de cifrado: se prueban descifrando la lista de backups"
DUMPS=$(rc lsf DR:dump/ 2>/dev/null | grep -E '^[0-9]{8}T[0-9]{6}Z/$' | sort -r || true)
[ -n "$DUMPS" ] || falla "con estas contraseñas no se descifra nada en B2: las copias guardadas NO sirven (o el bucket es otro)."
echo "  correctas: $(echo "$DUMPS" | wc -l) backups diarios legibles"

paso "3/9 Bajar el último dump válido y la última base física + WAL"
TSD=""; for d in $DUMPS; do rc lsf "DR:dump/$d" | grep -qx .ok && { TSD=${d%/}; break; }; done
[ -n "$TSD" ] || falla "no hay dump con marca .ok"
rc copy "DR:dump/$TSD" /w/dump --exclude .ok
BASE=""; for d in $(rc lsf DR:wal-pitr/base/ | sort -r); do rc lsf "DR:wal-pitr/base/$d" | grep -qx .ok && { BASE=${d%/}; break; }; done
[ -n "$BASE" ] || falla "no hay base física con marca .ok"
INICIO=$(rc cat "DR:wal-pitr/base/$BASE/.ok" | sed -n 's/.*inicio_wal=//p')
rc copy "DR:wal-pitr/base/$BASE" /w/base --exclude .ok
[ -n "$INICIO" ] || falla "la base $BASE no dice desde qué WAL empieza"
rc lsf DR:wal-pitr/wal/ | awk -v d="$INICIO" 'substr($0,1,24) >= d || /history/' > "$W/wal.lista"
rc copy DR:wal-pitr/wal/ /w/walz --files-from-raw - < "$W/wal.lista"
echo "  dump $TSD · base $BASE (WAL desde $INICIO) · $(wc -l < "$W/wal.lista") archivos de WAL"

paso "4/9 Verificar sha256 y descomprimir"
docker run --rm -v onetrue-dr-trabajo:/w alpine:3 sh -euc '
  apk add -q --no-cache zstd >/dev/null
  (cd /w/dump && sha256sum -c -s SHA256SUMS) && echo "  dump: checksums OK"
  (cd /w/base && sha256sum -c -s SHA256SUMS) && echo "  base: checksums OK"
  zstd -q -d -c /w/base/base.tar.zst > /w/base/base.tar
  mkdir -p /w/wal; for f in /w/walz/*.zst; do zstd -q -t "$f"; zstd -q -d -c "$f" > /w/wal/$(basename "$f" .zst); done
  echo "  WAL íntegro: $(ls /w/wal | wc -l) archivos"'

paso "5/9 Configuración (.env, versión, overrides, funciones) y Supabase en esa versión"
mkdir -p "$W/config"
docker run --rm -v onetrue-dr-trabajo:/w alpine:3 cat /w/dump/config.tar.gz > "$W/config.tar.gz"
tar -xzf "$W/config.tar.gz" -C "$W/config"
REF=$(sed -n 's/^ref=//p' "$W/config/.supabase-version")
[ -n "$REF" ] && [ -f "$W/config/.env" ] || falla "config.tar.gz sin .env o sin versión"
GW=$(cygpath -m "$W" 2>/dev/null || echo "$W")   # git.exe es de Windows: con MSYS_NO_PATHCONV necesita C:/...
git -c advice.detachedHead=false clone -q --depth 1 --branch "$REF" --filter=blob:none --sparse https://github.com/supabase/supabase "$GW/src" 2>&1 | grep -v 'is not a commit' || true
git -C "$GW/src" sparse-checkout set docker >/dev/null
[ -f "$W/src/docker/docker-compose.yml" ] || falla "no se pudo bajar Supabase $REF"
cp -r "$W/src/docker" "$W/stack"
cp "$W/config/.env" "$W/config/docker-compose.onetrue.yml" "$W/stack/"
rm -rf "$W/stack/volumes/functions"; cp -r "$W/config/volumes/functions" "$W/stack/volumes/functions"
echo "  Supabase $REF + configuración de producción"
IMG=$(cd "$W/stack" && docker compose -f docker-compose.yml config --format json | python -c "import sys,json;print(json.load(sys.stdin)['services']['db']['image'])")
cat > "$W/stack/docker-compose.dr.yml" <<'YML'
# Solo simulacro en el PC: datos en volúmenes (los bind de Windows no sirven para Postgres)
services:
  db:
    volumes:
      - dr-data:/var/lib/postgresql/data
      - dr-trabajo:/wal-restore:ro
volumes:
  db-config: { external: true, name: onetrue-dr-dbconfig }
  dr-data: { external: true, name: onetrue-dr-data }
  dr-trabajo: { external: true, name: onetrue-dr-trabajo }
YML

paso "6/9 Postgres: base física + db-config (pgsodium_root.key) + recuperación con todo el WAL"
docker volume create onetrue-dr-data >/dev/null; docker volume create onetrue-dr-dbconfig >/dev/null
docker run --rm --user root --entrypoint sh -v onetrue-dr-trabajo:/w -v onetrue-dr-data:/data -v onetrue-dr-dbconfig:/cfg "$IMG" -euc '
  tar -xzf /w/dump/db-config.tar.gz -C /cfg
  test -s /cfg/pgsodium_root.key && echo "  pgsodium_root.key presente"
  tar -xf /w/base/base.tar -C /data
  cat >> /data/postgresql.auto.conf <<EOF
# --- simulacro de recuperación
archive_mode = off
restore_command = '"'"'cp /wal-restore/wal/%f %p'"'"'
recovery_target_action = '"'"'promote'"'"'
EOF
  touch /data/recovery.signal
  chown -R postgres:postgres /data /cfg; chmod 700 /data'
DC up -d db > "$W/up.log" 2>&1 || { tail -15 "$W/up.log"; falla "no arrancó db"; }
r=""; for _ in $(seq 1 180); do
  r=$(docker exec supabase-db psql -U supabase_admin -h localhost -d postgres -qAtc 'select pg_is_in_recovery()' 2>/dev/null || true)
  [ "$r" = f ] && break; sleep 2; done
[ "$r" = f ] || { docker logs --tail 30 supabase-db; falla "Postgres no terminó la recuperación"; }
# Esta imagen no deja "last completed transaction" en el log: se lee el último COMMIT del WAL
ULT=$(docker exec supabase-db sh -c 'u=$(ls /wal-restore/wal | grep -v history | sort | tail -1); pg_waldump "/wal-restore/wal/$u" 2>/dev/null | grep -oE "COMMIT [0-9-]+ [0-9:.]+ [A-Z]+" | tail -1 | cut -c8-' || true)
echo "  recuperada y promovida; última transacción: ${ULT:-?}"

paso "7/9 Storage"
docker run --rm -v onetrue-dr-trabajo:/w alpine:3 cat /w/dump/storage.tar.gz > "$W/storage.tar.gz"
rm -rf "$W/stack/volumes/storage"; tar -xzf "$W/storage.tar.gz" -C "$W/stack/volumes"   # trae storage/ en la raíz
echo "  $(find "$W/stack/volumes/storage" -type f | wc -l) archivos"

paso "8/9 Levantar todos los servicios"
DC up -d > "$W/up.log" 2>&1 || { tail -15 "$W/up.log"; falla "no arrancaron los servicios"; }
for _ in $(seq 1 120); do
  e=$(DC ps --format '{{.Status}}'); t=$(echo "$e" | grep -c . || true)
  [ "$t" -ge 10 ] && ! echo "$e" | grep -qvE '\(healthy\)' && break; sleep 3; done
DC ps --format '  {{.Name}} {{.Status}}'

paso "9/9 Pruebas por Kong (como el Worker) y en la base"
ENVV() { sed -n "s/^$1=//p" "$W/stack/.env" | head -1; }
ANON=$(ENVV ANON_KEY); SRV=$(ENVV SERVICE_ROLE_KEY); SEC=$(ENVV SUPABASE_SECRET_KEY); K=${SEC:-$SRV}
q() { docker exec supabase-db psql -U supabase_admin -h localhost -d postgres -qAtc "$1"; }
ok=0; fallo=0
chk() { if [ "$2" = "$3" ]; then echo "  ✔ $1"; ok=$((ok+1)); else echo "  ✘ $1 (esperado $3, salió $2)"; fallo=$((fallo+1)); fi; }
chk "Auth /auth/v1/health" "$(curl -s -o /dev/null -w '%{http_code}' -H "apikey: $ANON" http://127.0.0.1:8000/auth/v1/health)" 200
chk "REST rpc shop_catalog (llave del Worker)" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "apikey: $K" -H 'content-type: application/json' -d '{}' http://127.0.0.1:8000/rest/v1/rpc/shop_catalog)" 200
chk "REST rpc ops_ping" "$(curl -s -X POST -H "apikey: $K" -H 'content-type: application/json' -d '{}' http://127.0.0.1:8000/rest/v1/rpc/ops_ping)" 1
chk "Storage lista buckets" "$(curl -s -o /dev/null -w '%{http_code}' -H "apikey: $K" -H "Authorization: Bearer $SRV" http://127.0.0.1:8000/storage/v1/bucket)" 200
chk "anon NO lee tablas de onetrue (RLS)" "$(curl -s -o /dev/null -w '%{http_code}' -H "apikey: $ANON" -H 'Accept-Profile: onetrue' 'http://127.0.0.1:8000/rest/v1/orders?select=id&limit=1' | sed 's/^4[0-9][0-9]$/bloqueado/')" bloqueado
# Secreto testigo (sin valor real) en el Vault de producción: solo se descifra si pgsodium_root.key es
# la correcta. Crearlo una vez en producción:
#   select vault.create_secret('canario-' || to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'dr_canario', 'Testigo para simulacros (sin valor real)');
CAN=$(q "select decrypted_secret from vault.decrypted_secrets where name = 'dr_canario'" 2>&1 || true)
if [ -z "$CAN" ]; then echo "  ⚠ Vault sin secreto testigo: no se puede comprobar pgsodium_root.key (ver comentario en el script)"
else chk "Vault descifra el secreto testigo (pgsodium_root.key correcta)" "$(echo "$CAN" | grep -qE '^canario-' && echo si || echo "no: $CAN")" si; fi
chk "contadores de reservas cuadran" "$(q 'select count(*) from public.ops_counters_check()')" 0
echo "  tablas de onetrue: $(q "select count(*) from pg_tables where schemaname='onetrue'") · pedidos: $(q 'select count(*) from onetrue.orders') · productos: $(q 'select count(*) from onetrue.products') · usuarios auth: $(q 'select count(*) from auth.users')"
echo "  migraciones (funciones clave): $(q "select string_agg(proname, ', ' order by proname) from pg_proc where proname in ('shop_create_order_once','ops_counters_check','confirm_payment')")"

RTO=$(( $(date +%s) - T0 ))
echo
echo "================ RESULTADO ================"
echo "  pruebas: $ok bien, $fallo mal"
echo "  RTO del simulacro: $((RTO / 60)) min $((RTO % 60)) s (incluye bajar imágenes de Docker si no estaban)"
echo "  última transacción recuperada: ${ULT:-?}  (ahora: $(date -u '+%Y-%m-%d %H:%M:%S') UTC) → RPO real"
echo "  la llave B2 temporal vence sola en 24 h"
[ "$fallo" -eq 0 ] || falla "$fallo pruebas fallaron"
echo "SIMULACRO OK"
