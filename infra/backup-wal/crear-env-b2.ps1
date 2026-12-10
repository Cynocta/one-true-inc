# Guarda la llave de aplicacion de B2 para la PoC en un archivo FUERA del repo, sin mostrarla.
# Uso (PowerShell, desde la raiz del repo):  powershell -ExecutionPolicy Bypass -File infra\backup-wal\crear-env-b2.ps1
# (Solo ASCII: PowerShell 5.1 lee los .ps1 sin BOM como ANSI y rompe las tildes.)
$archivo = Join-Path $env:USERPROFILE ".onetrue-poc-b2.env"
function Pedir($texto, $patron) {
  while ($true) {
    $v = (Read-Host $texto).Trim()
    if ($v -match $patron) { return $v }
    Write-Host "  Valor vacio o con formato inesperado, intenta de nuevo."
  }
}
$bucket = Pedir "Nombre del bucket de prueba" '^[a-z0-9-]{6,63}$'
$keyId  = Pedir "keyID de la llave (empieza con 00..., aparece junto a keyName)" '^[0-9a-f]{20,30}$'
do {
  $sec = Read-Host "applicationKey (no se muestra)" -AsSecureString
  $key = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)).Trim()
  if ($key.Length -lt 20) { Write-Host "  La applicationKey parece incompleta, intenta de nuevo." }
} while ($key.Length -lt 20)
$txt = "B2_BUCKET=$bucket`nB2_KEY_ID=$keyId`nB2_APP_KEY=$key`n"
if (Test-Path $archivo) { icacls $archivo /grant:r "$($env:USERNAME):(R,W)" | Out-Null }
[IO.File]::WriteAllText($archivo, $txt, (New-Object Text.UTF8Encoding($false)))
icacls $archivo /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
Write-Host "Guardado en $archivo (solo tu usuario puede leerlo). Avisale a Claude que ya esta."
