' Arranca el agente local de OpenHer sin ventana.
'
'     wscript.exe agent\start-hidden.vbs
'
' Para que arranque solo al iniciar sesion, instalar con:
'     powershell -ExecutionPolicy Bypass -File agent\instalar-agente.ps1
' (ese genera un launcher propio con rutas absolutas, que es lo que se usa en el
' Inicio de Windows. Este archivo es para correrlo a mano.)
'
' Sin acentos ni caracteres raros a proposito: wscript.exe lee el archivo como
' ANSI, no como UTF-8, y un byte suelto rompe el script sin aviso.
'
' Por que VBScript y no un .cmd: una tarea de inicio que abre una consola negra
' en cada arranque es ruido, y esa consola al cerrarse se lleva el proceso.
' `Run ..., 0` oculta la ventana y deja el agente vivo.
'
' No hace falta comprobar si ya hay otra instancia: server.mjs detecta el puerto
' tomado, escribe una linea en el log y sale.

Option Explicit

Dim shell, fso, agentDir, repoDir
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

' GetParentFolderName del .vbs da el directorio del AGENTE; el repo es un nivel
' mas arriba. Con el nivel equivocado, `agent\server.mjs` se buscaba dentro de
' agent\ y no existia: el script no fallaba, no arrancaba nada.
agentDir = fso.GetParentFolderName(WScript.ScriptFullName)
repoDir = fso.GetParentFolderName(agentDir)

shell.CurrentDirectory = repoDir
shell.Run "node agent\server.mjs", 0, False