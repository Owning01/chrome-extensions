# PageFix — memoria

## 2026-11-05 — v1 completa

- Se construyó la extensión completa (CSS + DOM + JS), el panel lateral, el
  puente `postMessage`, la papelera y el export/import. Sin red ni servidor.
- El smoke contra Chrome real ahora enciende **Permitir scripts de usuario** con
  `chrome.developerPrivate.updateExtensionConfiguration({userScriptsAccess:true})`
  desde `chrome://extensions`. Antes saltaba JS porque el perfil nuevo trae el
  toggle apagado.
- Bug encontrado por el smoke: `jsMatches` agregaba `*://www.127.0.0.1/*`, que
  Chrome rechaza con "Invalid host". Ahora `www.` se omite en IPv4 e IPv6.
- Evidencia: 24 tests pasan, `check.mjs` pasa, smoke completo pasa (CSS, DOM,
  JS, recarga, apagado, puente y panel).
- Queda pendiente la prueba manual en el perfil real de Chrome del usuario:
  cargar descomprimida y activar el toggle de scripts de usuario.
