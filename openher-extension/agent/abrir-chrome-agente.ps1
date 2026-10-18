# Abre Chrome con el puerto de depuracion, que es lo que habilita el clic real y
# el teclado del agente local.
#
#   powershell -ExecutionPolicy Bypass -File agent\abrir-chrome-agente.ps1
#   powershell -ExecutionPolicy Bypass -File agent\abrir-chrome-agente.ps1 -PerfilActual
#
# Por que hace falta y por que no se puede automatizar del todo:
#
# Chrome no expone el puerto de DevTools en caliente: hay que arrancarlo con
# --remote-debugging-port. Si Chrome ya esta abierto, abrirlo de nuevo con el flag
# no hace nada (el proceso existente gana) y cerrarlo a la fuerza pierde las
# pestanas del usuario. Por eso el script NO cierra tu Chrome: te ofrece las dos
# salidas y vos elegis.
#
#   (default)  Perfil separado, en %LOCALAPPDATA%\OpenHer\ChromeAgente.
#              No toca el Chrome que ya tenes abierto ni tus sesiones. Ideal para
#              probar; la contra es que es otro perfil (sin tus extensiones ni tu
#              login).
#
#   -PerfilActual   Arranca con tu perfil de siempre. Para que el flag tome, tenes
#              que cerrar Chrome antes (cerralo vos; el script no lo hace).
#
# El resto del chat (editar la pagina, buscar, leer, llenar campos, modo oscuro,
# transcripciones) NO necesita este puerto: funciona igual sin el.
#
# SIN ACENTES NI ENIE, a proposito: PowerShell 5.1 lee un .ps1 sin BOM como ANSI.

[CmdletBinding()]
param(
    [switch]$PerfilActual,
    [int]$Puerto = 9222
)

$ErrorActionPreference = 'Stop'
$candidates = @(
    (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
    (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
)
$chrome = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($null -eq $chrome) {
    Write-Host '!!  No encuentro Chrome.' -ForegroundColor Yellow
    Write-Host '   Si esta en otro lado, abrilo a mano con el flag:'
    Write-Host '     chrome.exe --remote-debugging-port=9222'
    exit 1
}

$yaAbierto = (Get-Process chrome -ErrorAction SilentlyContinue | Measure-Object).Count -gt 0
$flag = "--remote-debugging-port=$Puerto"

if ($PerfilActual) {
    if ($yaAbierto) {
        Write-Host '!!  Chrome esta abierto.' -ForegroundColor Yellow
        Write-Host '   Con Chrome ya corriendo el flag no se aplica: cerralo del todo y volve a correr este comando.'
        Write-Host '   Si queres evitar esto, usalo sin -PerfilActual (perfil separado, no toca lo que tenes abierto).'
        exit 1
    }
    Write-Host 'Abriendo Chrome con TU perfil y el puerto de depuracion...' -ForegroundColor Green
    Start-Process -FilePath $chrome -ArgumentList $flag
    exit 0
}

# Perfil separado: se puede abrir aunque Chrome ya este corriendo.
$profileDir = Join-Path $env:LOCALAPPDATA 'OpenHer\ChromeAgente'
Write-Host 'Abriendo un Chrome aparte para el agente...' -ForegroundColor Green
Write-Host "  perfil: $profileDir"
Write-Host "  puerto: $Puerto"
Write-Host '  (no toca el Chrome que ya tenes abierto; este es otro perfil, sin tus sesiones)'
Start-Process -FilePath $chrome -ArgumentList @($flag, "--user-data-dir=$profileDir")