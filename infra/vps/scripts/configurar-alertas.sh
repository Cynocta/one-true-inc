#!/bin/bash
# Carga el bot de Telegram (y opcionalmente el latido externo) para monitor.sh.
# Ejecutar en el VPS:  /opt/supabase/scripts/configurar-alertas.sh
# Pide el token sin mostrarlo, escribe /etc/onetrue/alertas.env (600) y manda un mensaje de prueba.
set -euo pipefail
umask 077
read -rsp "Token del bot de Telegram (no se muestra): " TOKEN; echo
read -rp  "ID del grupo de alertas (empieza con -100…): " CHAT
read -rp  "URL de latido externo (Enter para omitir): " HB
mkdir -p /etc/onetrue
printf 'TELEGRAM_BOT_TOKEN=%s\nTELEGRAM_CHAT_ID=%s\nHEARTBEAT_URL=%s\n' "$TOKEN" "$CHAT" "$HB" > /etc/onetrue/alertas.env
chmod 600 /etc/onetrue/alertas.env
r=$(curl -s -m 10 "https://api.telegram.org/bot${TOKEN}/sendMessage" \
  --data-urlencode "chat_id=${CHAT}" --data-urlencode "text=✅ Alertas del VPS de Supabase conectadas ($(hostname))")
if grep -q '"ok":true' <<<"$r"; then echo "Mensaje de prueba enviado. Revisa el grupo."
else echo "Telegram respondió: $(grep -o '"description":"[^"]*"' <<<"$r")"; exit 1; fi
rm -f /var/lib/supabase-monitor.state   # el próximo monitor.sh avisa el estado actual
