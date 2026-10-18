@echo off
rem Configuracion unica: abre el Chrome del puente para instalar la extension
rem e iniciar sesion. Despues cerralo y listo.
echo.
echo   Se va a abrir una ventana de Chrome SOLO para configurar.
echo   1) En extensiones: activa "Modo de desarrollador" y "Cargar descomprimida".
echo      Elegi esta carpeta: %~dp0extension
echo      Chrome va a pedir aceptar el permiso "Depurar otros programas".
echo      Sin ese permiso no se pueden generar imagenes en Flow.
echo   2) Inicia sesion en Gemini y en Flow.
echo   3) Cerra esa ventana.
echo.
pause
start "" "%~dp0GeneradorFotos\GeneradorFotos.exe" --setup --data "%~dp0data" --profile "%~dp0chrome-profile"
