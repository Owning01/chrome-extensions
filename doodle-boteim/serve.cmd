@echo off
setlocal
title Doodle District (mirror local + boteim)
cd /d "%~dp0web"
set "PY=py"
where py >nul 2>nul || set "PY=python"
echo.
echo   Sirviendo http://127.0.0.1:8765/   (cerrar esta ventana o Ctrl+C para salir)
echo   Se carga solo web\boteim.js. Teclas: V=aim  B=esp  N=fire  M=hud
echo.
start "" "http://127.0.0.1:8765/"
"%PY%" -m http.server 8765
