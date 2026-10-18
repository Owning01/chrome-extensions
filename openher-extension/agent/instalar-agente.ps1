# Instala el arranque automatico del agente local (clic real y teclado).
#
#   powershell -ExecutionPolicy Bypass -File agent\instalar-agente.ps1
#
# Que hace y que NO hace, para que la decision sea informada:
#
# - Una extension de Chrome no puede arrancar procesos del sistema: no existe API
#   para eso. El arranque automatico hay que instalarlo una vez desde Windows, y
#   por eso este script.
# - Instala un acceso directo en la carpeta de Inicio del usuario: es el mecanismo
#   que no pide permisos de administrador y que sobrevive en una maquina sin
#   permisos. Se descarto la tarea programada porque con politicas de grupo la
#   borra el administrador.
# - Genera agent\run-agent.vbs con las rutas absolutas de node y del server. En
#   Inicio de Windows no hay PATH ni directorio de trabajo garantizados, y un
#   acceso directo que depende de los dos no arranca (y no dice nada).
# - `-Desinstalar` lo saca.
#
# Lo que sigue siendo manual (y no se puede automatizar sin tocar tu Chrome):
# abrir Chrome con --remote-debugging-port=9222. Se puede agregar el flag al
# acceso directo de Chrome, pero si Chrome ya esta abierto el flag no se aplica,
# y cerrarlo a la fuerza pierde las pestanas abiertas. Por eso el script lo
# recuerda en vez de hacerlo.
#
# SIN ACENTES NI ENIE, a proposito: PowerShell 5.1 lee un .ps1 sin BOM como ANSI
# y las letras acentuadas se vuelven basura ("MIRA" con dos letras raras). Los
# archivos que ejecuta el sistema operativo se escriben en ASCII; los .js y .md
# si pueden llevar acentos porque los lee Node con UTF-8.
#
# Funciona con Windows PowerShell 5.1 y con PowerShell 7.

[CmdletBinding()]
param(
    [switch]$Desinstalar,
    [switch]$Forzar
)

$ErrorActionPreference = 'Stop'
$agentDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoDir = Split-Path -Parent $agentDir
$server = Join-Path $agentDir 'server.mjs'
$startup = [Environment]::GetFolderPath('Startup')
$linkPath = Join-Path $startup 'OpenHer - agente local.lnk'
$launcher = Join-Path $agentDir 'run-agent.vbs'
$agentUrl = 'http://127.0.0.1:7331'
$logFile = Join-Path $agentDir 'logs\agent.log'

# wscript.exe vive en System32, no en %WINDIR% (lo dio por inexistente la
# primera vez: el acceso directo apuntaba a C:\Windows\wscript.exe).
$wscript = Join-Path $env:WINDIR 'System32\wscript.exe'

function Info($message) { Write-Host "  $message" -ForegroundColor DarkGray }
function Ok($message) { Write-Host "OK  $message" -ForegroundColor Green }
function Warn($message) { Write-Host "!!  $message" -ForegroundColor Yellow }

# Invoke-WebRequest en 5.1 exige -UseBasicParsing, y en 7 avisa si lo mandas.
$script:webArgs = @{}
if ($PSVersionTable.PSVersion.Major -lt 7) { $script:webArgs.UseBasicParsing = $true }

function Get-AgentPing {
    try {
        $response = Invoke-WebRequest -Uri "$agentUrl/ping" -TimeoutSec 3 -ErrorAction Stop @script:webArgs
        return ($response.Content | ConvertFrom-Json)
    } catch {
        return $null
    }
}

if ($Desinstalar) {
    if (Test-Path $linkPath) {
        Remove-Item $linkPath -Force
        Ok "Arranque automatico eliminado."
    } else {
        Info "No habia ningun acceso directo instalado."
    }
    if (Test-Path $launcher) { Remove-Item $launcher -Force }
    Info "El agente que este corriendo sigue andando: cerralo con Ctrl+C si esta en primer plano."
    exit 0
}

# -- dependencias ------------------------------------------------------------
if (-not (Test-Path $server)) { throw "No encuentro $server" }

$node = Get-Command node -ErrorAction SilentlyContinue
if ($null -eq $node) {
    Warn "No encuentro 'node' en el PATH."
    Warn "Instalalo y volve a correr el script (el agente es un proceso Node)."
    exit 1
}
if (-not (Test-Path $wscript)) {
    Warn "No encuentro wscript.exe en $wscript."
    Warn "Sin el no hay forma de arrancar el agente sin ventana."
    exit 1
}

# -- launcher con rutas absolutas --------------------------------------------
# Se genera con las rutas ya resueltas: en Inicio de Windows el PATH puede no
# tener node y el directorio de trabajo no es el del repo. Sin esto el agente
# arrancaba a veces y no otras, sin mensaje.
$nodePath = $node.Source
$vbs = @"
' Generado por instalar-agente.ps1. No editar a mano: se regenera cada install.
Option Explicit
Dim shell
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = "$repoDir"
shell.Run """$nodePath"" ""$server""", 0, False
"@
[IO.File]::WriteAllText($launcher, $vbs, (New-Object Text.ASCIIEncoding))

if (-not (Test-Path $startup)) { throw "No existe la carpeta de Inicio: $startup" }
# El estado se lee ANTES de crear el acceso directo: despues de `$link.Save()`
# el archivo existe siempre, y preguntar despues daba "ya estaba instalado"
# incluso en la primera pasada.
$preexistente = Test-Path $linkPath

$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($linkPath)
$link.TargetPath = $wscript
$link.Arguments = '"' + $launcher + '"'
$link.WorkingDirectory = $repoDir
# 7 = minimizada: el .vbs ya corre sin ventana, esto cubre el caso de que
# wscript falle y abra su propia consola.
$link.WindowStyle = 7
$link.Description = 'Agente local de OpenHer (clic real y teclado)'
$link.Save()

if ($preexistente -and (-not $Forzar)) {
    Info "Ya estaba instalado; se actualizaron el acceso directo y el launcher."
} else {
    Ok "Arranque automatico instalado."
}
Info "Acceso directo: $linkPath"
Info "Arranca solo al iniciar sesion, sin ventana y en segundo plano."
Info "node: $nodePath ($(& $nodePath --version))"

# -- dejarlo corriendo ahora -------------------------------------------------
# Instalar el acceso directo no levanta nada hasta el proximo inicio de sesion, y
# el usuario viene a instalarlo justo porque lo necesita ahora.
$ping = Get-AgentPing
if ($null -ne $ping) {
    Ok "El agente ya estaba corriendo (version $($ping.result.version))."
} else {
    Start-Process -FilePath $wscript -ArgumentList "`"$launcher`"" -WorkingDirectory $repoDir
    Start-Sleep -Seconds 2
    $ping = Get-AgentPing
    if ($null -eq $ping) {
        Warn "El agente arranco pero no respondio al ping. MIRA EL REGISTRO:"
        Info $logFile
        exit 1
    }
    Ok "Agente corriendo (pid $($ping.result.pid), version $($ping.result.version))."
}

if ($ping.result.browser -ne $true) {
    Warn "Chrome no contesta en el puerto 9222: el clic real y el teclado no van a funcionar."
    Info "Necesita: chrome.exe --remote-debugging-port=9222"
    Info "(La transcripcion de video y la edicion de la pagina no dependen del navegador.)"
}

Write-Host ''
Info "Log del agente: $logFile"
Info "Para sacarlo: powershell -ExecutionPolicy Bypass -File agent\instalar-agente.ps1 -Desinstalar"