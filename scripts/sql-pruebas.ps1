# Aplica un archivo SQL (una migración) en el Supabase Cloud de PRUEBAS (rtaflovadzoanspemxbh),
# en una sola transacción, con la API de administración de Supabase.
# Uso: & .\scripts\sql-pruebas.ps1 supabase\migrations\0016_panel_todos.sql
# Pide un token personal (sbp_...) sin mostrarlo y no lo guarda. Nunca usar con producción (VPS).
param([Parameter(Mandatory = $true)][string]$Archivo)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)
$Ref = "rtaflovadzoanspemxbh"
if (-not (Test-Path $Archivo)) { throw "No existe $Archivo" }

$s = Read-Host "Token personal de Supabase (sbp_...)" -AsSecureString
$tok = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
$s.Dispose()
try {
  if (-not $tok.StartsWith("sbp_")) { throw "Debe empezar por sbp_." }
  $sql = [IO.File]::ReadAllText((Resolve-Path $Archivo), [Text.Encoding]::UTF8)
  $body = [Text.Encoding]::UTF8.GetBytes((@{ query = "begin;`n" + $sql + "`ncommit;" } | ConvertTo-Json -Compress -Depth 3))
  Invoke-RestMethod -Uri "https://api.supabase.com/v1/projects/$Ref/database/query" -Method Post `
    -Headers @{ Authorization = "Bearer $tok" } -UserAgent "onetrue-pruebas/1.0" `
    -ContentType "application/json; charset=utf-8" -Body $body -TimeoutSec 300 | Out-Null
  Write-Host ("Aplicado en pruebas: {0}" -f (Split-Path $Archivo -Leaf)) -ForegroundColor Green
} finally { $tok = $null }
