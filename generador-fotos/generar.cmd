@echo off
rem Genera una imagen con Flow y la deja en el Escritorio.
rem Uso:  generar "un faro al atardecer"          (imagen al Escritorio)
rem       generar "..." --fondo                  (además la pone de fondo)
rem       generar --estado                       (ver si está todo conectado)
setlocal
set PY=python
where python >nul 2>nul || set PY=py
"%PY%" "%~dp0generar.py" %*
