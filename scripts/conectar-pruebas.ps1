# Conecta el entorno de pruebas (Worker onetrue-develop) al Supabase Cloud de PRUEBAS
# (rtaflovadzoanspemxbh) y crea el primer usuario owner del panel. Uso: & .\scripts\conectar-pruebas.ps1
# - Pide las llaves y la contraseña sin mostrarlas; no guarda nada en archivos.
# - Nunca usar aquí llaves del VPS (producción).
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)
$Ref = "rtaflovadzoanspemxbh"
$Url = "https://$Ref.supabase.co"
$UA = "onetrue-pruebas/1.0"   # el User-Agent de PowerShell parece de navegador y Supabase rechaza la llave secreta

function Read-Secret([string]$prompt) {
  $s = Read-Host $prompt -AsSecureString
  try { return [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)) }
  finally { $s.Dispose() }
}

$key = $null; $pass = $null; $tok = $null
try {
  # 1. Llave secreta del proyecto de pruebas -> Worker onetrue-develop
  $key = Read-Secret "1/3 Llave secreta del proyecto Cloud de PRUEBAS (sb_secret_...)"
  if (-not $key.StartsWith("sb_secret_")) { throw "Debe empezar por sb_secret_." }
  $h = @{ apikey = $key }
  $ping = Invoke-WebRequest -Uri "$Url/rest/v1/rpc/ops_ping" -Method Post -Headers $h -UserAgent $UA -ContentType "application/json" -Body "{}" -UseBasicParsing
  Write-Host "La llave funciona en el proyecto de pruebas ($($ping.StatusCode))."
  $key | npx wrangler secret put SUPABASE_SECRET_KEY
  if ($LASTEXITCODE -ne 0) { throw "wrangler no pudo cargar el secreto." }

  # 2. Usuario owner en Supabase Auth (proyecto de pruebas)
  $email = (Read-Host "2/3 Correo del owner del panel de pruebas").Trim().ToLower()
  $name = (Read-Host "Nombre para mostrar").Trim()
  $pass = Read-Secret "Contraseña para ese usuario (minimo 12 caracteres)"
  $pass2 = Read-Secret "Repite la contraseña"
  if ($pass -ne $pass2) { throw "Las contraseñas no coinciden." }; $pass2 = $null
  if ($pass.Length -lt 12) { throw "La contraseña debe tener al menos 12 caracteres." }
  $body = [Text.Encoding]::UTF8.GetBytes((@{ email = $email; password = $pass; email_confirm = $true } | ConvertTo-Json -Compress))
  try {
    Invoke-RestMethod -Uri "$Url/auth/v1/admin/users" -Method Post -Headers $h -UserAgent $UA -ContentType "application/json; charset=utf-8" -Body $body | Out-Null
    Write-Host "Usuario creado en Auth."
  } catch {
    if ("$_" -match "already|registered|exists") { Write-Host "Ese correo ya existia en Auth; se usa el mismo usuario." } else { throw }
  }
  $pass = $null; $body = $null

  # 3. Darle el rol owner (admin_bootstrap_owner solo corre como postgres: va por la API de administracion)
  $tok = Read-Secret "3/3 Token personal de Supabase (sbp_...), el mismo de antes o uno nuevo"
  if (-not $tok.StartsWith("sbp_")) { throw "Debe empezar por sbp_." }
  $q = "select public.admin_bootstrap_owner('" + $email.Replace("'", "''") + "', '" + $name.Replace("'", "''") + "') as r"
  $qb = [Text.Encoding]::UTF8.GetBytes((@{ query = $q } | ConvertTo-Json -Compress))
  $r = Invoke-RestMethod -Uri "https://api.supabase.com/v1/projects/$Ref/database/query" -Method Post -Headers @{ Authorization = "Bearer $tok" } -UserAgent $UA -ContentType "application/json; charset=utf-8" -Body $qb
  Write-Host ("Owner: " + $r[0].r) -ForegroundColor Green
  Write-Host "Ya puedes borrar el token sbp_ en supabase.com/dashboard/account/tokens."
} finally {
  $key = $null; $pass = $null; $tok = $null
}
