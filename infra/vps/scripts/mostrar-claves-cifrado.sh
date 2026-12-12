#!/bin/bash
# Muestra en pantalla las 2 contraseñas de cifrado de la copia externa (rclone crypt) para guardarlas
# fuera del VPS. Solo para una terminal interactiva: no escribe nada a disco ni a logs, y al
# presionar Enter limpia la pantalla y el historial de desplazamiento.
# Uso (desde tu PC):  ssh -t onetrue /opt/supabase/scripts/mostrar-claves-cifrado.sh
set -euo pipefail
[ -t 1 ] || { echo "Córrelo en una terminal interactiva (ssh -t)." >&2; exit 1; }
CONF=$(rclone config file | tail -1)
val() { awk -F' = ' -v s="[$1]" -v k="$2" '/^\[/{x=$0} x==s && $1==k {print $2}' "$CONF"; }
O1=$(val onetrue-backup password); O2=$(val onetrue-backup password2)
REMOTO=$(val onetrue-backup remote)
[ -n "$O1" ] && [ -n "$O2" ] || { echo "No encuentro el remoto onetrue-backup en $CONF" >&2; exit 1; }
cat <<EOF

  Copia externa de backups (Backblaze B2, cifrado rclone crypt)
  Remoto: $REMOTO

  rclone crypt password : $(rclone reveal "$O1")
  rclone crypt password2: $(rclone reveal "$O2")

  Guárdalas en DOS sitios fuera del VPS (por ejemplo, otro gestor y una copia en papel).
  Sin ellas los backups de B2 no se pueden leer. Para probarlas: bash infra/dr/simulacro.sh

EOF
read -rp "  Presiona Enter cuando las hayas guardado (se borra la pantalla)… " _
printf '\033[H\033[2J\033[3J'
