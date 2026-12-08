"""Servidor MCP de Google Flow.

Expone el puente GeneradorFotos (http://127.0.0.1:8788) como herramientas:
estado, ajustes, prompt, generación, imágenes, clic real, JavaScript y más.

Transporte: stdio. Se registra en opencode.jsonc como servidor "flow".
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import client  # noqa: E402
from mcp.server.fastmcp import FastMCP  # noqa: E402

mcp = FastMCP(
    "flow",
    instructions=(
        "Control exclusivo de Google Flow (flow.google.com) a través del puente local GeneradorFotos. "
        "Flujo recomendado: 1) llamá `status` para verificar puente y extensión; "
        "2) llamá `generate(prompt, model=..., aspect=..., destino=...)` (abre/crea proyecto solo si falta, "
        "espera hasta 600 s por defecto porque Nano Banana Pro puede tardar >5 min, y guarda la imagen en disco). "
        "Para editar una imagen existente, pasá `image=<id-de-images-o-ruta>`. "
        "Respeta el ritmo: 1 pedido a la vez, 30 s entre pedidos y 20 por hora. "
        "Nota UI agente: model y aspect se envían directo a `generate`; `settings`/`set_model`/`set_aspect` "
        "solo aplican si el panel clásico está presente. Para inspeccionar o tocar el DOM usá `state`, `dom`, `eval` o `click`."
    ),
)


def _recorte(doc: dict, max_chars: int = 20000) -> dict:
    d = doc.get("dump")
    if isinstance(d, dict):
        for clave in ("html", "toolbar"):
            valor = d.get(clave)
            if isinstance(valor, str) and len(valor) > max_chars:
                d[clave] = valor[:max_chars]
                doc["truncated"] = True
    return doc


@mcp.tool(name="status")
def status_tool() -> dict:
    """Estado del puente y de la extensión: conexión, pendientes, imágenes, problemas y pasos."""
    return client.status()


@mcp.tool(name="state")
def state_tool() -> dict:
    """Estado vivo de Flow: URL, proyecto, modelo, proporción, chip, botones, overlays e imágenes."""
    return client.state()


@mcp.tool(name="inspect")
def inspect_tool() -> dict:
    """Inspección detallada del DOM de Flow: controles, textos, estructura y estado."""
    return client.inspect()


@mcp.tool(name="dump")
def dump_tool(max_chars: int = 20000) -> dict:
    """Vuelca la página de Flow: enlaces, parámetros, toolbar y HTML. Se recorta a max_chars."""
    return _recorte(client.dump(), max_chars=max_chars)


@mcp.tool(name="menu")
def menu_tool() -> dict:
    """Abre el menú de parámetros del composer y devuelve las opciones reales que aparecen."""
    return client.menu()


@mcp.tool(name="open")
def open_tool(url: str = "") -> dict:
    """Abre una URL de flow.google.com. Sin URL, entra a un proyecto o crea uno si no hay."""
    return client.open_url(url)


@mcp.tool(name="settings")
def settings_tool(model: str = "", aspect: str = "") -> dict:
    """Cambia el modelo y/o la proporción. Devuelve lo aplicado y lo que el chip dice de verdad."""
    return client.settings(model=model, aspect=aspect)


@mcp.tool(name="set_model")
def set_model_tool(name: str) -> dict:
    """Elige la familia de modelo: 'Nano Banana Pro', 'Nano Banana 2.1' o 'Nano Banana 2 Lite'."""
    return client.set_model(name)


@mcp.tool(name="set_aspect")
def set_aspect_tool(ratio: str) -> dict:
    """Elige la proporción: '16:9', '4:3', '1:1', '3:4' o '9:16'."""
    return client.set_aspect(ratio)


@mcp.tool(name="write")
def write_tool(text: str) -> dict:
    """Escribe un prompt en el composer sin enviarlo."""
    return client.write(text)


@mcp.tool(name="submit")
def submit_tool() -> dict:
    """Envía el prompt del composer con Enter real por CDP. No genera si la caja está vacía."""
    return client.submit()


@mcp.tool(name="clear")
def clear_tool() -> dict:
    """Vacía el composer de Flow."""
    return client.clear()


@mcp.tool(name="focus")
def focus_tool() -> dict:
    """Pone el foco en el composer de Flow."""
    return client.focus()


@mcp.tool(name="generate")
def generate_tool(
    prompt: str,
    model: str = "Nano Banana 3",
    aspect: str = "",
    quality: str = "2k",
    wait_seconds: int = 600,
    image: str = "",
    images: list[str] | None = None,
    aspect_in_prompt: bool = True,
    no_panel: bool = False,
    wait: bool = True,
    destino: str = "",
    auto_open: bool = True,
) -> dict:
    """Genera o edita una imagen en Google Flow y la guarda en disco.

    prompt: qué generar o qué cambio aplicar (si se pasa `image`, indicá qué conservar).
    model: 'Nano Banana 3' (o '3', default de la cuenta Pro), 'Nano Banana 2.1' ('2.1'), 'Nano Banana 2 Lite' ('lite').
    aspect: '16:9', '4:3', '1:1', '3:4', '9:16' (también acepta 'horizontal', 'vertical', 'cuadrado').
    quality: '1k' o '2k' (por defecto '2k').
    wait_seconds: tiempo máximo de espera (default 600 s; Nano Banana Pro suele tardar 300-700 s).
    image: id de `images`, nombre o ruta en carpeta permitida para editar como ingrediente.
    destino: ruta de carpeta o ruta exacta de archivo (.png, .webp, .jpg) donde guardar la imagen.
    auto_open: si no hay pestaña/proyecto de Flow abierto, lo abre o crea automáticamente.
    """
    return client.generate(
        prompt=prompt,
        model=model,
        aspect=aspect,
        quality=quality,
        wait_seconds=wait_seconds,
        image=image,
        images=images,
        aspect_in_prompt=aspect_in_prompt,
        no_panel=no_panel,
        wait=wait,
        destino=destino,
        auto_open=auto_open,
    )


@mcp.tool(name="wait")
def wait_tool(id: str, wait_seconds: int = 180) -> dict:
    """Espera el resultado de una tarea por id (como máximo wait_seconds)."""
    return client.wait_result(id, timeout=wait_seconds)


@mcp.tool(name="result")
def result_tool(id: str, wait_seconds: int = 0) -> dict:
    """Devuelve el resultado de una tarea. Con wait_seconds > 0 espera ese tiempo."""
    return client.result(id, wait=wait_seconds)


@mcp.tool(name="tasks")
def tasks_tool() -> dict:
    """Lista las tareas pendientes con su estado y el total de terminadas."""
    return client.tasks()


@mcp.tool(name="images")
def images_tool() -> dict:
    """Lista las imágenes guardadas: id, nombre, ruta, bytes, mime y fecha."""
    return client.images()


@mcp.tool(name="image")
def image_tool(id: str) -> dict:
    """Datos de una imagen guardada por id o nombre, con ruta y tamaño. No devuelve el binario."""
    return client.image(id)


@mcp.tool(name="capture")
def capture_tool(max: int = 4, quality: str = "2k", nuevas: list[str] | None = None,
                 destino: str = "") -> dict:
    """Captura las imágenes que ya están en la página de Flow y las guarda en disco.

    nuevas: URLs que ya existían, para no volver a bajar las viejas.
    destino: carpeta donde guardar; por defecto, data/images del puente.
    """
    return client.capture(limit=max, quality=quality, nuevas=nuevas, destino=destino)


@mcp.tool(name="click")
def click_tool(x: int, y: int) -> dict:
    """Clic real por CDP en coordenadas de la página de Flow. No usa eventos sintéticos."""
    return client.click(x, y)


@mcp.tool(name="eval")
def eval_tool(code: str) -> dict:
    """Ejecuta JavaScript en flow.google.com y devuelve el valor. Sirve para leer o cambiar el DOM.

    Usa el token de control del puente. La expresión se evalúa con awaitPromise y por valor.
    """
    return client.eval_js(code)


@mcp.tool(name="dom")
def dom_tool(selector: str, limit: int = 20) -> dict:
    """Lista los elementos que matchean un selector CSS con texto, aria, role, clases y rectángulo."""
    doc = client.dom(selector, limit=limit)
    salida = doc.get("salida")
    if isinstance(salida, list):
        return {"ok": True, "items": salida, "count": len(salida)}
    return doc


@mcp.tool(name="command")
def command_tool(kind: str, params: dict | None = None, wait_seconds: int = 30) -> dict:
    """Comando genérico al content script de Flow.

    Ejemplos de kind: AJUSTES, SET_MODEL, SET_ASPECT, ENSURE_PROJECT, ESCRIBIR,
    SUBMIT_BOX, CLEAR_PROMPT, WAIT_DONE, CAPTURE_IMAGES, HUELLA. Params va como objeto.
    """
    return client.cmd(kind, wait=wait_seconds, **(params or {}))


@mcp.tool(name="log")
def log_tool(n: int = 80) -> dict:
    """Últimas n líneas del log del puente (máximo 400)."""
    return client.log(n)


@mcp.tool(name="restart")
def restart_tool() -> dict:
    """Reinicia el service worker de la extensión para que tome el código del disco.

    Puede tardar hasta 5 minutos: el puente corta la conexión y espera a que vuelva.
    """
    return client.restart()


if __name__ == "__main__":
    mcp.run()
