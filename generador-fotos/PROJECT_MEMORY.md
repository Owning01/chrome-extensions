# Generador Fotos — bitácora

## 2026-12-08 — Nano Banana 3, UI de agente y la cuenta Pro por email

- **Nano Banana 3 existe y ya es el default de la cuenta Pro.** Verificado en la página
  real: el selector de *Configuración del agente → Valores predeterminados de imagen*
  lista `🍌 Nano Banana 2 Lite`, `🍌 Nano Banana 2.1` y `🍌 Nano Banana 3` (con el 3
  marcado), más 16:9, **2 resultados**, **4K** y razonamiento **Medio**. El agente lo
  confirma en cada pedido: *"el modelo predeterminado es Nano Banana 3, voy a generar 2
  imágenes horizontales…"*. Se cambió el default del código a `"Nano Banana 3"`.
- **La UI ya no es la del panel clásico.** Flow migró a modo agente: no hay
  `Activador de ajustes` ni chip de modelo en el composer. Los parámetros viven en
  `Configuración del agente` (botón `settings_2`, aria-label `Configuración del agente`,
  arriba a la derecha del panel). Con `--sin-panel` no se toca nada y el agente lee el
  prompt.
- **El error grande era la cuenta.** El código abría siempre `/u/1/`, que hoy es
  `percatorone17@gmail.com`: ahí Flow genera con **Nano Banana 2.1**. La cuenta Pro es
  **`gohcreppyss@gmail.com`** y su índice cambia solo (fue `/u/3`, hoy es `/u/0`). Ahora la
  extensión lee el email del avatar y, si no coincide, recorre `/u/0..5` hasta encontrar la
  Pro (`asegurarCuenta`). Evidencia: con la cuenta equivocada el lote decía
  `🍌 Nano Banana 2.1`; con la Pro, el agente dice `Nano Banana 3`.
- **Falso positivo eliminado**: en cada generación aparecía *"ajustes: el panel de ajustes
  no abrió"*. Ahora, si no hay panel clásico visible, `aplicarAjustesEnPagina` devuelve
  `{salteado: true}` y no avisa. Ojo con `porAria(RE_AJUSTES)`: encuentra el MISMO botón
  aunque esté `hidden` (su aria-label es "Settings trigger"), así que hay que filtrar por
  visibilidad.
- **Pestaña zombi**: una pestaña en la 404 de un proyecto borrado (`/u/1/404?reason=project`)
  dejaba `chrome.scripting.executeScript` sin resolver **nunca** (ni error ni promesa
  cumplida) y todo `/flow/state|dump|inspect` respondía "sin resultado para ese id".
  Ahora hay techo de tiempo en `executeScript`, `tabs.reload` y `tabs.get`, y si la pestaña
  no da content script se la **cierra y se abre otra** (`prepararFlow`).
- **Recargar la extensión de verdad**: `/extension/restart` no alcanza si el SW reconecta
  enseguida (sigue con el código viejo en memoria). Hay que dejar el puente **caído ~70 s**;
  al morir el SW, la alarma lo despierta con el código del disco.
- **Pendiente: adjuntar para editar.** En la UI nueva el botón "Añadir ingredientes
  a ventana para peticiones" abre un panel (Estilo / Imágenes / Vídeos / Voces /
  Caracteres / Avatares / **Subir archivo multimedia**) y ya **no hay un
  `input[type=file]` en el documento**: `flowAttachImage` responde "no encontré el
  input de archivos" y la edición por adjunto falla. El ítem "Subir archivo
  multimedia" del panel queda fuera del viewport (rect en x=0, y≈1200-1550), así que
  hay que resolver el scroll del overlay antes de clicarlo. La edición pidiendo un
  cambio sobre una imagen que ya está en el chat (miniatura de "Imágenes") es el
  camino que sí existe.
- **Trampa nueva**: `innerText` del chat vacío y `flow-batch-info` ausente en proyectos
  nuevos; la confirmación del modelo sale del mensaje del agente. `window.__flowbridgeVersion`
  **no** se ve desde `Runtime.evaluate` (la extensión corre en un mundo aislado): para saber
  la versión del content script hay que preguntarle `VERSION` por mensaje.

## 2026-10-19 — Los parámetros de Flow (proporción y modelo)

- **Qué cambió**: `--aspecto` y `--modelo` dejaron de ser decorativos. El panel de
  ajustes de Flow se abre **una vez por pedido**, se lee cómo está todo y se cambia
  solo lo que difiere. Se agregaron las herramientas para ver la página sin tocar la
  pantalla: `POST /flow/dump`, `/flow/menu`, `/flow/cmd` (con `AJUSTES`, `ESCRIBIR`,
  `CLICK`, `EVAL`) y `/flow/abrir`.
- **Por qué**: el código buscaba un botón de ajustes que ya no existe en la app y
  leía la proporción con una expresión que nunca encontraba nada. Se averiguó mirando
  el DOM real de Flow: el panel es `<flow-prompt-box-settings>`, las proporciones son
  `[role=radio]` con `mat-icon crop_*` y `span.toggle-text` (16:9, 4:3, 1:1, 3:4, 9:16),
  y el modelo es `.model-select-trigger-content` (Pro, 2 Lite, 2.1).
- **Evidencia**: con `--aspecto 16:9` la imagen guardada mide **1376x768** (1,79) y con
  `9:16` mide **286x512**; los metadatos de la tanda (`flow-batch-info .metadata-row`)
  confirman la proporción usada.
- **Trampa**: con la caja vacía el botón de ajustes está `hidden`, pero un `.click()`
  de código lo abre igual; y el panel tarda **más de 800 ms** en aparecer, así que hay
  que esperar a que existan los radios, no dormir un tiempo fijo.
- **Trampa**: un `.click()` de código en el desplegable del modelo cambia la etiqueta
  pero **no** el estado de la app (la tanda salió con el modelo anterior). Para eso
  hace falta un clic real por CDP (`Input.dispatchMouseEvent`).
- **Trampa**: el orden del DOM no dice cuál imagen es la nueva. La captura se llevaba
  la vieja y entregaba un archivo idéntico al anterior. Ahora manda el último
  `<flow-batch-info>`.
- **Trampa**: editar el código de la extensión durante una tarea **mata la tarea** (el
  service worker se recarga). Passé por eso dos veces hoy.
- **Pendiente**: el modelo se cambia de etiqueta pero la tanda sigue saliendo con
  "Nano Banana 2.1" en modo Agente. Hipótesis: el agente tiene su propio modelo y el
  desplegable del panel no es el que manda. Probar con el chip de modo directo
  (`Agente` → directo) o con el modelo del panel de sesión.
- **Pendiente 2**: la app **ignora a veces la proporción** del panel. Medido: pidió 1:1
  y salió 16:9 (dos veces), y 4:3 salió 16:9; un 9:16 sí se aplicó (286x512 y el
  metadato del lote decía crop_9_16). La radio queda marcada igual, así que el
  `aria-checked` no es la verdad. Por eso el resultado ahora trae `usado` (el modelo y
  la proporción del metadato del lote nuevo, que se busca **por el prompt** porque el
  orden de los lotes en el DOM no es cronológico) y avisa cuando no coincide con lo
  pedido.
- **El prompt también es un canal** (el agente lo lee): el prompt del usuario
  "App icon, flat vector, 1:1, centered" salió 1:1. Pero "9:16" suelto no lo toma y
  "vertical" no es determinista (una vez 9:16, otra 16:9). El puente compone el
  prompt con una palabra (vertical / horizontal / cuadrado) **sin el número** (con el
  número al lado se pierde el efecto). Se apaga con `--sin-aspecto-en-prompt`.
- **Conclusión**: el ratio final lo decide el agente de Flow, no el panel. El panel
  es una pista, el prompt es un empujón y **la única verdad es el metadato del lote**.
  Por eso el sistema verifica y avisa en vez de callar.
- **La captura se llevaba imágenes viejas** (los mismos archivos de corridas
  anteriores, y el ícono de la app): el orden del DOM no es fiable porque la lista
  del chat es virtualizada. Ahora la espera le pasa a la captura las URLs nuevas que
  ya detectó, y la captura va por esas.

## 2026-10-19 — Auditoría de rastro (¿deja algo baneable?)

- **Qué se midió**: con un espía de eventos en el mundo de la página (lo que ve el
  sitio) y el perfil real abierto. Resultado: **el navegador está limpio**
  (`webdriver:false`, plugins 5, WebGL real, `window.chrome.runtime` undefined
  porque la extensión va en un mundo aislado, **0 restos** nuestros en la página).
- **Se encontró un rastro real**: al escribir, la página veía el texto entero en
  un solo `beforeinput`/`input` y **ningún keydown/keyup**. Los eventos eran
  reales (los genera el API debugger) pero la forma no era ni tecleo ni pegado.
  **Arreglado**: ahora se escribe tecla por tecla (`keydown`+`keyup` por carácter,
  con su `key` y una pausa irregular de 14-60 ms); `insertText` queda de respaldo.
  Medido después: 53 keydown + 53 keyup + 52 beforeinput/input + 2 clics reales y
  **cero eventos sintéticos**.
- **Rastro visible (no detectable por el sitio)**: la barrita "se está depurando este
  navegador" del API debugger, en la pestaña de Flow, mientras corre una tarea.
- **Clics sintéticos**: el panel de ajustes se abre y se cambia con `.click()` de
  código (`isTrusted=false`). Por eso existe `--sin-panel`: la proporción va solo
  en el prompt y no se toca nada del panel.
- **Rastro de cuenta (el que más pesa)**: el volumen. Hoy se hicieron ~25
  generaciones en 2 h de prueba. El puente ahora tope a **20 por hora** (Flow
  acepta 40) y un pedido a la vez.
- **Bug de paso**: la sesión CDP podía quedar **muerta** si la pestaña se recargaba
  (el contexto ya no existía) y `cdpAbrir` la devolvía sin comprobar: el `EVAL` no
  respondía y la escritura fallaba. Ahora `cdpAbrir` la verifica y la vuelve a tomar.
- **Pendiente**: el modelo nunca cambia (la app siempre usa Nano Banana 2.1 en modo
  Agente) y el panel no es de fiar; el prompt es el canal que el agente lee.

## 2026-10-27 — Flow pasó a inglés y el sistema decía "el texto no entró"
- Síntoma: todo pedido fallaba con `el texto no entró en la caja de texto`, aunque el texto SÍ estaba en el composer (medido con `/flow/state`: `composerText` traía el prompt).
- Causa: la interfaz de Flow cambió de idioma sola (español a inglés) en la misma sesión. Los botones se buscaban por `aria-label` en español (`Iniciar generación`, `Detener`, `Activador de ajustes`, `Añadir ingredientes`). En inglés la búsqueda devolvía null, `submitDisponible` quedaba `false` y la verificación de la escritura lo leía como que el texto no había entrado. El envío nunca ocurría.
- Arreglo (`extension/flow.js`): expresiones bilingües `RE_ENVIAR`, `RE_DETENER`, `RE_AJUSTES`, `RE_INGREDIENTES` y el helper `porAria()`. Cubre `generating()`, `tapaBoton()`, `submitBox()`, `abrirPanelAjustes()`, `cerrarPanelAjustes()`, `botonAjustes()`, `openIngredients()`, `canSubmit` y `submitDisponible`.
- Además `submitBox()` avisa cuando el botón quedó fuera del viewport: con la pestaña oculta el composer puede estar en `y = -41` y un clic con coordenadas negativas no cae en ningún lado. Ahora se va directo al Enter.
- Versiones subidas: `FLOW_SCRIPT_VERSION` 40 a 41 (en `flow.js` y `background.js`) y `CODE_VERSION` 46 a 47.
- Bug del puente (`bridge.py`): `_read_json()` devolvía una cadena cuando el cuerpo era JSON válido pero no un objeto (una cadena JSON entrecomillada, que es lo que produce `ConvertTo-Json` en PowerShell) y el handler se caía con `AttributeError: 'str' object has no attribute 'get'`. Ahora cae a `{}`.
- Trampa: el puente que corre es un PyInstaller congelado (`GeneradorFotos/_internal`), no `bridge.py`. Los cambios en `bridge.py` NO llegan hasta reiniciar con `python launcher.py --data ... --profile ... --downloads ...`. El proceso congelado tampoco tenía la expiración de pendientes, y un sondeo fallido dejó un pendiente zombie que daba 409 para siempre.
- Verificación: generación real en 53 s (1376x768, Nano Banana 2.1, 16:9). Queda un aviso menor: `ajustes: el panel de ajustes no abrió` (el panel no se abre, pero el modelo y la proporción ya estaban puestos y el metadato del lote confirma que se usaron).
