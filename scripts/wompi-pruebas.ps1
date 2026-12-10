# Carga las llaves SANDBOX de Wompi en el entorno de pruebas (Worker onetrue-develop).
# Uso: & .\scripts\wompi-pruebas.ps1   (Wompi comercios > Desarrolladores > Llaves del API, modo Sandbox)
# - Rechaza llaves de produccion (pub_prod_, prv_prod_, prod_integrity_, prod_events_).
# - Las secretas se piden sin mostrarlas y van directo a wrangler; no quedan en archivos.
# - La publica (pub_test_) se escribe en wrangler.jsonc: es publica y va al navegador.
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)
$Api = "https://sandbox.wompi.co/v1"
$UA = "onetrue-pruebas/1.0"

function Read-Secret([string]$prompt) {
  $s = Read-Host $prompt -AsSecureString
  try { return [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)).Trim() }
  finally { $s.Dispose() }
}
function Put-Secret([string]$name, [string]$value) {
  $value | npx wrangler secret put $name
  if ($LASTEXITCODE -ne 0) { throw "wrangler no pudo cargar $name." }
}

$integ = $null; $events = $null; $prv = $null
try {
  # 1. Llave publica: se valida contra Wompi sandbox
  $pub = (Read-Host "1/4 Llave publica (pub_test_...)").Trim()
  if (-not $pub.StartsWith("pub_test_")) { throw "Debe empezar por pub_test_ (sandbox). No se cambio nada." }
  $m = Invoke-RestMethod -Uri "$Api/merchants/$pub" -UserAgent $UA
  Write-Host ("Comercio sandbox: {0}" -f $m.data.name)

  # 2-4. Secretos
  $integ = Read-Secret "2/4 Secreto de integridad (test_integrity_...)"
  if (-not $integ.StartsWith("test_integrity_")) { throw "Debe empezar por test_integrity_. No se cambio nada." }
  $events = Read-Secret "3/4 Secreto de eventos (test_events_...)"
  if (-not $events.StartsWith("test_events_")) { throw "Debe empezar por test_events_. No se cambio nada." }
  $prv = Read-Secret "4/4 Llave privada (prv_test_...)"
  if (-not $prv.StartsWith("prv_test_")) { throw "Debe empezar por prv_test_. No se cambio nada." }
  Invoke-RestMethod -Uri "$Api/transactions?reference=onetrue-verificacion-llave" -Headers @{ Authorization = "Bearer $prv" } -UserAgent $UA | Out-Null
  Write-Host "La llave privada funciona en sandbox."

  Put-Secret "WOMPI_INTEGRITY_SECRET" $integ
  Put-Secret "WOMPI_EVENTS_SECRET" $events
  Put-Secret "WOMPI_PRIVATE_KEY" $prv

  $f = "wrangler.jsonc"
  $t = [IO.File]::ReadAllText($f)
  $n = [regex]::Replace($t, '"WOMPI_PUBLIC_KEY":\s*"[^"]*"', ('"WOMPI_PUBLIC_KEY": "' + $pub + '"'))
  if ($n -eq $t -and -not $t.Contains($pub)) { throw "No encontre WOMPI_PUBLIC_KEY en wrangler.jsonc." }
  [IO.File]::WriteAllText($f, $n, (New-Object Text.UTF8Encoding($false)))
  Write-Host "Listo: 3 secretos en onetrue-develop y la llave publica en wrangler.jsonc. Avisale a Claude." -ForegroundColor Green
} finally {
  $integ = $null; $events = $null; $prv = $null
}
