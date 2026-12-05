# Genera ADMIN_SESSION_SECRET (32 bytes aleatorios en base64) y lo carga en el Worker de pruebas
# sin mostrarlo ni guardarlo en ningún archivo. Uso: & .\scripts\secreto-panel.ps1
$ErrorActionPreference = "Stop"
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Convert]::ToBase64String($bytes) | npx wrangler secret put ADMIN_SESSION_SECRET
Remove-Variable bytes
