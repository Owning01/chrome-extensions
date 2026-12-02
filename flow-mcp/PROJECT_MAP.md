# Flow MCP — mapa del proyecto

Carpeta: `G:\Proyectos\19-ExtensionesChrome\flow-mcp`
Puente: `http://127.0.0.1:8788` (GeneradorFotos, Python)
Chrome: el del usuario, con la extensión del puente y sesión de Flow.

## Qué es

Un servidor MCP (stdio) que envuelve el puente de Flow. No reimplementa la
página: expone lo que el puente ya sabe hacer (estado, ajustes, comandos, clic
real, EVAL) y agrega una capa de orquestación para generar y guardar imágenes.

## Piezas

| Archivo | Rol |
|---|---|
| `client.py` | Cliente HTTP sin dependencias. Base URL, token, `_gate`, `send_box`, `generate`, `capture`, `eval_js`, `dom`. |
| `server.py` | FastMCP con 26 herramientas. Transporte stdio. |
| `cli.py` | La misma API por línea de comandos. |
| `flow.cmd` | Atajo de Windows para `cli.py`. |
| `test_mcp.py` | Prueba de protocolo: lista herramientas y llama `status` y `state` por stdio. |
| `README.md` | Uso y solución de problemas. |

## Flujo

```
OpenCode / CLI
      |
      v
server.py (FastMCP)  ->  client.py  ->  HTTP 8788  ->  bridge.py  ->  extensión  ->  flow.google.com
```

## Endpoints que usa

`GET /health`, `/doctor`, `/log`, `/tasks`, `/result`, `/images`, `/image`
`POST /flow/generate`, `/flow/cmd`, `/flow/state`, `/flow/inspect`,
`/flow/dump`, `/flow/menu`, `/flow/abrir`, `/flow/probe`, `/extension/restart`.

## Decisiones

- **Envolver, no reescribir.** La lógica de la página vive en `extension/flow.js`.
  El MCP solo compone comandos y lee estado.
- **`send_box` en vez de `SUBMIT_BOX`.** La UI nueva tiene un solo composer visible
  (`flow-base-prompt-box`), pero puede haber botones duplicados o fuera del viewport.
  `send_box` busca el botón **dentro del composer visible** con `eval` y devuelve
  coordenadas actuales.
- **`generate` no usa `WAIT_DONE`.** En la UI de agente, `WAIT_DONE` devuelve
  `ok` en 1 s con `vioDetener: true` aunque la generación siga en 43 %. El cliente
  mira `state.generating` y el conteo de URLs hasta que aparece una nueva y la app
  deja de generar.
- **`capture` guarda.** El content script devuelve base64; el cliente lo decodifica,
  lo escribe en `destino` y lo borra del resultado. Así una captura no inunda el
  contexto del agente.
- **Freno propio.** `_gate` replica 30 s entre pedidos y 20 por hora, porque el
  camino de `generate` no pasa por `/flow/generate` y no toca el rate limit del puente.

## Trampas

1. **El `.exe` del puente está congelado.** `GeneradorFotos.exe` es del 2026-10-17 y
   no tiene `/flow/cmd`. Editar `bridge.py` no cambia nada hasta reiniciar con
   `pythonw launcher.py`. El MCP necesita `/flow/cmd`, así que hay que correr el
   puente desde fuente.
2. **La UI de Flow cambió a modo agente.** No hay `Activador de ajustes` ni chip de
   modelo. El panel de la derecha es "Configuración de agentes" y sus radios son
   "Siempre info"/"Nunca info", no la proporción. La proporción y el modelo se piden
   en el prompt ("horizontal 16:9", "Use Nano Banana Pro").
3. **El botón de enviar puede estar fuera del viewport o duplicado.** `send_box`
   resuelve el composer visible; si no, hay que scrollear el contenedor del chat.
4. **`EVAL` pide token.** `client.token()` lee `data/token.txt` o `FLOW_TOKEN`.
5. **El módulo del MCP queda en memoria.** Si se edita `client.py`, el servidor
   stdio que ya está corriendo no lo recarga hasta que OpenCode lo reinicie. La CLI
   y los scripts sí toman el código nuevo.

## Evidencia (2026-12-02)

- `python test_mcp.py`: 26 herramientas, `status` y `state` OK por stdio.
- `flow.generate` con la foto 03: imagen de 1376x768, guardada en
  `fuente-video/figuras/03-contrapicado.webp`.
- OpenCode cargó el servidor en caliente al agregar la entrada en `opencode.jsonc`.
