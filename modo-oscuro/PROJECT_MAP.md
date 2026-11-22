# Modo Oscuro, mapa

Extensión Chrome MV3 que oscurece páginas con tres motores, ajustes por sitio,
horario y bloqueo de redes. No toca los sitios que ya son oscuros. Sin red. Los
ajustes viven en `chrome.storage.local["modo-oscuro:v1"]` y la memoria de sitios
oscuros en `chrome.storage.local["modo-oscuro:dark"]`.

## Archivos

| Archivo | Rol |
|---|---|
| `manifest.json` | MV3 1.1.0. Permisos: `storage`, `contextMenus`. `host_permissions`: `http://*/*`, `https://*/*`. Content script en `document_start`, `all_frames: false`. |
| `background.js` | Service worker: defaults al instalar, badge por pestaña, comandos, menú contextual y los mensajes `mo:allow-host`, `mo:block-host`, `mo:blocker-on/off` y `mo:open-options`. |
| `lib/settings.js` | Normalización, reglas por sitio, presets, horario (`horario`, `sistema`, `sol`), `sunTimes`, `nextFlip`, `resolve`, lista de bloqueo (`hostMatches`, `blockerState`) y caché oscura. UMD. |
| `lib/engine-css.js` | CSS del motor: filtro, medios reinvertidos, exclusiones, nativo, capas de luz y atenuación. UMD. |
| `content/boot.js` | Primero bloquea, después decide si el sitio es oscuro, y si no, aplica el CSS. Mantiene el estilo, reacciona al storage y programa el próximo cambio. |
| `popup/` | Regla del sitio activo, sliders, OLED, pausa, interruptor de bloqueo, permiso del sitio y acceso a la lista. |
| `options/` | Global: motor, presets, horario, sitios, bloqueo editable, avanzado, import/export y olvido de la caché oscura. |
| `icons/` | Generados por `scripts/make-icons.mjs`. Luna ámbar sobre grafito. |
| `test/settings.test.mjs` | 21 casos: rango, dominios, resolución, horario, sol, presets, JSON, listas y `blockerState`. |
| `test/engine-css.test.mjs` | 11 casos: filtro, medios, nativo, OLED, exclusiones, luminancia, impresión. |
| `test/background.test.mjs` | 17 casos con `node:vm` y un doble de `chrome`: instalación, atajos, menús, badge y permisos de bloqueo. |
| `scripts/check.mjs` | Manifest, íconos, páginas y archivos referenciados. |
| `scripts/smoke.mjs` | Punta a punta en un Chrome real con perfil temporal. |
| `README.md` | Funciones, instalación, límites y pruebas. |

## Decisiones clave

- **Un motor por defecto y reglas por sitio.** `resolve()` mezcla global y regla.
  La regla puede fijar `engine`, perillas, `invertMedia`, `oled`, `exclude` y
  `css`. El popup escribe la regla; la página de ajustes la lista.
- **Los sitios oscuros se respetan por defecto.** Con `skipDark` activo, el
  content script no inyecta nada si detecta un tema oscuro. La única excepción
  es una regla manual del sitio con `engine: "filtro"` o `"nativo"`:
  `explicitEngine()` la reconoce y gana sobre la detección y sobre la caché.
- **La detección mide el fondo que se ve.** Usa `elementsFromPoint` en siete
  puntos, el fondo de `body` y `html`, `color-scheme`, `meta theme-color` y el
  color del texto. Antes de medir desconecta su propio `<style>` en la misma
  tarea: si no, el blanco que fuerza el motor de filtro tapa el color real del
  sitio. No hay pintado entre desconectar y reconectar.
- **La detección se recuerda.** `sessionStorage["modo-oscuro:dark"]` evita el
  parpadeo al recargar la misma pestaña; `chrome.storage.local["modo-oscuro:dark"]`
  guarda `{ dominio: fecha }` por 30 días para las próximas visitas. La caché se
  poda y se limita a 800 dominios. `mo:reprobe` y «Olvidar sitios detectados» la
  borran.
- **El bloqueo corre antes que todo.** En `document_start`, después de leer
  storage, `blockerState()` decide. Si el dominio está listado, no está
  exceptuado, la extensión y el bloqueo están encendidos, y no hay permiso
  temporal, se llama `window.stop()`, se borra el contenido ya parseado y se
  muestra una pantalla en shadow DOM.
- **El bloqueo no usa `declarativeNetRequest`.** Con DNR el navegador mostraría
  su página de error y se perdería el host original y la posibilidad de ofrecer
  permisos. El costo es que es un bloqueo de página, no de red: una conexión ya
  iniciada puede seguir. Está documentado en el README.
- **La pantalla de bloqueo es shadow DOM.** El sitio no puede pisar sus estilos.
  Se monta en `documentElement`, no en `body`, y el contenido restante se borra.
  Ofrece volver, permitir 5 minutos (`sessionStorage`), permitir siempre
  (excepción), editar la lista y apagar el bloqueo.
- **Permiso temporal con re-bloqueo.** Al vencer los 5 minutos, un `setTimeout`
  vuelve a mostrar la pantalla sin recargar. El permiso permanente se guarda en
  `blocker.exceptions` y se deshace desde el popup; quitar una excepción padre
  (`facebook.com`) también desbloquea a sus subdominios.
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
  descartó el sitio por oscuro o si la página está bloqueada. El service worker
  guarda el último estado por pestaña (`sender.frameId === 0`) y lo limpia al
  recargar.
- **La pausa es por pestaña.** Vive en memoria del content script: se va al
  recargar y no toca la regla del sitio.
- **Dos claves de storage.** `modo-oscuro:v1` para ajustes y
  `modo-oscuro:dark` para la caché. `normalizeSettings` recorta tamaños, normaliza
  los dominios y descarta claves desconocidas. Las listas se limitan a 300
  dominios bloqueados.
- **El popup y los ajustes funcionan sin `chrome`.** Si no hay APIs, muestran
  datos de ejemplo. Sirve para abrir los HTML en un navegador común, revisar el
  diseño y hacer capturas.
- **Pruebas del service worker con `node:vm`.** `test/background.test.mjs`
  evalúa `background.js` con un doble de `chrome` y verifica los listeners
  reales (instalación, atajos, menús, badge, permisos). No hay mocks de la lógica.
- **Prueba de humo con Chrome real.** `scripts/smoke.mjs` carga la extensión con
  `Extensions.loadUnpacked` sobre `--remote-debugging-pipe` en un perfil
  temporal. Comprueba detección oscura, caché, sitio claro, regla manual,
  bloqueo, permisos, opciones y popup sin tocar el navegador de la persona.
