# Generador Fotos — mapa del proyecto

Genera imágenes con **la cuenta real del usuario** en Google Flow (Nano Banana) desde
una extensión de Chrome, sin API key. Puente local en Python + extensión MV3.

## Piezas

| Archivo | Qué es |
|---|---|
| `bridge.py` | Puente: WebSocket (8787) para la extensión + API HTTP (8788) para el CLI. Límites de ritmo, pendientes con vencimiento, token de control |
| `generar.py` | CLI. Habla con `http://127.0.0.1:8788` |
| `extension/background.js` | Service worker: WebSocket con el puente, sesión CDP (teclado y clic reales), ciclo de la tarea, ajustes |
| `extension/flow.js` | Content script de `flow.google.com`: lee la página, escribe, ajusta, captura imágenes |
| `extension/content.js` | Content script de `gemini.google.com` (chat, no imágenes) |
| `extension/manifest.json` | MV3. Permisos: tabs, scripting, storage, downloads, clipboardWrite, **debugger**, alarms, tabGroups |
| `docs/arquitectura.html` | Documento explicativo con diagrama, decisiones, medición y trampas |
| `data/images/` | Imágenes generadas (`foto_<fecha>_<hash>.webp`) |
| `data/token.txt` | Token de control (para `/extension/restart` y para `EVAL`) |

## Comandos

```powershell
python bridge.py --data <carpeta>          # el puente (dejarlo corriendo)
python generar.py "un faro" --aspecto 16:9  # generar (un pedido a la vez)
python generar.py "un faro" --fondo          # además la pone de fondo de pantalla
python generar.py --estado                   # si el puente y la extensión están conectados
```

Opciones de `generar.py`: `--modelo`, `--aspecto`, `--calidad` (1k/2k), `--espera` (1200 s),
`--fondo`, `--sin-escritorio`, `--estado`.

## Rutas del puente

`GET /health` · `GET /doctor` · `GET /log?n=60` · `GET /tasks` · `GET /images` · `GET /image?id=Y`
· `GET /result?id=X` · `POST /generate` (Gemini) · `POST /flow/generate` (Flow) · `POST /flow/state`
· `POST /flow/inspect` · `POST /flow/probe` · `POST /flow/dump` · `POST /flow/menu` · `POST /flow/cmd`
· `POST /flow/abrir` · `POST /capture` · `POST /extension/restart` (pide token)

`POST /flow/cmd` acepta `{"kind":"..."}` y lo pasa al script de Flow. Casos: `AJUSTES`
(modelo + proporción), `SET_ASPECT`, `SET_MODEL`, `ESCRIBIR`, `DUMP`, `MENU_PARAMS`.
Además `{"kind":"CLICK","x":..,"y":..}` (clic real por CDP) y `{"kind":"EVAL","codigo":".."}`
(JS en la página, **pide token**).

## UI de agente y cuenta Pro (2026-12-08)

Flow migró a **modo agente**: no existe el panel clásico (`Activador de ajustes`) ni el chip de
modelo del composer. El modelo y la proporción viven en **Configuración del agente** (panel
derecho → botón `settings_2`, `aria-label="Configuración del agente"`):

- *Valores predeterminados de imagen*: modelos `Nano Banana 2 Lite`, `2.1` y **`Nano Banana 3`**
  (3 seleccionado), proporción, resultados (1-4), resolución **1K/4K** y **nivel de razonamiento**
  (Bajo/Medio/Alto). Hoy el default de la cuenta Pro es `Nano Banana 3, 16:9, 2 resultados, 4K, Medio`.
- El agente **lo dice en el chat**: “el modelo predeterminado es Nano Banana 3, voy a generar 2
  imágenes…”. Esa frase, y el metadato `flow-batch-info` cuando existe, son la verdad; el panel
  clásico ya no opina.
- **La cuenta va por email**: la Pro es `gohcreppyss@gmail.com`. El índice `/u/N` no es estable
  (hoy es `/u/0`, antes `/u/3`); con otra cuenta Flow genera con **2.1**. `asegurarCuenta()` lee el
  email del avatar y recorre `/u/0..5` hasta encontrar la Pro.
- Si no hay panel clásico visible, `aplicarAjustesEnPagina` devuelve `{salteado: true}` y **no**
  avisa “el panel de ajustes no abrió” (era un falso positivo en cada generación).

## Los parámetros de Flow (lo que hay que saber)

El panel de ajustes es `<flow-prompt-box-settings class="settings-content-overlay">`:

- **Proporción**: botones `[role=radio]` con `<mat-icon>crop_16_9</mat-icon>` y
  `<span class="toggle-text">16:9</span>`. Hay cinco: `16:9`, `4:3`, `1:1`, `3:4`, `9:16`.
  El activo lleva `aria-checked="true"`.
- **Modelo**: el desplegable `.model-select-trigger-content` (🍌 Nano Banana Pro), que
  abre un menú de `menuitem` (Pro, 2 Lite, 2.1). El botón que lo dispara tiene
  `aria-label="Seleccionar familia de modelos"`.
- El panel lo abre el botón `aria-label="Activador de ajustes"`. Con la caja vacía está
  `hidden`, pero un `.click()` de código lo abre igual. Tarda **más de 800 ms**.
- Cerrarlo: `Escape` + clic. Si queda abierto **tapa el botón de enviar**.
- La resolución (1k/2k) no es un parámetro de Flow: es el tamaño de **descarga**
  (`=s2048-rw` / `=s1024-rw`).
- Lo que se usó de verdad se lee en `flow-batch-info .metadata-row` (modelo + proporción).
  **El radio del panel y la etiqueta del modelo mienten**: el radio queda marcado
  aunque la app genere con otra proporción, y el modelo nunca cambia (la app usa
  Nano Banana 2.1). La única verdad es el metadato.
- La proporción **también va en el prompt** (el agente lo lee): el puente la
  compone como palabra (`vertical` / `horizontal` / `cuadrado`), sin el número. Se
  apaga con `--sin-aspecto-en-prompt`.
- El resultado trae `usado: {modelo, aspecto}` y avisa cuando no coincide con lo pedido.

## Trampas (las que están escritas en el código)

- La versión del script de Flow se declara en **dos** archivos (`background.js` y `flow.js`):
  si quedan distintas, la pestaña se recarga en bucle. Hoy: `FLOW_SCRIPT_VERSION` 46 y
  `CODE_VERSION` 56.
- Para que Chrome cargue código nuevo de la extensión **no alcanza** con `/extension/restart`:
  si el puente contesta al instante, el service worker sigue vivo con el código viejo. Hay
  que dejar el puente **caído ~70 s** (el SW muere) y volver a arrancarlo.
- **Los `aria-label` de Flow están en los dos idiomas**: la app cambió de español a inglés
  sola, en la misma cuenta y sesión. Un selector en un solo idioma no falla con error, falla
  callado: `submitDisponible` queda `false` y el sistema dice "el texto no entró". Los
  botones se buscan con `porAria(RE_ENVIAR|RE_DETENER|RE_AJUSTES|RE_INGREDIENTES)`.
- El puente que corre es un **PyInstaller congelado** (`GeneradorFotos/_internal`): editar
  `bridge.py` no cambia nada hasta reiniciar con `python launcher.py --data ... --profile ...
  --downloads ...`. El exe no tiene la expiración de pendientes, así que un pendiente
  zombie da 409 para siempre y solo se va reiniciando el proceso.
- Los archivos son **CRLF**: un parche en LF no matchea y `str.replace` falla en silencio.
  Los scripts de parche abortan si el conteo de coincidencias no es el esperado.
- `innerText` devuelve "" sin layout (pestaña oculta): usar `textContent`.
- El puente imprime en cp1252: un símbolo raro en un log **mata el WebSocket**.
- PowerShell 5.1 le saca las comillas al JSON de `curl -d`: usar `--data-binary "@archivo"`.
- La CSP de la extensión prohíbe `eval`: para JS en la página, `Runtime.evaluate` por CDP.
- Editar el código de la extensión **mata la tarea en curso** (el service worker se recarga).
- El orden del DOM no dice cuál imagen es la nueva: manda el último `<flow-batch-info>`.
- Un `.click()` de código en el desplegable del modelo cambia la etiqueta pero **no** el
  estado de la app: para eso, clic real por CDP.

## Rendimiento medido (sistema, sin la generación)

pestaña 0 s · app 0 s · escritura 0,3 s · ajustes 0 s (con el atajo de memoria) ·
envío 2-6 s. La generación la hace Flow: **35-60 s** con la cuenta del usuario.

## MCP de Flow (2026-12-02)

`G:\Proyectos\19-ExtensionesChrome\flow-mcp` envuelve este puente como servidor MCP
(stdio) con 26 herramientas: estado, ajustes, prompt, generación, imágenes, clic real,
EVAL, captura y comandos del content script.

- Se registra en `opencode.jsonc` como servidor `flow` y usa
  `G:\Dev\toolchains\python\3.11\python.exe`.
- **Necesita el puente desde fuente.** `GeneradorFotos.exe` (2026-10-17) no tiene
  `/flow/cmd` ni `/flow/inspect`; el MCP necesita esos endpoints. Arrancar con
  `pythonw launcher.py --data ... --profile ... --downloads ...` o recompilar el exe.
- El MCP no reemplaza al puente: `client.py` compone `/flow/state`, `/flow/cmd`,
  `/flow/dump`, `/flow/menu` y `/flow/generate`, y guarda las imágenes capturadas.
- La UI de Flow pasó a modo agente: no hay `Activador de ajustes` ni chip de modelo.
  El botón de enviar vive dentro de `flow-base-prompt-box` y `WAIT_DONE` vuelve antes
  de tiempo. El MCP resuelve con `send_box` y polling de `state.generating`.
