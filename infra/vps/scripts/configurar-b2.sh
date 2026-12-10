#!/bin/bash
# Configura la copia externa de backups en Backblaze B2, cifrada con rclone crypt.
# Ejecutar en el VPS:  ssh -t onetrue /opt/supabase/scripts/configurar-b2.sh
# Pide los datos sin mostrarlos. Crea en /root/.config/rclone/rclone.conf (600):
#   b2-onetrue:       el bucket (backend nativo b2; "borrar" = ocultar)
#   onetrue-backup:   capa cifrada encima (contenido y nombres); es la que usan los backups
# La llave debe ser SOLO de ese bucket y SIN deleteFiles (ver docs/backup-externo-b2.md).
# Las claves de cifrado se generan aquí y se muestran UNA vez: guardarlas en dos lugares
# fuera del VPS. Sin ellas los backups externos no se pueden leer.
# Si ya existe onetrue-backup: no lo pisa (cambiar las claves dejaría ilegibles los backups
# anteriores); para rehacerlo, borrar a mano los dos remotos.
set -euo pipefail
umask 077
CONF=/root/.config/rclone/rclone.conf
if rclone listremotes 2>/dev/null | grep -qx "onetrue-backup:"; then
  echo "Ya existe el remoto onetrue-backup:. No se modifica."; exit 1
fi
read -rp  "Nombre del bucket B2: " BUCKET
read -rp  "keyID de la llave del VPS: " KEYID
read -rsp "applicationKey (no se muestra): " KEY; echo
[[ "$BUCKET" =~ ^[a-z0-9-]{6,63}$ && "$KEYID" =~ ^[0-9a-f]{20,30}$ && ${#KEY} -ge 20 ]] || { echo "Datos con formato inesperado"; exit 1; }
rclone config create b2-onetrue b2 account="$KEYID" key="$KEY" hard_delete=false --non-interactive >/dev/null
P1=$(openssl rand -base64 32 | tr -d '\n'); P2=$(openssl rand -base64 32 | tr -d '\n')
rclone config create onetrue-backup crypt remote="b2-onetrue:${BUCKET}/supabase" \
  password="$(rclone obscure "$P1")" password2="$(rclone obscure "$P2")" --non-interactive >/dev/null
chmod 600 "$CONF"

echo "Probando escribir, leer, ocultar y que NO pueda borrar definitivamente..."
f="_prueba/$(date -u +%Y%m%dT%H%M%SZ).txt"
echo "prueba" | rclone rcat "onetrue-backup:$f"
[ "$(rclone cat "onetrue-backup:$f")" = prueba ] && echo "  ✔ escribe y lee (cifrado)"
rclone deletefile "onetrue-backup:$f" && echo "  ✔ ocultar funciona"
[ -z "$(rclone lsf onetrue-backup:_prueba/)" ] && echo "  ✔ ya no se ve"
v=$(rclone lsf -R --b2-versions "b2-onetrue:${BUCKET}/supabase" | grep -c . || true)
echo "  ✔ quedan $v versiones ocultas recuperables (las elimina el ciclo de vida a los 7 días)"
if rclone purge "b2-onetrue:${BUCKET}/supabase" -q 2>/dev/null && [ -z "$(rclone lsf -R --b2-versions "b2-onetrue:${BUCKET}/supabase")" ]; then
  echo "  ✘ ATENCIÓN: la llave PUEDE borrar definitivamente. Crear una sin deleteFiles."
else
  echo "  ✔ la llave no puede borrar definitivamente"
fi
echo
echo "================ GUARDA ESTO FUERA DEL VPS (en dos lugares) ================"
echo "rclone crypt password : $P1"
echo "rclone crypt password2: $P2"
echo "bucket: ${BUCKET}  prefijo: supabase/  (cifrado, también los nombres)"
echo "============================================================================"
echo "Listo. Para probar ya: /opt/supabase/scripts/backup.sh"
