# Crea el bucket de PRODUCCION de backups en Backblaze B2 y la llave del VPS, desde TU PC.
# Usa la CLI oficial de B2 en Docker (backblazeit/b2). La llave maestra solo se usa aqui, en
# memoria, y nunca va al VPS.
#   - Bucket privado onetrue-backups-<aleatorio>, con ciclo de vida: lo oculto se elimina a
#     los 7 dias y las subidas grandes sin terminar se cancelan al dia.
#   - Llave SOLO para ese bucket y SIN deleteFiles: el VPS puede subir, leer y ocultar, pero
#     no borrar definitivamente (si alguien entra al VPS no puede destruir los backups).
# Uso (PowerShell, raiz del repo):  powershell -ExecutionPolicy Bypass -File infra\vps\crear-bucket-b2.ps1
# (Solo ASCII: PowerShell 5.1 lee los .ps1 sin BOM como ANSI.)
# El script para la CLI viaja en base64 por variable de entorno: PowerShell 5.1 rompe las
# comillas dobles de los argumentos que le pasa a docker.
docker info --format '{{.ServerVersion}}' *> $null
if ($LASTEXITCODE -ne 0) { Write-Host "Docker no esta corriendo. Abre Docker Desktop, espera a que diga 'Engine running' y vuelve a correr esto."; exit 1 }

Write-Host "Necesitas la llave MAESTRA de B2 (consola > Application Keys > Master Application Key)."
$id  = (Read-Host "keyID maestro").Trim()
$sec = Read-Host "applicationKey maestra (no se muestra)" -AsSecureString
$key = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)).Trim()
if ($id -notmatch '^[0-9a-f]{12,30}$' -or $key.Length -lt 20) { Write-Host "keyID o applicationKey vacios o con formato inesperado."; exit 1 }
$env:B2_APPLICATION_KEY_ID = $id
$env:B2_APPLICATION_KEY = $key
$sufijo = -join ((97..122) + (48..57) | Get-Random -Count 8 | ForEach-Object { [char]$_ })
$env:OT_BUCKET = "onetrue-backups-$sufijo"

$sh = @'
set -e
b2 account authorize >/dev/null
echo "Buckets que ya existen en la cuenta:"
b2 bucket list | sed 's/^/  /'
LC='[{"fileNamePrefix":"","daysFromUploadingToHiding":null,"daysFromHidingToDeleting":7,"daysFromStartingToCancelingUnfinishedLargeFiles":1}]'
b2 bucket create --lifecycle-rules "$LC" "$OT_BUCKET" allPrivate >/dev/null
echo "Bucket creado: $OT_BUCKET (privado; lo oculto se elimina a los 7 dias)"
b2 bucket get "$OT_BUCKET" | grep -q daysFromHidingToDeleting && echo "  regla de ciclo de vida: ok"
echo
echo "LLAVE DEL VPS (se muestra UNA sola vez): <keyID> <applicationKey>"
b2 key create --bucket "$OT_BUCKET" onetrue-vps listBuckets,listFiles,readFiles,writeFiles
'@
$env:OT_SH = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($sh.Replace("`r", "")))
try {
  docker run --rm -e B2_APPLICATION_KEY_ID -e B2_APPLICATION_KEY -e OT_BUCKET -e OT_SH --entrypoint sh backblazeit/b2:latest -c 'echo $OT_SH | base64 -d | sh'
  $ok = ($LASTEXITCODE -eq 0)
} finally {
  Remove-Item Env:B2_APPLICATION_KEY, Env:B2_APPLICATION_KEY_ID, Env:OT_SH -ErrorAction SilentlyContinue
}
if (-not $ok) { Write-Host ""; Write-Host "FALLO: revisa el mensaje de arriba. No sigas con el VPS."; exit 1 }
Write-Host ""
Write-Host "Ahora, en esta misma terminal:  ssh -t onetrue /opt/supabase/scripts/configurar-b2.sh"
Write-Host "Bucket: $env:OT_BUCKET  |  keyID y applicationKey: la linea de LLAVE DEL VPS (no la maestra)."
