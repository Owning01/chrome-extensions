$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path "bin\dm-local.exe")) { & .\build.ps1 }

$exe = Join-Path $PSScriptRoot "bin\dm-local.exe"
$startup = [Environment]::GetFolderPath("Startup")
$lnk = Join-Path $startup "DescargadorLocal.lnk"

$ws = New-Object -ComObject WScript.Shell
$s = $ws.CreateShortcut($lnk)
$s.TargetPath = $exe
$s.Arguments = "--port 8790"
$s.WorkingDirectory = (Join-Path $PSScriptRoot "bin")
$s.WindowStyle = 7
$s.Description = "Servidor local del Descargador Multimedia"
$s.Save()

$vivo = $false
try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:8790/health" -UseBasicParsing -TimeoutSec 2
    $vivo = $r.StatusCode -eq 200
} catch { }

if (-not $vivo) {
    Start-Process -FilePath $exe -ArgumentList "--port", "8790" -WindowStyle Hidden
    Start-Sleep -Seconds 2
}

$estado = "apagado"
try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:8790/health" -UseBasicParsing -TimeoutSec 3
    if ($r.StatusCode -eq 200) { $estado = "listo" }
} catch { }

Write-Host "Acceso directo: $lnk"
Write-Host "Servidor: $estado en http://127.0.0.1:8790"
