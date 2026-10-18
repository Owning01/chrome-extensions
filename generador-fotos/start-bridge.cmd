@echo off
rem Arranca Generador Fotos (puente + Chrome oculto). Lo usa el arranque automatico.
start "" "%~dp0GeneradorFotos\GeneradorFotos.exe" --data "%~dp0data" --profile "%~dp0chrome-profile" --downloads "%USERPROFILE%\Downloads"
