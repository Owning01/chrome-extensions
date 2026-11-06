$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force -Path bin | Out-Null

# -H windowsgui: sin ventana de consola. Los mensajes van a dm-local.log.
go build -trimpath -ldflags "-s -w -H windowsgui" -o bin/dm-local.exe .
if ($LASTEXITCODE -ne 0) { throw "falló go build" }

Write-Host "Listo: $PSScriptRoot\bin\dm-local.exe"
