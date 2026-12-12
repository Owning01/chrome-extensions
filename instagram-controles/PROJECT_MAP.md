# Controles para Instagram, mapa

Extensión Chrome MV3 que agrega una barra de controles estilo YouTube a los
videos de instagram.com. Sin red, sin telemetría y sin permisos de más. Los
ajustes viven en `chrome.storage.local["controles-instagram:v1"]`.

## Archivos

| Archivo | Rol |
|---|---|
| `manifest.json` | MV3 0.1.0. Permiso `storage`. Content script en `document_idle` solo para `https://www.instagram.com/*` e `https://instagram.com/*`. Sin `host_permissions`. |
| `lib/format.js` | Puro: `formatTime`, `durationLabel` (EN VIVO), `seekFraction`, `seekTime`, `bufferedEnd`, `rateLabel`, `clamp`. UMD. |
| `lib/geometry.js` | Puro: `sameRect`, `rectContains`, `pickAt` (video más chico bajo el puntero) y `barBox` (apoyo inferior, bordes, ancho mínimo). |
| `lib/settings.js` | `KEY = "controles-instagram:v1"`, defaults, `normalize`, `payload`, `load/save/update` sobre un área de storage. UMD. |
| `content/bar.js` | Barra en Shadow DOM abierto: play/pausa, seek nativo con buffer, tiempos, mute + volumen, menú de velocidad, pantalla completa y teclado. Avisa con `onPin` cuándo el usuario la está usando. |
| `content/boot.js` | Overlay fijo sobre body, registro de `<video>`, escaneo por MutationObserver e intervalo, elección por geometría, auto-ocultado, modo siempre visible, persistencia y fullscreen. |
| `popup/` | Interruptor general, «Mostrar los controles siempre», referencia de teclas y estado. Carga `lib/settings.js`. |
| `icons/` | Generados por `scripts/make-icons.mjs`: degradado de Instagram, triángulo y barra. |
| `scripts/check.mjs` | Manifest, íconos, popup y archivos referenciados; rechaza permisos fuera de `storage` y matches fuera de Instagram. |
| `test/format.test.mjs` | 8 casos: tiempos, vivo, fracción, seek, buffer, velocidad y clamp. |
| `test/geometry.test.mjs` | 11 casos: rects, contención, elección del video y `barBox` en todos los bordes. |
| `test/settings.test.mjs` | 5 casos: defaults, valores raros, entradas basura, ida y vuelta de storage y errores. |
| `test/manifest.test.mjs` | 4 casos: permisos, orden de scripts, ausencia de clases de Instagram y Shadow DOM. |
| `README.md` | Funciones, instalación, teclas, arquitectura y límites. |

## Decisiones clave

- **La barra va en un overlay fijo sobre `document.body`, no dentro del
  reproductor.** En Instagram hay una capa transparente encima del video que
  recibe los clicks. Probado en vivo: una barra dentro del contenedor del video
  no recibe ni un click y el click deja de responder; la misma barra en el body
  recibe todo. El overlay usa `pointer-events: none` y solo la barra lo
  reactiva, así los clicks del video (pausa, doble click, me gusta) no cambian.
- **No se usan clases de Instagram.** Las clases son generadas
  (`x5yr21d`, `x1lliihq`, …) y cambian con cada deploy. Todo se decide con
  `getBoundingClientRect()`: el video bajo el puntero es el más chico que
  contiene el punto, y la barra se apoya en el borde inferior del video.
- **No se envuelve ni se mueve el video.** React lo mantiene como suyo. La
  barra vive en el overlay y se reposiciona con rAF mientras está visible.
- **El video tiene que mostrar su borde inferior.** Si el video sigue debajo
  del pliegue, no hay barra: una barra fija al borde de la ventana parecería
  pertenecer a otro contenido.
- **Se ignoran videos sin metadata u ocultos.** `videoWidth === 0`,
  `controls` propio o `checkVisibility()` falso no reciben controles. Esto
  cubre posters, precargas y slides de carrusel ocultos.
- **La barra se oculta a los 2,6 s mientras el video corre.** No se oculta
  pausada, con el menú abierto, arrastrando el seek o con foco de teclado. El
  foco de mouse no fija: un clic en play dejaría el botón enfocado para siempre
  y la barra nunca se ocultaría. Solo fija `:focus-visible`.
- **Shadow DOM abierto.** El sitio no puede pisar la barra y la barra no
  depende del sitio. Los eventos de la barra se cortan en el shadow root para
  no despertar handlers globales.
- **La velocidad 1× no se aplica al adjuntar.** Así no pelea con Video Speed
  Controller u otra extensión. Una velocidad distinta de 1 sí se aplica al
  video actual y a los siguientes, incluso después de `loadedmetadata`.
- **El volumen se aplica al desilenciar.** Instagram arranca muteado por
  autoplay. La barra nunca fuerza el audio; al tocar el altavoz usa el nivel
  guardado (0,6 por defecto).
- **En pantalla completa el overlay se muda al elemento `fullscreen`.** Solo
  los descendientes de ese elemento se dibujan. Al salir vuelve al body.
- **Solo `storage`.** No hay `tabs`, `scripting`, `activeTab` ni red.

## Trampas

- **La capa de clicks de Instagram.** Está por encima del video y es
  transparente. No alcanza con z-index alto dentro del contenedor: hay que
  salir del subárbol. Verificado con un prototipo en la página real.
- **`:focus-visible` vs foco de mouse.** Si se fija la barra con cualquier
  foco, un clic en play la deja visible para siempre. Solo el foco de teclado
  debe fijarla.
- **El borde inferior.** Un video de 585 px en una ventana de 600 puede mostrar
  su borde o no según el scroll. `barBox` devuelve `null` si no se ve; no hay
  que «arreglarlo» anclando al viewport.
- **Los videos se reemplazan.** Instagram monta y desmonta `<video>` en feed y
  carruseles. El registro se limpia con un barrido cada 5 s y con el
  MutationObserver; no alcanza con escanear una vez.
- **El popup y el content script comparten la clave.** Cualquier cambio de
  forma del payload se normaliza en `lib/settings.js` para los dos lados.

## Comandos

```bash
node scripts/check.mjs
node --test "test/*.test.mjs"
node scripts/make-icons.mjs
```