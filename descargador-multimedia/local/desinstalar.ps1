$ErrorActionPreference = "SilentlyContinue"
$lnk = Join-Path ([Environment]::GetFolderPath("Startup")) "DescargadorLocal.lnk"
if (Test-Path $lnk) { Remove-Item $lnk -Force }
Get-Process dm-local | Stop-Process -Force
Write-Host "Servidor local detenido y acceso directo eliminado."
