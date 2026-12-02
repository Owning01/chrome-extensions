# Flow MCP — bitácora

## 2026-12-02 — Nace el MCP de Flow

- **Pedido:** convertir toda la página de `flow.google.com` en un MCP fácil de usar,
  con acceso a configuraciones y a cualquier parte de la UI; dejar asentado el cambio
  y seguir con el manual de Producción de Video.
- **Qué se hizo:** `flow-mcp/` con `client.py` (HTTP al puente), `server.py`
  (FastMCP, 26 herramientas), `cli.py` + `flow.cmd`, `test_mcp.py`, README, mapa y
  esta bitácora. Registro en `opencode.jsonc` como servidor `flow`.
- **Herramientas:** status, state, inspect, dump, menu, open, settings, set_model,
  set_aspect, write, submit, clear, focus, generate, wait, result, tasks, images,
  image, capture, click, eval, dom, command, log, restart.
- **Evidencia:** `test_mcp.py` lista 26 herramientas y `status`/`state` responden
  por stdio. `flow.generate` generó la foto 03 y la dejó en
  `fuente-video/figuras/03-contrapicado.webp` (1376x768).
- **Cambio de infraestructura:** se detuvo `GeneradorFotos.exe` (binario del
  2026-10-17, sin `/flow/cmd`) y se arrancó el puente desde fuente con
  `pythonw launcher.py --data ... --profile ... --downloads ...`. Sin eso, el MCP
  no podía mandar comandos ni leer estado.
- **Trampa 1:** el `.exe` congelado no se actualiza al editar `bridge.py`. Hay que
  reiniciar desde `launcher.py` o recompilar.
- **Trampa 2:** la UI nueva de Flow es un chat de agente. No tiene el panel de ajustes
  viejo; buscar `Activador de ajustes` falla. El modelo y la proporción se piden en
  el prompt. El botón de enviar está dentro de `flow-base-prompt-box` y puede quedar
  fuera del viewport o duplicado.
- **Trampa 3:** `WAIT_DONE` devuelve `ok` con `vioDetener: true` en 1 s aunque la
  generación siga. La espera real se hace con `state.generating` + conteo de URLs.
- **Trampa 4:** `CAPTURE_IMAGES` devuelve base64. `client.capture` lo guarda en
  disco y lo quita del resultado; si no, inunda el contexto.
- **Pendiente:** `settings/set_model/set_aspect` siguen apuntando al panel viejo;
  en la UI de agente devuelven error. Funcionan `generate(aspect=...)` y `eval`.
  Si se quiere un cambio de modelo real, hay que descubrir el control del agente.
- **Pendiente 2:** recompilar `GeneradorFotos.exe` o cambiar el arranque automático
  para que use `launcher.py`; hoy el acceso directo sigue apuntando al exe viejo.
