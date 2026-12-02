# Flow MCP

Servidor MCP local que expone **Google Flow** (`flow.google.com`) como herramientas.
No usa API key: maneja el Chrome real del usuario a través del puente
`GeneradorFotos` (`http://127.0.0.1:8788`).

Son **26 herramientas**: estado, ajustes, prompt, generación, imágenes, clic real,
JavaScript, captura y comandos del content script.

## Requisitos

- Python 3.11 con el paquete `mcp` instalado. En esta máquina:
  `G:\Dev\toolchains\python\3.11\python.exe`.
- El puente `GeneradorFotos` corriendo **desde el código fuente** (`launcher.py`),
  no el `.exe` viejo. El binario del 2026-10-17 no tiene `/flow/cmd` ni
  `/flow/inspect`; solo `/flow/state`, `/flow/dump`, `/flow/menu` y
  `/flow/generate`.
- Chrome abierto con la extensión del puente y la sesión de Flow iniciada.

## Registro en OpenCode

El servidor ya está en `C:\Users\perca\.config\opencode\opencode.jsonc`:

```jsonc
"flow": {
  "type": "local",
  "command": [
    "G:\\Dev\\toolchains\\python\\3.11\\python.exe",
    "G:\\Proyectos\\19-ExtensionesChrome\\flow-mcp\\server.py"
  ],
  "environment": {
    "PYTHONUNBUFFERED": "1",
    "FLOW_BRIDGE_URL": "http://127.0.0.1:8788"
  }
}
```

En OpenCode las herramientas aparecen como `flow.status`, `flow.generate`, etc.
Si no aparecen, reiniciar OpenCode.

## Herramientas

| Herramienta | Qué hace |
|---|---|
| `status` | Puente, extensión, pendientes, imágenes, problemas y últimos logs. |
| `state` | Estado vivo de Flow: URL, proyecto, modelo, proporción, chip, botones, avisos e imágenes. |
| `inspect` | Inspección detallada del DOM: controles, textos y estructura. |
| `dump` | Enlaces, parámetros, toolbar y HTML (recortado a `max_chars`). |
| `menu` | Abre el menú de parámetros y devuelve las opciones reales. |
| `open` | Abre una URL de `flow.google.com` o entra/crea un proyecto. |
| `settings` | Cambia modelo y/o proporción. Devuelve lo aplicado y el estado real. |
| `set_model` | Elige Nano Banana Pro, 2.1 o 2 Lite. |
| `set_aspect` | Elige 16:9, 4:3, 1:1, 3:4 o 9:16. |
| `write` | Escribe un prompt sin enviarlo. |
| `submit` | Envía el composer con Enter real por CDP. |
| `clear` / `focus` | Vacía el composer / le da foco. |
| `generate` | Escribe, hace clic real en enviar, espera y guarda las imágenes nuevas. |
| `wait` / `result` | Espera o consulta una tarea por id. |
| `tasks` / `images` / `image` | Tareas pendientes e imágenes guardadas. |
| `capture` | Captura imágenes de la página y las guarda; nunca devuelve base64. |
| `click` | Clic real por CDP en coordenadas de la página. |
| `eval` | JavaScript arbitrario en `flow.google.com` (pide token). |
| `dom` | Elementos por selector CSS con texto, aria, role y rectángulo. |
| `command` | Comando genérico al content script (AJUSTES, SET_MODEL, SUBMIT_BOX, ...). |
| `log` / `restart` | Log del puente / reinicia el service worker de la extensión. |

## Ejemplos

```python
# Estado y proyecto
flow.status()
flow.open()                    # entra o crea un proyecto
flow.state()

# Generar una foto 16:9 y dejarla en una carpeta
flow.generate(
    prompt="Cinematic still, a lone figure on a beach at dawn, 35mm",
    aspect="16:9",
    quality="2k",
    destino=r"G:\Proyectos\06-Manuales\fuente-video\figuras",
)

# Tocar la UI
flow.dom("button", limit=10)
flow.click(x=2686, y=1312)
flow.eval("document.title")
```

## CLI (sin cliente MCP)

```powershell
python cli.py status
python cli.py state
python cli.py generate "un faro al atardecer" --aspect 16:9 --quality 2k
python cli.py dom "button" --limit 10
python cli.py eval "document.title"
```

`flow.cmd status` hace lo mismo desde cualquier carpeta.

## Límites y seguridad

- **Una generación a la vez.** El cliente espera 30 s entre pedidos y corta a las
  20 por hora. El puente aplica el mismo freno.
- Las imágenes se guardan en `data/images` del puente o en `destino`.
- `eval` y `restart` piden el token de `data/token.txt`. No se expone en la UI.
- `open` solo acepta URLs de `flow.google.com`.
- No se resuelven captchas ni 2FA. Si Flow los pide, hay que hacerlo a mano.

## Problemas

| Síntoma | Causa | Arreglo |
|---|---|---|
| `ruta desconocida` en `/flow/cmd` | Corriendo el `.exe` viejo. | Parar el exe y arrancar `pythonw launcher.py --data ... --profile ...`. |
| `status` dice `extension_connected: false` | Chrome cerrado o extensión dormida. | Abrir Chrome; el puente lo abre solo al primer pedido. |
| `generate` termina en 1 s sin imagen | El botón de enviar consultado no era el del composer visible. | Usar `send_box` (ya integrado) o `state` para ver `generating`. |
| `capture` devuelve mucho texto | Versión vieja que no guardaba base64. | Actualizar `client.py`; `capture` guarda y devuelve rutas. |
| `settings` no encuentra el panel | La UI de agente no tiene el panel viejo. | El modelo y la proporción se piden en el prompt; usar `generate(aspect=...)». |
