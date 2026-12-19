#!/usr/bin/env bash
# Prueba de humo después de desplegar (fase 3 de docs/plan-ci-pruebas.md). Solo lee: no crea pedidos.
#
#   bash scripts/humo-pruebas.sh                         contra https://pruebas.onetrueinc.com
#   bash scripts/humo-pruebas.sh https://otra-url  SHA   y espera que /version.txt diga ese commit
#
# Gasta ~10 solicitudes del tope diario de Workers.
set -uo pipefail

BASE="${1:-https://pruebas.onetrueinc.com}"
SHA="${2:-}"
UA="onetrue-ci-humo/1.0"
FALLAS=0
ok()   { echo "  ✓ $*"; }
mal()  { echo "  ✗ $*"; FALLAS=$((FALLAS + 1)); }
get()  { curl -s -A "$UA" --max-time 15 "$@"; }

# 1. Que ya esté sirviendo la versión recién desplegada (Cloudflare tarda unos segundos)
if [ -n "$SHA" ]; then
  for i in $(seq 1 24); do
    v=$(get "$BASE/version.txt?t=$(date +%s)" | tr -d '[:space:]')
    [ "$v" = "$SHA" ] && break
    sleep 5
  done
  [ "$v" = "$SHA" ] && ok "versión desplegada: ${SHA:0:7}" || mal "sigue otra versión (${v:0:12}), se esperaba ${SHA:0:7}"
fi

# 2. Worker y base de pruebas
h=$(get -w '\n%{http_code}' "$BASE/api/health")
code=${h##*$'\n'}; body=${h%$'\n'*}
if [ "$code" = 200 ] && [[ "$body" == *'"db":true'* ]]; then ok "/api/health 200, base responde"; else mal "/api/health $code $body"; fi
[[ "$body" == *'"payments":true'* ]] && ok "llaves de Wompi cargadas" || mal "faltan las llaves de Wompi en el Worker ($body)"

# 3. Catálogo con productos y variantes
c=$(get -w '\n%{http_code}' "$BASE/api/shop/catalog")
code=${c##*$'\n'}; body=${c%$'\n'*}
if [ "$code" = 200 ] && [[ "$body" == *'"products":[{'* ]] && [[ "$body" == *'"sku":'* ]]; then ok "/api/shop/catalog 200 con productos"; else mal "/api/shop/catalog $code ${body:0:200}"; fi

# 4. Páginas: tienda y panel cargan y no se indexan
for ruta in / /es/tienda/ /admin/; do
  hdr=$(curl -s -A "$UA" --max-time 15 -o /dev/null -D - "$BASE$ruta")
  code=$(printf '%s' "$hdr" | head -1 | awk '{print $2}')
  if [ "$code" != 200 ]; then mal "$ruta $code"; continue; fi
  printf '%s' "$hdr" | grep -qi '^x-robots-tag:.*noindex' && ok "$ruta 200, noindex" || mal "$ruta sin X-Robots-Tag noindex"
done

# 5. Lo que debe seguir cerrado
code=$(get -o /dev/null -w '%{http_code}' -H 'x-ot-admin: 1' "$BASE/api/admin/me")
[ "$code" = 401 ] && ok "panel sin sesión → 401" || mal "/api/admin/me sin sesión respondió $code"
# (un POST sin firma dispararía una alerta real a Telegram: solo se prueba que no acepte GET)
code=$(get -o /dev/null -w '%{http_code}' "$BASE/api/wompi/webhook")
[ "$code" = 405 ] && ok "webhook de Wompi solo acepta POST" || mal "GET /api/wompi/webhook respondió $code"

if [ "$FALLAS" -gt 0 ]; then echo "✗ Humo: $FALLAS falla(s) en $BASE"; exit 1; fi
echo "✓ Humo: todo bien en $BASE"
