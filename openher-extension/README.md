# OpenHer — control de página

Extensión de **Chrome/Edge (Manifest V3)** que deja que un agente de **OpenCode**
maneje la página que estás mirando: leerla, **modificar su CSS y HTML**, apretar
botones, llenar formularios, navegar y sacar capturas.

No hay chat adentro. La conversación vive en OpenCode, que corre en tu máquina:
acá viven las **manos**. El panel lateral es estado y controles, no una interfaz
de conversación.

Todo es local: la extensión escucha en `127.0.0.1` y no habla con ninguna web.
Sin telemetría, sin intermediarios, sin cuenta.

## Instalar (una vez)

1. `chrome://extensions` (o `edge://extensions`) → **Modo de desarrollador**.
2. **Cargar descomprimida** → elegí la carpeta
   `G:\Proyectos\19-ExtensionesChrome\openher-extension`.
3. Clic en el ícono de la barra: se abre el **panel lateral**.
4. (Opcional) fijalo con el candado/pinzón de `chrome://extensions`.

Para que el agente la maneje hace falta el otro lado: el puente. Está en
[`../openher-mcp/README.md`](../openher-mcp/README.md).

## Qué puede hacer el agente

Se lo pide en lenguaje natural a OpenCode ("sacá los banners", "pasá la página a
modo oscuro", "apretá Aceptar y llená el buscador"). Por debajo usa estas tools:

| Qué hace | Tool |
|---|---|
| Mapear la página | `page_inspect`: URL, texto visible y hasta 250 elementos con id (`p1`, `p2`…), caja, texto propio y estilos. Con `within` acota a un contenedor. |
| Modificarla | `page_apply`: `css`, `style`, `text`, `attr`, `class`, `insert`, `hide`, `show`, `remove`, `dark` y `revert`. |
| Mirarla | `page_screenshot`. Sin `target` manda la pantalla entera; **con `target` recorta a ese elemento**, que es lo que sirve para "¿el botón quedó bien?". |
| Manejar | `page_click`, `page_fill`, `page_submit`, `page_hover`, `page_select`, `page_check`, `page_scroll`, `page_wait`. |
| Navegar | `page_navigate`, `page_back`, `page_forward`, `page_reload`, `page_tabs`. |
| Deshacer | `page_revert`, o el botón ↩ del panel, o el botón que aparece en la página. |

Tres límites, a propósito:

1. El modelo **no escribe selectores CSS como destino**: addressing por id del
   mapa, para que no se rompa con clases dinámicas ni pueda tocar cosas que no le
   mostraste. Un selector sirve sólo para *buscar* (`page_find`), y lo que vuelve
   son ids.
2. La tanda pasa por **dos validaciones** (en el puente y en el service worker):
   conjunto cerrado de operaciones, tope de 25 por tanda, y nada de `<script>`,
   atributos `on*`, `javascript:` ni `@import`.
3. Nunca toca sus propias páginas ni `chrome://`, la Web Store o PDFs: Chrome no
   lo permite a ninguna extensión.

Los cambios son **en vivo y deshacibles**: recargar la página los deja atrás. Y
después de cada cambio, el agente **mira una captura** para verificar que quedó
bien antes de informar éxito (si la pestaña no está visible, verifica por texto).

## Los cambios se recuerdan solos (persisten recargas)

Todo cambio que el agente le hace a una página se **guarda solo**, sin tildar
nada, y **se re-aplica** cada vez que abrís una página de ese sitio, aunque
recargues o vuelvas mañana.

En la hoja *Contexto* el interruptor es **"Recordar los cambios de este sitio"**,
que es el opt-out. Apagarlo **no borra** lo hecho: lo deja de reaplicar, así que
volver a prenderlo recupera el estado en vez de empezar de cero.

`page_revert` (o el botón de la página) sí vacía lo guardado de ese sitio: la
página volvió a su estado original, así que no tiene sentido reaplicar nada.

Límites honestos: se guardan las operaciones, no el resultado, así que si el sitio
cambia su estructura pueden no pegar igual (los ids se reasignan en cada carga).
`dark` y `css` global siempre funcionan. Se guardan hasta 40 sitios; al llegar al
tope se libera primero el que esté apagado y después el más viejo.

## El agente local (eventos reales)

La extensión hace casi todo sola: leer, buscar, editar CSS y HTML, llenar campos,
enviar formularios, scrollear, **apretar botones**, elegir en un desplegable,
marcar casillas, navegar, ir atrás y adelante, y recargar. Nada de eso necesita el
agente.

Lo que sí lo necesita son los **eventos reales**: los que el sitio no puede
distinguir de los de una persona. Hay dos motivos para quererlos:

1. **Sitios que miran `isTrusted`** (editores online, canvas, algunos flujos de
   pago) ignoran los eventos que sintetiza la extensión. Con el agente, el clic es
   real y funciona.
2. **Verbos sin alternativa**: escribir con el teclado tecla por tecla, apretar una
   tecla suelta, arrastrar y soltar, y adjuntar archivos del disco. Este último no
   tiene vuelta: la página no puede leer rutas locales por seguridad.

Por eso `page_click` acepta `real: true`: mismo botón, evento real.

```sh
powershell -ExecutionPolicy Bypass -File agent\instalar-agente.ps1
```

Una vez. Deja un acceso directo en Inicio y a partir de ahí el agente arranca solo
al iniciar sesión, sin ventana. Para sacarlo, mismo comando con `-Desinstalar`.

Para los eventos reales además hace falta abrir el navegador con el puerto de
depuración (`agent\abrir-chrome-agente.ps1`, que abre un perfil aparte y no te
cierra el que ya tenés). Todo esto está en
[`agent/README.md`](agent/README.md).

> Una extensión de Chrome **no puede arrancar procesos del sistema**: no hay API.
> Por eso el arranque automático se instala una vez desde Windows en vez de
> resolverse solo desde el panel.

## Control desde OpenCode (el puente)

```
OpenCode  →  openher-browser-mcp  →  esta extensión  →  la página
             (MCP por stdio)        (WebSocket)         (scripting + CDP)
```

**La extensión se conecta sola** al puente: un service worker no puede abrir un
puerto, sólo salir. El puente escucha en `127.0.0.1:7332` y rechaza cualquier
conexión que no venga de una extensión (`Origin: chrome-extension://…`), así que
ninguna página web puede usarlo para manejar tu navegador.

### Prenderlo

1. Abrí el panel (clic en el ícono) → **Contexto** → **"Control desde OpenCode"**.
2. La dirección por defecto es `ws://127.0.0.1:7332`; se cambia en Ajustes.
3. Configurá OpenCode como dice el README de `openher-mcp`.

El interruptor distingue tres cosas que se ven iguales desde afuera: **apagado a
propósito**, **prendido sin conectar** (falta arrancar el servidor) y
**conectado**. Se ilumina sólo cuando está conectado de verdad.

### Por qué hay una alarma

Chrome duerme el service worker a los 30 segundos sin actividad, y con él muere el
WebSocket. Desde Chrome 116 el tráfico por WebSocket reinicia ese temporizador
—un socket abierto y callado **no** alcanza—, así que el puente late cada 15
segundos mientras OpenCode corre. La extensión además conecta al abrir el
navegador (`runtime.onStartup`), y una alarma cada 30 segundos es el respaldo: si
Chrome mató al worker igual, lo despierta y reconecta sola.

El paquete completo, con las 27 tools, está en
[`../openher-mcp/README.md`](../openher-mcp/README.md).

## Permisos: acceso total por defecto, con interruptor

Por defecto **no se pide permiso nunca**: el manifest declara `<all_urls>` en
`host_permissions`, así que Chrome concede el acceso al instalar y no vuelve a
preguntar por ningún sitio. Es el mismo modelo que usan los bloqueadores y los
lectores modo lectura.

En la hoja **Contexto** hay un interruptor **"Acceso a todos los sitios"**:

| Estado | Qué pasa |
|---|---|
| **Activado** (por defecto) | Sin preguntar nunca. El código inyectado corre en cualquier página. |
| **Desactivado** | Vuelve al permiso **por sitio**: Chrome muestra "leer y cambiar datos en X" cada vez que aparece un dominio nuevo. |

Dos cosas que conviene saber antes de apagarlo:

- **Apagar el interruptor no revoca lo que Chrome ya concedió.** `<all_urls>` sigue
  declarado en el manifest; lo que cambia es que el worker deja de usarlo solo y
  vuelve a exigir el permiso por sitio. Para volver al estado "sin acceso" de
  verdad hay que quitar el permiso desde `chrome://extensions`.
- **Con acceso total, el código inyectado corre en todas las páginas.** La defensa
  no es el permiso sino el resto: la validación de operaciones y que el agente
  sólo pueda direccionar ids que le mostraste.

`activeTab` **se pierde al navegar o al cambiar de pestaña**: con él solo, las
tools se mueren a mitad de trabajo. Por eso el acceso total está declarado en el
manifest en vez de depender de un clic.

## La pestaña anclada

Cuando abrís el panel, la extensión **se ancla a la pestaña que estabas mirando** y
sigue ahí aunque cambies de pestaña. Antes resolvía "la pestaña activa" en cada
llamada, así que empezabas a trabajar sobre una y a los dos clics estaba
modificando otra, sin que nada lo dijera.

- Cambiar de pestaña **no** mueve el anclaje: el panel te avisa ("estás en otra
  pestaña, el agente sigue trabajando sobre X") en vez de mudarse.
- **Releer** (↻ en la barrita) es el gesto de "quiero trabajar sobre *esta*":
  además de releer, reancla.
- Si cerrás la pestaña anclada, el anclaje se suelta solo y sigue con la que quedó
  activa.
- El anclaje vive en `storage.session`: dura la sesión del navegador, no el
  perfil. Mañana, al abrir el panel, se ancla a la pestaña de mañana.

## El botón de "volver a como estaba"

Cuando el agente le cambia algo a una página, aparece **un botón chiquito** abajo a
la derecha de esa página. Un clic y la página vuelve a su estado original.

- Sólo aparece si hay cambios, y desaparece cuando ya no los hay.
- Va en un shadow root cerrado: el CSS de la página no lo puede romper ni el JS de
  la página lo puede encontrar.
- No deshace por su cuenta: avisa al worker, que corre el mismo `revert` que usa el
  agente, así que los dos caminos no pueden divergir.
- Al volver atrás también se olvida lo guardado de ese sitio, para que la próxima
  visita no vuelva a aplicar los cambios.

Para probarlo sin extensión: `npm run badge:fixture` deja una página con la función
del botón y un stub de `chrome` en `%TEMP%`.

## El panel

No tiene chat. Sirve para:

| Control | Para qué |
|---|---|
| **+ Contexto** | Ver sobre qué pestaña se está trabajando, y copiar su contexto (selección + nota + captura) para pegarlo en OpenCode. |
| **Acceso a todos los sitios** | El interruptor de permisos de arriba. |
| **Recordar los cambios de este sitio** | El opt-out de la persistencia. |
| **Control desde OpenCode** | El puente: prender, apagar, cambiar la dirección. |
| **↩** | Deshacer los cambios de la página. |
| **↻** | Releer y reanclar a la pestaña actual. |
| Punto de color | Estado del agente local. Tocarlo copia el comando para arrancarlo. |

<kbd>Ctrl</kbd>+<kbd>Enter</kbd> copia el contexto, igual que el botón.

## Permisos y por qué

| Permiso | Uso |
|---|---|
| `activeTab` | leer la selección y capturar **la pestaña que invocaste** |
| `scripting` | inyectar `page_inspect`/`page_apply` y las acciones |
| `tabs` | saber qué pestaña está activa, navegar y leer el historial |
| `storage` | recordar el anclaje, el permiso y lo que se aplicó por sitio |
| `clipboardWrite` | copiar el contexto para pegarlo en OpenCode |
| `sidePanel` | mostrar el panel lateral |
| `alarms` | despertar el service worker para reconectar el puente |
| `<all_urls>` | trabajar sobre la página que estés mirando, sin preguntar |

**Lo que sigue sin pedir**: historial de navegación, `downloads`, cookies,
`localStorage`, pestañas nuevas y evaluación de JS arbitrario.

Restricciones que pone Chrome, no la extensión: no se puede leer ni modificar
`chrome://`, la Web Store ni PDFs, y la extensión rechaza sus propias páginas.

## Desarrollo

```sh
npm run check    # 230+ verificaciones: sintaxis, manifest, íconos, guardas y lógica
npm run preview  # genera .preview.html y lo sirve en http://127.0.0.1:5177
npm run icons    # regenera los íconos (sin dependencias)
```

Archivos:

| Archivo | Qué es |
|---|---|
| `manifest.json` | Permisos, panel lateral y service worker. |
| `background.js` | El único que toca la página. Las dos entradas (panel y puente) despachan al mismo `handleMessage`. |
| `lib/page.js` | Las funciones que se inyectan en la página, y sus validaciones. |
| `lib/bridge.js` | El cliente WebSocket hacia el puente. |
| `lib/context.js` | El texto que se copia al portapapeles y la lectura de la selección. |
| `lib/agent.js` | Cliente del agente local por CDP (eventos reales). |
| `lib/frameIds.js` | Reparto de ids entre iframes. |
| `panel.*` | El panel: estado y controles. |
| `agent/` | El proceso local que habla CDP. |
| `scripts/` | Verificaciones, preview e íconos. |

> El chequeo de la extensión depende de que `../openher-mcp` esté al lado: compara
> las claves que el worker lee contra las que el puente manda. Si movés el paquete,
> ese chequeo lo dice.
