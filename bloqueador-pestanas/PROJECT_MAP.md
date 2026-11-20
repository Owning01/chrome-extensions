# Bloqueador de Pestañas — mapa

Extensión Chrome MV3 que cierra las pestañas que abren los sitios bloqueados, deja pasar
las que abre la persona y pasa sola de capítulo al terminar el video.

## Archivos

| Archivo | Rol |
|---|---|
| `manifest.json` | MV3, versión 2.0.0. Permisos: `tabs`, `storage`, `scripting`, `declarativeNetRequest`. `host_permissions`: `*://pelispedia.mov/*`. `optional_host_permissions`: `*://*/*`. Íconos, `options_ui` y el atajo `Alt+Shift+B`. |
| `background.js` | Service worker. Cierra las pestañas con origen bloqueado, cuenta, guarda el historial, registra el content script, crea las reglas de red y atiende los mensajes del content script. |
| `content.js` | Solo en los sitios bloqueados con permiso. Corta los clicks sintéticos (`isTrusted === false`) y deja pasar los de la persona. Muestra el aviso en la página y avisa que está activo. |
| `page-guard.js` | Corre en el **mundo principal** (`world: "MAIN"`): es el único que puede tapar el `window.open` de la página. El content script normal está en un mundo aislado y no lo ve. |
| `autonext.js` | Auto-avance de capítulo (7 casos de test). Respeta la pausa. |
| `popup.js` / `popup.html` / `popup.css` | Lista de sitios, contadores, pausa, auto-avance y últimos bloqueos. |
| `options.js` / `options.html` / `options.css` | Página completa: sitios, pausas, historial, auto-avance. |
| `lib/common.js` | Utilidades compartidas por el popup y las opciones (objeto global `BP`). |
| `icons/` | `icon16/32/48/128.png`, generados por `scripts/make-icons.py`. |
| `scripts/check.mjs` | Revisa el manifest y los archivos que referencia. |
| `scripts/smoke.mjs` | Chrome real: carga la extensión y prueba el cierre de pestañas. |
| `scripts/smoke-content.mjs` | Chrome real: prueba el click del sitio (se corta) y el de la persona (se permite). |
| `scripts/smoke-permission.mjs` | Chrome real: prueba que un permiso amplio registre el content script y lo inyecte. |
| `test/` | `background.test.mjs` (12), `content.test.mjs` (7), `autonext.test.mjs` (7). |

## Decisiones clave

- El bloqueo se decide por **el origen de la pestaña nueva**: si tiene opener y ese opener es
  un sitio bloqueado, se cierra. Sin opener la abrió la persona (botón "+", `Ctrl+T`).
- **La pestaña del botón "+" (`chrome://newtab`) sí lleva origen**: Chrome le pone como origen la
  pestaña que estaba activa. Por eso hay una lista de páginas de nueva pestaña
  (`NEW_TAB_PAGES` en `background.js`) que nunca se cierran. Si la URL de la pestaña nueva
  llega vacía (un click sobre un link la crea así), se espera 150 ms y se vuelve a mirar: si
  no es una página de nueva pestaña, se cierra como popup.
- **Chrome no siempre trae `openerTabId` en `onCreated`**: sí cuando la pestaña la abrió una
  página, no cuando la creó una extensión. Por eso el handler consulta la pestaña con
  `chrome.tabs.get` y usa su opener como alternativa.
- Lo que la persona pide (`Ctrl+click`, click medio, click sobre `target=_blank`) se abre
  desde el service worker **sin opener**, así que el bloqueo lo deja pasar.
- Lo que dispara el sitio se distingue con `event.isTrusted`: la página no puede fingir que
  el click es real.
- El content script se registra **por dominio y solo si hay permiso de host**. Sin permiso
  Chrome lo registra sin error pero **no lo inyecta** (comprobado en Chrome real).
- El permiso se evalúa por **cobertura**, no por patrón exacto: "acceso a todos los sitios"
  (`*://*/*`) alcanza para cualquier sitio de la lista. La función `patternsForDomain`
  (en `background.js`) traduce los orígenes concedidos a los patrones de registro.
- El registro depende de los permisos, que pueden cambiar **sin** que cambie la lista: por eso
  la UI avisa con `BP_RESYNC` y el service worker re-registra. Además, cada arranque del
  service worker compara la firma de lo registrado (`storage.session`) y se re-registra solo
  si hace falta.
- La lista de sitios se **cachea en memoria**: si cada pestaña nueva leyera `storage.sync`, un
  servicio de sincronización lento haría que los popups tardaran mucho en cerrarse.
- El popup se cierra **antes** de devolver el foco al opener: al revés, el popup queda a la
  vista un momento más.
- El content script avisa que está activo (`BP_ACTIVE`): el popup muestra "activo" o
  "recargá la pestaña" según el estado real de cada sitio.
- Registrar el content script no alcanza para las pestañas que **ya estaban abiertas**:
  después de registrar se inyectan con `chrome.scripting.executeScript`. Los scripts tienen
  una marca en el DOM (`data-bp-installs` / `data-bp-autonext-installs`) para no instalarse
  dos veces.
- Las sincronizaciones van en fila (`scheduleSync`): dos registros simultáneos dejaban
  trabado el service worker.
- Las reglas de red (`declarativeNetRequest`) frenan publicidad y rastreadores **en la misma
  pestaña**, con `initiatorDomains` = los sitios bloqueados.
- La pausa (5 min) corta el cierre de pestañas y el auto-avance.

## Estado (storage)

| Área | Claves |
|---|---|
| `storage.sync` | `blocked[]`, `autoNext`, `autoNextSelector`, `autoNextDelayMs` |
| `storage.local` | `count` (pestañas cerradas), `blockedClicks` (clicks cortados), `autonextCount` (capítulos), `history[]` (30 últimos), `pauses{}`, `activeSites{}` (última activación del content script por sitio) |

## Comandos

- Tests: `node --test` (26 casos).
- Manifest: `node scripts/check.mjs`.
- Chrome real: `node scripts/smoke.mjs` y `node scripts/smoke-content.mjs`.
- Íconos: `python scripts/make-icons.py`.

## Pendientes conocidos

- El aviso en la página tapa un poco la esquina inferior derecha: no hay forma de moverlo.
- El historial es de 30 entradas y no tiene filtro por sitio.
- `autoNextDelayMs` no tiene unidad visible en el popup (se muestra en ms).
