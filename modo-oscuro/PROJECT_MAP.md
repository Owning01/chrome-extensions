# Modo Oscuro, mapa

Extensión Chrome MV3 que oscurece páginas con tres motores, ajustes por sitio y
horario. Sin red. Los ajustes viven en `chrome.storage.local["modo-oscuro:v1"]`.

## Archivos

| Archivo | Rol |
|---|---|
| `manifest.json` | MV3 1.0.0. Permisos: `storage`, `contextMenus`. `host_permissions`: `http://*/*`, `https://*/*`. Content script en `document_start`, `all_frames: false`. |
| `background.js` | Service worker: escribe defaults al instalar, badge por pestaña, comandos de teclado, menú contextual. |
| `lib/settings.js` | Normalización, reglas por sitio, presets, horario (`horario`, `sistema`, `sol`), `sunTimes`, `nextFlip`, `resolve`. UMD. |
| `lib/engine-css.js` | CSS del motor: filtro, medios reinvertidos, exclusiones, nativo, capas de luz y atenuación. UMD. |
| `content/boot.js` | Aplica, detecta sitio oscuro, escucha storage, reinyecta si el sitio borra el `<style>`, programa el próximo cambio. |
| `popup/` | Regla del sitio activo: motor, sliders, OLED, pausa, reset. |
| `options/` | Global: motor, presets, horario, sitios con CSS y exclusiones, avanzado, import/export. |
| `icons/` | Generados por `scripts/make-icons.mjs`. Luna ámbar sobre grafito. |
| `test/settings.test.mjs` | 17 casos: rango, dominios, resolución, horario, sol, presets, JSON. |
| `test/engine-css.test.mjs` | 11 casos: filtro, medios, nativo, OLED, exclusiones, luminancia, impresión. |
| `test/background.test.mjs` | 12 casos con `node:vm` y un doble de `chrome`: instalación, atajos, menús, badge. |
| `scripts/check.mjs` | Manifest, íconos, páginas y archivos referenciados. |
| `README.md` | Funciones, instalación, límites y pruebas. |

## Decisiones clave

- **Un motor por defecto y reglas por sitio.** `resolve()` mezcla global y regla.
  La regla puede fijar `engine`, perillas, `invertMedia`, `oled`, `exclude` y
  `css`. El popup escribe la regla; la página de ajustes la lista.
- **`auto` se decide con la luminancia real.** El content script aplica el
  filtro al inicio y, en `DOMContentLoaded`, mide el fondo de `body` y `html`.
  Si la luminancia es menor a `0.18`, quita el estilo. El umbral es bajo a
  propósito: solo descarta sitios claramente oscuros.
- **El filtro se aplica a `html:root`.** Gana a casi todo y no necesita recorrer el
  DOM. Contrapartida: `filter` crea bloque contenedor y puede romper
  `position: fixed`. Está documentado y se corrige por sitio con CSS propio.
- **`color-scheme: light` en modo filtro.** Si el sistema está en oscuro y no se
  fija, los controles nativos se dibujan oscuros y la inversión los deja
  claros. Fijarlo en `light` los invierte al tono correcto.
- **`all_frames: false`.** Si el content script corriera dentro del iframe y el
  padre filtrara el iframe, la inversión se aplicaría dos veces. Se corre en el
  frame superior y `iframe` está en la lista de medios que se reinvierten.
- **Los medios se reinvierten con `invert(1) hue-rotate(180deg)`.** Las fotos,
  videos y canvas conservan su color. Se puede apagar con `invertMedia`.
- **Horario sin `alarms`.** `nextFlip()` devuelve el próximo amanecer,
  atardecer o cambio de hora; el content script arma un `setTimeout` acotado a
  6 horas. Se recalcula al volver a la pestaña y al cambiar
  `prefers-color-scheme`.
- **El sol se calcula en el equipo.** Fórmula NOAA simplificada con latitud,
  longitud y offset local. Sin `geolocation`, sin API externa, sin permiso
  extra. En latitudes polares devuelve `null` y cae al horario fijo.
- **El badge sale del content script.** Solo el content script sabe si `auto`
  descartó el sitio por oscuro. El service worker guarda el último estado por
  pestaña (`sender.frameId === 0`) y lo limpia al recargar.
- **La pausa es por pestaña.** Vive en memoria del content script: se va al
  recargar y no toca la regla del sitio.
- **Una sola clave de storage.** `modo-oscuro:v1`. Escrituras de popup, ajustes
  y service worker compiten poco porque el objeto es chico. `normalizeSettings`
  recorta tamaños y descarta claves desconocidas.
- **El popup y los ajustes funcionan sin `chrome`.** Si no hay APIs, muestran
  datos de ejemplo. Sirve para abrir los HTML en un navegador común, revisar el
  diseño y hacer capturas.
- **Pruebas del service worker con `node:vm`.** `test/background.test.mjs`
  evalúa `background.js` con un doble de `chrome` y verifica los listeners
  reales (instalación, atajos, menús, badge). No hay mocks de la lógica.


