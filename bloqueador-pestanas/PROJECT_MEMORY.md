# Bitácora — Bloqueador de Pestañas

## 2026-10-19 — Permitir la pestaña que abre la persona

- Qué cambió: se agregó `test/background.test.mjs` (4 casos) y una sección "Qué NO se bloquea"
  en `README.md`.
- Por qué: la pregunta era si la pestaña abierta a mano (botón "+" / `Ctrl+T`) debe cerrarse.
  Decisión: **se permite**. Es una acción deliberada y el bloqueo existe para que el sitio no
  saque a la persona de la página.
- Evidencia: el bloqueo en `background.js` decide por `openerTabId`; las pestañas creadas desde
  la interfaz del navegador no tienen opener (`background.js:46`). La documentación de Chrome
  define `openerTabId` como "the tab that opened this tab, if any", presente solo si el opener
  sigue existiendo.
- Trampa: `onCreated` no distingue quién pidió la pestaña. Un `Ctrl+click` sobre un link normal
  dentro de un sitio bloqueado **sí** tiene opener, así que hoy esa pestaña se cierra.
- Pendiente: decidir si se abre esa pestaña desde el content script para marcarla como permitida,
  y agregar `event.isTrusted` en `content.js` para distinguir el clic real del sintético.

## 2026-10-19 — Versión 2.0.0: las 13 mejoras implementadas

- Qué cambió: versión 2.0.0 completa. `background.js` reescrito, `content.js` con `isTrusted`,
  popup y página de opciones nuevas, `lib/common.js`, íconos, DNR, pausa, historial,
  registro dinámico del content script, atajo de teclado y 4 scripts de verificación.
- Por qué: el pedido fue implementar y documentar todas las sugerencias de la revisión.
- Evidencia: `node --test` → 26 casos en verde. `node scripts/smoke.mjs` levanta un Chrome 155
  real y comprueba que la pestaña que abre un sitio bloqueado se cierra y se cuenta, que la
  pestaña de la persona queda abierta y que popup/options renderizan sin errores.
  `node scripts/smoke-content.mjs` comprueba en Chrome real que el click sintético del sitio se
  corta y que el `Ctrl+click` de la persona abre la pestaña sin opener (o sea, no se cierra).
- Trampa 1: **Chrome no siempre trae `openerTabId` en `onCreated`**. Lo trae cuando la pestaña
  la abrió una página, pero no cuando la creó una extensión. El código original se apoyaba solo
  en el evento, así que podía perder el origen. Ahora consulta `chrome.tabs.get(newTab.id)`.
- Trampa 2: **un content script registrado sin permiso de host no se inyecta**, aunque
  `registerContentScripts` acepte el registro sin error. Con permiso sí se inyecta (medido en
  Chrome 155). Por eso el manifest trae `host_permissions` para el sitio por defecto y el resto
  se concede con un clic ("Activar") en el popup.
- Trampa 3: desde Chrome 137 el flag `--load-extension` ya no existe en las versiones oficiales.
  Para las pruebas se usa `Extensions.loadUnpacked` por `--remote-debugging-pipe` +
  `--enable-unsafe-extension-debugging`.
- Trampa 4: `chrome.tabs.create({openerTabId})` desde el service worker deja la pestaña con
  opener visible en `tabs.get`, pero sin opener en el evento `onCreated`.
- Pendiente: la publicación en la Chrome Web Store pide descripción y capturas de pantalla; los
  íconos ya están.

## 2026-10-19 — v2.0.1: la protección preventiva nunca se activaba

- Qué pasó: el usuario probó la v2.0.0 y dijo "sigue igual". El motivo real: la capa
  preventiva (la que distingue "lo pidió el sitio" de "lo pidió la persona") nunca corría en
  sus sitios, así que el `Ctrl+click` seguía cerrándose.
- Causa 1: el registro del content script se filtraba comparando el patrón exacto del
  sitio (`origins.includes("*://sitio/*")`). Con "acceso a todos los sitios" concedido
  (`*://*/*`) el filtro no coincidía y el sitio quedaba sin content script.
- Causa 2: el registro se disparaba solo al cambiar la lista de sitios. Dar permiso no cambia
  la lista, así que el content script no se registraba nunca aunque el permiso existiera.
- Qué se cambió: `patternsForDomain` (cobertura de permisos: `*://*/*`, `http://*/*`,
  `*.dominio/*`, `<all_urls>`), mensaje `BP_RESYNC` que la UI manda tras dar permiso, y
  re-registro automático en cada arranque del service worker con firma en `storage.session`.
- Evidencia: `scripts/smoke-permission.mjs` en Chrome real: sin permiso no hay content script
  registrado; con permiso amplio y el aviso desde el popup, se registra `*://127.0.0.1/*` y se
  inyecta en la página. 29 tests unitarios en verde.
- Trampa: `chrome.runtime.sendMessage` no puede enviarse desde el service worker a sí mismo:
  el aviso de "cambió el permiso" tiene que salir de una página de la extensión.
- Trampa: `Extensions.loadUnpacked` por CDP no contesta si el manifiesto pide `*://*/*`
  (Chrome queda esperando el diálogo de permisos). Para las pruebas se usa una copia con el
  host de prueba y se simula el permiso amplio desde el worker.
- Pendiente: el usuario tiene que recargar la extensión una vez en `chrome://extensions`;
  después el re-registro automático se encarga.

## 2026-10-20 — v2.0.2: la pestaña del botón "+" se cerraba

- Qué pasó: el usuario volvió a reportar que seguía mal. El historial de la extensión en su
  Chrome lo ordenó todo: la mayoría de las entradas eran `{"kind":"tab","site":"unificadoc.web.app","url":"chrome://newtab/"}`.
- Causa: **la pestaña del botón "+" de Chrome sí lleva origen** (la pestaña que estaba activa).
  Mi hipótesis anterior ("no tiene opener") era falsa, y el fallback a `chrome.tabs.get` la
  empeoró: la extensión cerraba la pestaña nueva del usuario.
- Qué se cambió: lista `NEW_TAB_PAGES` (chrome://newtab, about:newtab y familia) que nunca se
  cierran; una pestaña sin URL tampoco se toca (espera corta y se vuelve a mirar); inyección
  del content script en las pestañas ya abiertas; marcas de idempotencia en los scripts.
- Evidencia: `node --test` → 32 casos. `node scripts/smoke.mjs` en Chrome real: la pestaña con
  `chrome://newtab` y origen en un sitio bloqueado queda abierta, y el popup con URL real se
  sigue cerrando y contando.
- Trampa: el historial de la extensión (`storage.local.history`) fue la prueba decisiva; los
  contadores solos no decían nada.
- Trampa: registrar un content script no lo inyecta en las pestañas ya abiertas: hay que
  hacerlo con `chrome.scripting.executeScript` (y con marca, o se instala dos veces).
- Pendiente: el usuario tiene que recargar la extensión en `chrome://extensions` para que
  corra la v2.0.2.

## 2026-10-20 — v2.0.2: cuatro arreglos (la pestaña "+", doble inyección, worker trabado)

- Qué pasó: el usuario volvió a reportar que seguía mal. Esta vez la prueba decisiva fue el
  historial de la extensión en su Chrome: la mayoría de las entradas eran
  `{"kind":"tab","site":"unificadoc.web.app","url":"chrome://newtab/"}`.
- Causa 1 (la importante): **la pestaña del botón "+" de Chrome sí lleva origen** (la pestaña
  que estaba activa). Mi hipótesis de que no lo llevaba era falsa, y el fallback a
  `chrome.tabs.get` la empeoraba: la extensión cerraba la pestaña nueva del usuario.
  Arreglo: lista `NEW_TAB_PAGES` (chrome://newtab y familia) que nunca se cierran.
- Causa 2: al registrar el content script no se inyecta en las pestañas ya abiertas, así que
  el clic de la persona seguía sin respetarse en las pestañas abiertas. Arreglo:
  `injectIntoOpenTabs` con `chrome.scripting.executeScript` + marca en el DOM
  (`data-bp-installs`) para no instalarse dos veces.
- Causa 3: dos sincronizaciones simultáneas competían por el registro y dejaban trabado el
  service worker. Arreglo: `scheduleSync` serializa todo.
- Trampa (mía): la primera versión del arreglo de la URL vacía dejaba pasar los popups de un
  click (la pestaña se crea con la URL vacía). Ahora: si la URL está vacía se espera 150 ms y
  se vuelve a mirar; si es una página de nueva pestaña no se cierra, si no, se cierra.
- Trampa (mía, del harness): el lector del pipe de DevTools reiniciaba el buffer en cada
  chunk, así que las respuestas partidas se perdían y los smoke tests fallaban al azar. Ahora
  el buffer vive fuera y se decodifica con `StringDecoder` (los caracteres UTF-8 partidos
  también lo rompían).
- Evidencia: `node --test` → 32 casos. Los tres smoke en Chrome real pasan (3/3 seguidos):
  el popup del sitio se cierra y se cuenta, la pestaña de la persona queda abierta y la del
  botón "+" también.
- Pendiente: el usuario tiene que recargar la extensión en `chrome://extensions` para que
  corra la v2.0.2.

## 2026-10-20 — v2.1.0: el bloqueo preventivo nunca funcionó (era el bug de fondo)

- Qué pasó: el usuario reportó que "el bloqueador dejó de bloquear, se abren las pestañas y
  se cierran muy lento". El historial de la extensión mostraba los popups cerrándose (con sus
  URLs reales), o sea que el cierre sí ocurría, pero tarde y después de que la pestaña se
  viera.
- Causa de fondo: **los content scripts corren en un mundo aislado**. El
  `Object.defineProperty(window, "open", ...)` del content script tapaba el `window.open` del
  mundo aislado, no el de la página. El sitio seguía abriendo sus popups y el service worker
  los cerraba después (de ahí la lentitud). El bloqueo preventivo **nunca funcionó**, ni
  siquiera en la v1.0.0.
- Arreglo: `page-guard.js`, un script registrado con `world: "MAIN"` (mundo principal) que
  sí tapa el `window.open` de la página, con `configurable: false` para que el sitio no lo
  pueda redefinir. Ahora la pestaña del popup ni se crea.
- Además: la lista de sitios se cachea en memoria (el cierre no depende de `storage.sync`), el
  popup se cierra antes de devolver el foco, y el content script avisa que está activo
  (`BP_ACTIVE`) para que el popup muestre "activo" o "recargá la pestaña".
- Evidencia: `node --test` → 35 casos. `node scripts/smoke-content.mjs` en Chrome real:
  `window.open` devuelve null en la página y no se crea ninguna pestaña.
- Trampa: registrar un script con `world: "MAIN"` funciona, pero el archivo tiene que estar
  en la extensión (en las pruebas, en la copia: si falta, el registro falla entero y no queda
  ningún content script).
- Trampa: `configurable: false` en `window.open` impide que el sitio lo redefina, pero
  también impide que la extensión lo vuelva a tocar si se inyecta dos veces (el error se
  ignora con try/catch).
- Pendiente: el usuario tiene que recargar la extensión en `chrome://extensions` y recargar
  las pestañas abiertas de los sitios bloqueados.

