# El agente local (clic real y teclado)

La extensión por sí sola puede tocar el DOM: estilos, texto, atributos, quitar
cosas, modo oscuro. Eso ya es bastante. Pero **hacer un clic de verdad o
escribir con el teclado** requiere el protocolo de DevTools, que una extensión de
Chrome no tiene. Por eso este proceso.

## Qué gana y qué cuesta

| | Sin agente | Con agente |
|---|---|---|
| Editar la página (colores, texto, ocultar, modo oscuro) | ✓ | ✓ |
| Buscar, leer, llenar campos, scrollear | ✓ | ✓ |
| **Clic real** (lo que responde a un clic de verdad, no a un `.click()`) | ✗ | ✓ |
| **Escribir con el teclado** (autocompletado, search-as-you-type) | ✗ | ✓ |
| **Captura de pantalla** | ✓ | ✓ |
| **Inventario de lo accionable** con ids (`discover`) | parcial (mapa del DOM) | ✓ |
| **Entrar a una sección**: `hover` para menús, `select`, `check`, `drag`, `navigate` | ✗ | ✓ |
| **Esperar** a que la página se acomode antes de actuar | parcial (hasta 8 s) | ✓ |
| Cartelón rojo de "depurando este navegador" | no | **no** (salta sólo al arrancar Chrome) |
| Chrome queda bloqueado si algo sale mal | no | no (el proceso es nuestro, se apaga) |

Atlas y compañía pueden hacer clic porque **son el navegador**. Acá lo resuelve un
proceso aparte, que se puede apagar.

## Cómo se arranca

### Arranque automático (una vez, y listo)

```sh
powershell -ExecutionPolicy Bypass -File agent\instalar-agente.ps1
```

Deja un acceso directo en la carpeta de Inicio: desde ahí en adelante el agente
arranca solo al iniciar sesión, sin ventana y en segundo plano. El script además
lo levanta en el momento, así que no sirve esperarse al próximo reinicio.

Para sacarlo: mismo comando con `-Desinstalar`.

> **Una extensión de Chrome no puede arrancar procesos del sistema**: no existe API
> para eso. Por eso el arranque automático se instala una vez desde Windows y no
> desde el panel.

### A mano

```sh
cd G:\Proyectos\19-ExtensionesChrome\openher-extension
node agent/server.mjs
```

Ctrl+C para cerrarlo.

### Chrome con el puerto de depuración (sólo para el clic real y el teclado)

El resto del chat (editar la página, buscar, leer, llenar campos, modo oscuro,
transcripciones) **no necesita** este puerto: funciona sin el.

```sh
# perfil separado, no toca el Chrome que ya tenés abierto (recomendado)
powershell -ExecutionPolicy Bypass -File agent\abrir-chrome-agente.ps1

# tu perfil de siempre: cerrá Chrome antes, si no el flag no se aplica
powershell -ExecutionPolicy Bypass -File agent\abrir-chrome-agente.ps1 -PerfilActual
```

Chrome no expone el puerto en caliente: si ya está abierto, abrirlo de nuevo con
el flag no hace nada. Ningún script debería cerrarte el navegador por surprise.

### Los dos estados

Son distintos y el panel los muestra por separado (confundirlos fue un bug: el
agente sano sin Chrome con puerto respondía "no está corriendo"):

| Estado | Qué funciona | Qué no |
|---|---|---|
| Agente **corriendo**, Chrome **sin** puerto | editar, buscar, leer, llenar, modo oscuro, **transcripciones** | clic real, teclado, `discover`, navegación |
| Agente **corriendo**, Chrome **con** puerto | todo | — |
| Agente **parado** | la extensión sola: editar, buscar, leer, llenar, modo oscuro | clic real, teclado, `discover`, navegación, transcripciones |

## Ver si está vivo

```sh
curl http://127.0.0.1:7331/ping
```

```json
{"ok":true,"result":{"agent":"openher-agent","version":"1.7.9","pid":1234,
 "browser":false,"tabs":0,"debugPort":9222,"controlPort":7331}}
```

`browser: false` con el proceso vivo es normal: sólo dice que Chrome no contesta
por el puerto de depuración.

## Registro

`agent\logs\agent.log` (rota a `.log.1` cuando pasa de 512 KB). Sin ventana no
hay consola donde mirar, así que el log es la única forma de saber qué pasó.

## Qué puede hacer

| Verbo | Qué hace |
|---|---|
| `targets` | Lista las pestañas abiertas |
| `ping` | Responde siempre que el proceso esté vivo (con `browser` como dato aparte) |
| `click` | Clic real sobre el elemento con ese id (`p12`) |
| `type` | Escribe con eventos de teclado, como una persona |
| `press` | Enter, Tab, Escape, flechas, Re Pág |
| `scroll` | Scrollea con la rueda (y por script si la página no se mueve) |
| `capture` | Captura lo que se ve ahora mismo |
| `transcribe_media` | Baja un medio y lo transcribe con Whisper del proveedor (sin CORS, multipart real) |
| `discover` | Inventario de lo accionable, con id para cada cosa |
| `navigate` | Abre una URL **en la pestaña actual** (misma sesión, mismo login) |
| `back` / `forward` / `reload` | Historial de navegación |
| `wait` | Espera a que la página se acomode: `load`, `navigation`, `selector`, `text`, `network_idle` |
| `hover` | Pasa el mouse: abre menús, tooltips y submenús |
| `focus` | Enfoca sin clic, para escribir sin que el elemento se mueva |
| `double_click` | Doble clic |
| `drag` | Arrastra de un elemento a otro: sliders, listas ordenables |
| `select` | Elige una opción de un desplegable, por valor o por etiqueta |
| `check` | Marca o desmarca un checkbox o radio |
| `upload` | Adjunta archivos locales a un `<input type="file">` |
| `tabs` | Lista de pestañas con su id, url y título |

Los objetivos son **ids del mapa** (`p1`, `p2`…) o del inventario de `discover`
(`p0001`…), no píxeles: si la página se acomoda, las coordenadas se recalculan
justo antes de hacer clic.

### `discover` asigna ids, no sólo los lista

Con `page_inspect` el modelo ve el mapa del DOM y usa ids que ya existían.
`discover` va más allá: **le pone un id a lo que no lo tenía**
(`data-openher-id`), así que a partir de él se puede hacer clic, escribir,
elegir, marcar o subir un archivo sobre cosas que antes no se podían tocar.

Devuelve un objeto, no un texto:
`{elements:[{id, role, name, state, box, inViewport}], total}`. El chat lo
formatea; si recibiera sólo `"discover: ok"` no habría forma de saber qué hay en
la página ni de qué id moverse.

También recorre **iframes** del mismo origen (hasta 4 niveles). Antes el clic real
rechazaba cualquier elemento dentro de un iframe con un error que mandaba a usar
`page_edit`, lo que dejaba afuera justo a la mitad de las webs (YouTube, Google,
todo portal con frame de contenido).

### Verbos que dependen del puerto de depuración

Todos los de la lista anterior hablan CDP, menos `ping` y `transcribe_media`. Por
eso el panel los separa: con el proceso vivo pero Chrome sin puerto, editar la
página y transcribir siguen funcionando, y el clic real no.

## Detalles que costaron encontrar

Tres cosas que fallaban en silencio y están comentadas en el código:

1. **`mouseWheel` nunca responde.** Chrome acepta el comando y no devuelve el
   ack, así que la petición se colgaba. Se manda sin esperar y, si la página no
   se movió, se scrollea por script.
2. **Sin `Emulation.setFocusEmulationEnabled`, el clic se pierde.** Chrome
   responde "ok" y el renderer lo descarta si la pestaña no está enfocada
   (navegador minimizado o en segundo plano). El síntoma es "hice clic y no
   pasó nada", sin ningún error.
3. El WebSocket propio (`ws-lite.mjs`) tenía que destruir el socket al cerrar o
   Node abortaba con un assertion de libuv al salir.

## Seguridad

- El agente sólo acepta peticiones de loopback y no expone un shell.
- Los verbos son una lista cerrada: no hay ejecutar JavaScript arbitrario, ni
  abrir pestañas, ni leer cookies ni `localStorage`.
- `navigate` mueve **la pestaña que ya estás mirando**, no crea una nueva: la
  sesión y el login se conservan, y nada se abre a tus espaldas. `tabs` sólo
  **lista** pestañas, no las abre ni las cambia.
- `upload` manda al `<input type="file">` rutas absolutas de **archivos de tu
  disco**. Es la única capacidad que lee algo local, y sólo cuando vos lo pedís.
- `page_edit` sigue siendo la **única** vía para cambiar el DOM, y sigue
  validada por un conjunto cerrado de operaciones: lo de acá mueve el mouse, el
  teclado y la barra de direcciones, no puede inventar operaciones que ese
  conjunto no permita.
- **Las tools de página no piden aprobación por defecto** (lo pidió el usuario:
  la fricción de un cartelón por cada clic lo hacía inservible). Se puede volver
  atrás en Ajustes → Herramientas → "Preguntar antes de cambiar la página": con
  ese interruptor prendido, `page_edit` vuelve a pedir permiso antes de
  aplicar.
- Los ids tienen que venir del mapa o del inventario de `discover`: no se puede
  apuntar a un selector arbitrario.
- Los cambios que hizo el chat se pueden **deshacer**: en la página aparece un
  botón chico de OpenHer que devuelve todo al estado original.