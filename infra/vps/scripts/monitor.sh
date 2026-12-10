#!/bin/bash
# Vigila Supabase cada 5 min (/etc/cron.d/supabase-monitor). Registra en syslog
# (tag supabase-monitor) y, si existe /etc/onetrue/alertas.env con TELEGRAM_BOT_TOKEN y
# TELEGRAM_CHAT_ID, avisa por Telegram solo cuando cambia QUÉ falla (no cuando solo
# cambia un número), para no repetir el mismo aviso cada 5 minutos.
# Opcional en alertas.env: HEARTBEAT_URL (dead-man switch externo: se llama en cada
# pasada sin problemas; si deja de llegar, el servicio externo avisa que el VPS cayó).
# Umbrales: docs/plan-contingencia.md §2.3 y §4.3.
set -uo pipefail
DIR=/opt/supabase
STATE=/var/lib/supabase-monitor.state
ESPERADOS=12   # sin Logflare ni Vector (apagados 2026-12-10)
CUOTA=$((10 * 1000 * 1000 * 1000))   # 10 GB gratis de Backblaze B2 (GB decimales)
problemas=()
q() { docker exec supabase-db psql -U supabase_admin -d postgres -qAtc "$1" 2>/dev/null; }

cd "$DIR" || exit 1
total=$(docker compose ps -q 2>/dev/null | wc -l)
[ "$total" -lt "$ESPERADOS" ] && problemas+=("contenedores corriendo: $total/$ESPERADOS")
mal=$(docker compose ps -a --format '{{.Name}} {{.State}} {{.Health}}' 2>/dev/null | awk '$2!="running" || ($3!="" && $3!="healthy") {print $1"("$2" "$3")"}' | tr '\n' ' ')
[ -n "$mal" ] && problemas+=("no sanos: $mal")

# Recursos
disco=$(df --output=pcent / | tail -1 | tr -dc 0-9)
[ "$disco" -ge 85 ] && problemas+=("disco al ${disco}%")
memdisp=$(free -m | awk '/^Mem:/ {print $7}')
[ "$memdisp" -lt 1500 ] && problemas+=("RAM disponible baja: ${memdisp} MB")
swap=$(free -m | awk '/^Swap:/ {print $3}')
[ "$swap" -gt 500 ] && problemas+=("usando swap: ${swap} MB")
carga=$(awk '{print $2}' /proc/loadavg)                      # promedio de 5 min
if awk -v c="$carga" -v n="$(nproc)" 'BEGIN {exit !(c > n * 0.85)}'; then problemas+=("CPU alta: carga $carga en $(nproc) núcleos"); fi
oom=$(journalctl -k --since "-6 min" --no-pager 2>/dev/null | grep -ciE "out of memory|oom-kill|killed process")
[ "$oom" -gt 0 ] && problemas+=("el kernel mató procesos por falta de memoria (OOM)")

# PostgreSQL
conex=$(q "select count(*) from pg_stat_activity")
maxc=$(q "show max_connections")
if [ -z "$conex" ]; then problemas+=("Postgres no responde a psql")
else
  [ "$conex" -gt $(( maxc * 70 / 100 )) ] && problemas+=("conexiones a Postgres: $conex de $maxc")
  bloq=$(q "select count(*) from pg_stat_activity where wait_event_type = 'Lock' and now() - query_start > interval '1 second'")
  [ "${bloq:-0}" -gt 10 ] && problemas+=("$bloq consultas esperando bloqueos")
  idle=$(q "select count(*) from pg_stat_activity where state = 'idle in transaction' and now() - state_change > interval '2 minutes'")
  [ "${idle:-0}" -gt 0 ] && problemas+=("$idle transacciones abiertas y quietas")
fi

# Backups: el último VÁLIDO (con .ok), no cualquier carpeta
ultimo=$(find "$DIR/backups" -mindepth 2 -maxdepth 2 -name .ok -printf '%T@\n' 2>/dev/null | sort -n | tail -1)
if [ -z "$ultimo" ]; then problemas+=("no hay backups locales válidos")
else
  horas=$(( ( $(date +%s) - ${ultimo%.*} ) / 3600 ))
  [ "$horas" -ge 26 ] && problemas+=("último backup válido hace ${horas} h")
fi
# Solo las líneas de la última corrida (desde su "pg_dump"), no errores ya superados.
ultlog=$(tac /var/log/supabase-backup.log 2>/dev/null | awk '{print} / pg_dump$/ {exit}' | tac)
grep -q "AVISO: sin copia externa" <<<"$ultlog" && problemas+=("backups sin copia externa")
grep -qE "ERROR|Failed|failed" <<<"$ultlog" && problemas+=("el último backup registró errores (ver /var/log/supabase-backup.log)")

# Contadores de reservas (migración 0014): deben cuadrar con la cuenta real
desc=$(q "select count(*) from public.ops_counters_check()" 2>/dev/null || true)
[ -n "$desc" ] && [ "$desc" != "0" ] && problemas+=("$desc contadores de reservas no cuadran (select * from ops_counters_check())")

# Backup continuo con WAL (scripts/wal, estado en /var/lib/backup-wal/estado)
EW=/var/lib/backup-wal/estado
WALDIR=/opt/supabase/volumes/db/wal-archive
if [ -d "$WALDIR" ]; then
  pend=$(find "$WALDIR" -maxdepth 1 -type f -regextype posix-extended -regex '.*/[0-9A-F]{24}' -mmin +15 | wc -l)
  [ "$pend" -gt 0 ] && problemas+=("$pend segmentos de WAL sin subir a B2 hace más de 15 min")
  [ -f "$EW/fallo-wal" ] && problemas+=("falló la subida de WAL a B2 (ver /var/log/supabase-wal.log)")
  falla_arch=$(q "select failed_count||' '||coalesce(extract(epoch from (now()-last_failed_time))::int,999999) from pg_stat_archiver")
  [ -n "$falla_arch" ] && [ "${falla_arch#* }" -lt 900 ] && problemas+=("archive_command de Postgres está fallando")
  if [ -f "$EW/ultima-base" ]; then
    [ $(( $(date +%s) - $(cut -d' ' -f1 "$EW/ultima-base") )) -gt $((8 * 86400)) ] && problemas+=("la última base física tiene más de 8 días")
  else problemas+=("no hay base física para PITR"); fi
  [ -f "$EW/verificacion" ] && ! grep -q " huecos=0$" "$EW/verificacion" && problemas+=("hay huecos en el WAL de B2 (lanzar base-subir.sh)")
fi

# Cuota del bucket B2 (lo mide backup.sh tras cada subida, con versiones ocultas). Sin tarjeta
# B2 no cobra: al llenarse RECHAZA las subidas y los backups externos se detienen.
# Mensajes sin números distintos por nivel, para que cada nivel avise una sola vez.
if [ -s /var/lib/onetrue/bucket-bytes ]; then
  by=$(cat /var/lib/onetrue/bucket-bytes); gb=$(awk -v b="$by" 'BEGIN {printf "%.1f", b/1e9}')
  pct=$(( by * 100 / CUOTA ))
  if   [ "$pct" -ge 90 ]; then problemas+=("cuota B2 casi llena: $gb GB de 10 (al llenarse se detienen los backups externos)")
  elif [ "$pct" -ge 75 ]; then problemas+=("cuota B2 pasó tres cuartos: $gb GB de 10")
  elif [ "$pct" -ge 50 ]; then problemas+=("cuota B2 pasó la mitad: $gb GB de 10")
  fi
fi

# API
ANON=$(grep '^ANON_KEY=' .env | cut -d= -f2-)
code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' -H "apikey: $ANON" http://127.0.0.1:8000/auth/v1/health)
[ "$code" != 200 ] && problemas+=("Auth por Kong responde $code")
ext=$(curl -s -o /dev/null -m 10 -w "%{http_code}" -H "apikey: $ANON" https://api.onetrueinc.com/auth/v1/health)
[ "$ext" != 200 ] && problemas+=("HTTPS público responde $ext")
dias=$(( ( $(date -d "$(echo | openssl s_client -connect api.onetrueinc.com:443 -servername api.onetrueinc.com 2>/dev/null | openssl x509 -noout -enddate | cut -d= -f2)" +%s) - $(date +%s) ) / 86400 ))
[ "$dias" -lt 14 ] && problemas+=("certificado vence en $dias días")

if [ ${#problemas[@]} -eq 0 ]; then estado="OK"; else estado=$(printf '%s; ' "${problemas[@]}"); fi
logger -t supabase-monitor "$estado"
[ -f /etc/onetrue/alertas.env ] && . /etc/onetrue/alertas.env
if [ "$estado" = "OK" ] && [ -n "${HEARTBEAT_URL:-}" ]; then curl -s -m 10 -o /dev/null "$HEARTBEAT_URL" || true; fi

# Se compara sin cifras: "RAM 1400 MB" y "RAM 1390 MB" son el mismo problema.
clave=$(tr -d '0-9.' <<<"$estado")
anterior=$(cat "$STATE" 2>/dev/null || echo "OK")
[ "$clave" = "$anterior" ] && exit 0
echo "$clave" > "$STATE"

if [ "$estado" = "OK" ]; then msg="✅ Supabase VPS: todo en orden otra vez"; else msg="⚠️ Supabase VPS ($(hostname)): $estado"; fi
if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ]; then
  curl -s -m 10 -o /dev/null "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" --data-urlencode "text=${msg}" || logger -t supabase-monitor "fallo al enviar Telegram"
fi
