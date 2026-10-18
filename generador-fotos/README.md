# Generador Fotos

Extensión de Chrome + puente local. Genera imágenes con tu propia sesión del navegador
(Gemini y Google Flow) y las deja en disco para el harness. Sin API key.

## Cómo funciona

```
harness --HTTP--> GeneradorFotos.exe --WebSocket--> extensión --> gemini / flow
                     (una sola pieza)                    |
                        ^                               |
                        +------ imágenes en disco <-----+
```

Un solo proceso, `GeneradorFotos.exe`, hace tres cosas:

1. Puente: WebSocket `8787` para la extensión y API HTTP `8788` para el harness.
2. Mantiene un Chrome propio con las páginas de generación, **fuera de tu vista**.
3. Vigila la carpeta Descargas y guarda toda imagen que aparezca.

## Por qué NO usa headless

Headless es **más** detectable, no menos. El Chrome sin ventana se delata solo:
dice `HeadlessChrome` en el user-agent y le faltan cosas que un Chrome normal tiene.
Conducir el navegador por CDP externo (Playwright, Puppeteer) también deja marcas:
`navigator.webdriver` y la barra de "Chrome está siendo controlado por software automatizado".

El puente hace lo contrario:

| Riesgo típico | Qué hacemos |
|---|---|
| Chrome headless | Chrome normal, ventana real movida fuera de pantalla |
| `--enable-automation` | Cero banderas de automatización |
| Tipeo instantáneo | Tipeo por tramos de 2-5 caracteres con pausas de 30-140 ms |
| Eventos sintéticos | Se usa `execCommand` y, en Flow, teclas reales por el API `debugger` |
| Ráfagas de pedidos | Un pedido a la vez, uno cada 30 s, tope de 40 por hora |
| Perfil descartable | Perfil propio que conserva tu sesión |

Alcanza para no llamar la atención. **No garantiza inmunidad**: automatizar estos sitios
va contra sus términos de uso y una cuenta siempre puede quedar marcada.

## Instalación

1. **Configurar una vez**: doble clic en `setup-bridge.cmd`.
   - En extensiones: activá "Modo de desarrollador" y "Cargar descomprimida".
     Elegí la carpeta **`extension`** de este proyecto.
   - Chrome va a pedir aceptar el permiso **"Depurar otros programas"**: es el que
     permite mandar la tecla real en Flow. Sin eso, Flow no genera.
   - Iniciá sesión en Gemini **y** en Flow.
   - Cerrá esa ventana. Listo.
2. **Arranque automático**: ya quedó un acceso directo `GeneradorFotos.lnk` en tu
   carpeta de Inicio. Arranca solo al iniciar sesión en Windows.
3. Arrancarlo ahora sin reiniciar: doble clic en `start-bridge.cmd`.

## Estado y control

```bash
curl http://127.0.0.1:8788/health
# {"ok":true,"extension_connected":true,"pending":0,"images":3,"ws_port":8787}
```

`extension_connected: true` es la señal de que está todo conectado.

| Proceso | Qué es | RAM típica |
|---|---|---|
| `GeneradorFotos.exe` | Puente y supervisor | ~32 MB |
| Chrome del puente | Chrome real con las páginas | ~250-400 MB |

Para frenarlo: cerrá `GeneradorFotos.exe` desde el Administrador de tareas.
Para sacar el arranque automático: borrá `GeneradorFotos.lnk` de tu carpeta de Inicio.

## Dos motores

| Motor | Endpoint | Cómo se maneja |
|---|---|---|
| Flow | `POST /flow/generate` | Entrada real por el API `debugger` de Chrome |
| Gemini | `POST /generate` | Chat: el content script escribe y envía |

**Flow es mejor para imágenes**: 3 modelos Nano Banana dedicados y relación de aspecto.
Gemini queda para texto y para editar por chat.

### Nada te interrumpe

Todo el trabajo ocurre en un **grupo de pestañas colapsado** llamado "Generador Fotos".
Las pestañas se crean en segundo plano (`active:false`) y se agrupan solas, así podés
seguir usando el navegador mientras genera.

### Editar una imagen

```bash
curl -s http://127.0.0.1:8788/images                 # elegir el id
curl -s -X POST http://127.0.0.1:8788/flow/generate \
  -H "Content-Type: application/json" \
  -d "{\"prompt\":\"cambiá el cielo por una aurora, conservá el resto\",\"image\":\"<id>\"}"
```

La imagen se adjunta como **ingrediente** (por CDP, sobre el `input[type=file]`), que es
como Flow entiende "usá esta imagen".

**Por qué Flow necesita otra vía**: Flow ignora los eventos sintéticos. Probado en vivo:
`element.click()` sobre "Iniciar generación" no hace nada, y un `Enter` por JavaScript
tampoco. Con una tecla real sí genera. Un content script nunca puede producir eventos
confiables, así que la extensión pide la tecla al API `debugger` de Chrome.

- El `debugger` se adjunta solo para escribir y mandar, y se suelta enseguida.
- El aviso "empezó a depurar este navegador" aparece en la ventana del puente, que está
  fuera de pantalla: no lo ves.
- Si tenés DevTools abierto en la pestaña de Flow, el `debugger` no puede adjuntarse y
  el error lo dice.

### Campos extra de `/flow/generate`

| Campo | Valores | Para qué |
|---|---|---|
| `model` | `Nano Banana Pro`, `Nano Banana 2 Lite`, `Nano Banana 2.1` | familia de modelos |
| `aspect` | `16:9`, `4:3`, `1:1`, `3:4`, `9:16` | relación de aspecto |

Los demás campos son iguales que en `/generate`. Si no hay proyecto abierto, el puente
crea uno con "Nuevo proyecto".

## API del harness (puerto 8788)

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/health` | Estado general |
| POST | `/generate` | Encola un pedido para Gemini. Devuelve `id` |
| POST | `/flow/generate` | Encola un pedido para Flow. Devuelve `id` |
| GET | `/result?id=X` | Resultado: texto y rutas de imágenes |
| GET | `/tasks` | Tareas pendientes |
| POST | `/capture` | Captura lo que hay en pantalla |
| POST | `/state` | Radiografía del DOM de Gemini |
| POST | `/flow/state` | Estado del proyecto de Flow |
| GET | `/images` | Lista de imágenes guardadas |
| GET | `/image?id=Y` | Baja el archivo de una imagen |

| Campo | Default | Para qué |
|---|---|---|
| `prompt` | — | Texto a mandar (obligatorio) |
| `wait_seconds` | 180 | Cuánto esperar la respuesta |
| `want_images` | true | Capturar imágenes al terminar |
| `max_images` | 4 | Tope de imágenes por tarea |
| `images` | [] | IDs de `/images` para adjuntar (editar una imagen) |
| `human` | true | Tipeo humano. `false` escribe de una (más rápido, más detectable) |

**Candado**: un pedido a la vez, compartido entre los dos motores. Si hay uno en curso,
el nuevo responde `409` con `pending_id`. Los límites de ritmo responden `429` con
`retry_after`. Los pedidos rebotados no gastan el turno.

## Archivos

| Archivo | Rol |
|---|---|
| `GeneradorFotos.exe` | Todo el puente, sin consola |
| `launcher.py` | Fuente del lanzador (supervisa Chrome) |
| `bridge.py` | Fuente del puente y del API |
| `extension/` | La extensión de Chrome (esta carpeta se carga en el navegador) |
| `extension/content.js` | Habla con el chat de Gemini: escribe, espera, captura |
| `extension/flow.js` | Habla con Flow: estado, ajustes y captura de imágenes |
| `extension/background.js` | Conecta la extensión con el puente y manda las teclas reales |
| `setup-bridge.cmd` | Configuración única |
| `start-bridge.cmd` | Arranque manual |
| `data/images/` | Todas las imágenes generadas |
| `data/bridge.log` | Bitácora: acá se ve qué hizo |
| `chrome-profile/` | Perfil de Chrome del puente |

## Si algo falla

1. Mirá `data/bridge.log`: dice paso por paso qué intentó.
2. Si `extension_connected` es false: la extensión no está cargada en ese Chrome,
   o falta iniciar sesión. Corré `setup-bridge.cmd`.
3. Si Chrome rechaza la carpeta al cargarla: ningún archivo de `extension/` puede
   empezar con `_` ni con `.`. Verificá que no haya `__pycache__` ahí dentro.
4. Si el chat no responde: `POST /state` (Gemini) o `POST /flow/state` (Flow) y leé el
   volcado. Ahí se ve si el sitio cambió su estructura.
