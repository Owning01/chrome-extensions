# Click Extract

## Qué es

Extensión Manifest V3 para Chrome que permite inspeccionar y extraer elementos DOM con un clic:
hover muestra el elemento, click abre un panel con texto, HTML, selector, medidas y estilos
calculados, y se puede copiar, capturar como PNG u ocultar.

**El bloqueo de anuncios no está acá.** Vive en la extensión hermana
[`adblock/`](./adblock) (Adblock Extract), que no comparte código con ésta.

## Carpeta

```
click-extractor/
├── manifest.json              # permisos: activeTab, scripting, clipboardWrite, storage
├── background.js              # atajo Alt+Shift+E, modo selección, captura de pestaña
├── content.js                 # inspector, panel, PNG, portapapeles, ocultar/deshacer
├── popup.html / .css / .js    # las tres acciones + preferencias
├── options.html / .css / .js  # preferencias (lado del panel + memoria de ocultaciones)
├── assets/                    # logo
├── scripts/check-extension.mjs
├── anti-slop/
├── DESIGN.md
├── PROJECT_MAP.md
└── PROJECT_MEMORY.md
```

`test/` ya no está en la raíz: los tests eran del bloqueador y se movieron a `adblock/test/`.
Click Extract se verifica hoy con el checker estático; su cobertura de navegador está pendiente.

## Cargar en Chrome

`chrome://extensions` → "Modo de desarrollador" → "Cargar descomprimida" → esta carpeta.

## Verificación

- `node scripts/check-extension.mjs` → 14 archivos y 4 scripts validados
- **Pendiente:** E2E del inspector (no existía uno propio: el de la raíz probaba la página de
  opciones del bloqueador).

## Permisos y por qué están

- `activeTab` + `scripting`: capturar y activar el modo selección en la pestaña activa, sin
  pedir acceso a todas las páginas.
- `clipboardWrite`: copiar el HTML/texto del elemento.
- `storage`: dos claves y nada más. `clickExtractorPrefs` (lado del panel + interruptor de
  memoria) y `clickExtractorHidden` (mapa hostname → selectores ocultados). Sin la primera,
  la página de preferencias no cambiaría nada y sería una pantalla falsa.

No está `declarativeNetRequest` (es del bloqueador), ni `alarms` (las actualizaciones eran del
bloqueador), ni `host_permissions` de listas.

## La preferencia del panel

`content.js` lee `storage.local` → `clickExtractorPrefs.panelSide` (`'left' | 'right'`), lo aplica
al dibujar el panel y escucha `chrome.storage.onChanged` para moverlo sin recargar. `options.js`
lo escribe. El checker exige que las tres puntas existan: una página de preferencias que no
cambia nada es peor que no tenerla.

## La memoria de ocultaciones (opt-in, apagada por defecto)

`options.js` escribe `clickExtractorPrefs.rememberHidden`. En true, `content.js` guarda el
`uniqueSelector` de cada elemento ocultado en `clickExtractorHidden[hostname]` y lo reaplica
al cargar la página; deshacer quita el selector de la lista. Topes: 200 selectores por sitio,
50 sitios, y no se recuerda ni reaplica un selector que matchee más de 3 nodos (sería un
selector ancho tipo `div` y en la próxima visita ocultaría media página). Apagada no se
guarda ni se aplica nada, y lo ya guardado queda quieto hasta reactivarla.

## Trampas conocidas

- `web_accessible_resources` expone **un solo archivo**, `assets/click-extract-logo-32.png`, con
  `use_dynamic_url: true`. La ruta estática no responde, así que una página no puede usarla para
  detectar la extensión. El checker lo exige así: sin comodines, declarado = usado, usado =
  declarado.
- El content script solo puede inyectarse como `["content.js"]`. `filters.js` era del bloqueador.
- `content.js` no debe leer `storage.local` completo: le volcaría allowlist y fuentes al mundo de
  la página. Solo pide `clickExtractorPrefs`.
- Los handlers `onClick`, `onMouseMove`, `onMouseDown` y `onKeyDown` tienen que descartar eventos
  sintéticos (`event.isTrusted`): sin eso, una página puede elegir las coordenadas y manejar el
  mouse. `onClick` lo combine en un solo `return` con otras condiciones, así que el checker mira
  el cuerpo completo y no una regex cerrada.
- El overlay debe ser `pointer-events:none`: si roba clics, una página hostil gana un clic gratis.
- `test/` vacío: quedó después del movimiento. Se puede borrar.
- ESC suelta la selección además de cerrar el panel: sin el `state.selected = null`, Supr
  seguía ocultando después de ESC. Salir del modo ocultar con ESC avisa con toast, si no el
  usuario sigue clickeando sin efecto.
