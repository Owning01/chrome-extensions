"""Cliente HTTP del puente GeneradorFotos (Flow). Sin dependencias externas.

El puente vive en http://127.0.0.1:8788 y habla con la extensión de Chrome.
Este módulo no sabe de MCP: lo usan el servidor y la CLI.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

BASE = os.environ.get("FLOW_BRIDGE_URL", "http://127.0.0.1:8788").rstrip("/")
BRIDGE_DIR = Path(os.environ.get(
    "FLOW_BRIDGE_DIR",
    r"G:\Proyectos\19-ExtensionesChrome\generador-fotos",
))
TOKEN_FILE = Path(os.environ.get("FLOW_TOKEN_FILE", str(BRIDGE_DIR / "data" / "token.txt")))


def token() -> str:
    """Token de control del puente (EVAL y reinicio de la extensión)."""
    directo = os.environ.get("FLOW_TOKEN", "").strip()
    if directo:
        return directo
    try:
        return TOKEN_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def _request(method: str, path: str, data: dict | None = None, timeout: float = 30.0,
             headers: dict | None = None) -> dict:
    url = BASE + path
    cuerpo = None
    cabeceras = {"Accept": "application/json"}
    if data is not None:
        cuerpo = json.dumps(data, ensure_ascii=False).encode("utf-8")
        cabeceras["Content-Type"] = "application/json"
    if headers:
        cabeceras.update(headers)
    req = urllib.request.Request(url, data=cuerpo, headers=cabeceras, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            crudo = resp.read()
            try:
                doc = json.loads(crudo.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                return {"ok": False, "error": "respuesta no JSON del puente", "raw": crudo[:500].decode("utf-8", "replace")}
            if isinstance(doc, dict):
                doc.setdefault("http", resp.status)
                return doc
            return {"ok": True, "data": doc, "http": resp.status}
    except urllib.error.HTTPError as exc:
        crudo = exc.read()
        try:
            doc = json.loads(crudo.decode("utf-8"))
        except Exception:
            doc = {"ok": False, "error": crudo[:500].decode("utf-8", "replace")}
        if not isinstance(doc, dict):
            doc = {"ok": False, "error": str(doc)}
        doc["http"] = exc.code
        return doc
    except urllib.error.URLError as exc:
        return {"ok": False, "error": "el puente no responde en " + BASE + ": " + str(exc.reason)}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def get(path: str, timeout: float = 20.0) -> dict:
    return _request("GET", path, timeout=timeout)


def post(path: str, data: dict | None = None, timeout: float = 30.0,
         headers: dict | None = None) -> dict:
    return _request("POST", path, data or {}, timeout=timeout, headers=headers)


def health() -> dict:
    return get("/health", timeout=6)


def doctor() -> dict:
    return get("/doctor", timeout=10)


def status() -> dict:
    """Salud, doctor y log reciente en un solo documento."""
    h = health()
    d = doctor()
    return {
        "ok": bool(h.get("ok")) and bool(d.get("ok")),
        "bridge": BASE,
        "health": h,
        "doctor": d,
        "log": (get("/log?n=25", timeout=6).get("lines") or []),
    }


def wait_result(tid: str, timeout: float = 180.0) -> dict:
    """Espera el resultado de una tarea. El puente hace long-poll de 30 s."""
    if not tid:
        return {"ok": False, "error": "falta el id de la tarea"}
    fin = time.time() + max(0.0, timeout)
    ultimo = {"ok": False, "error": "sin resultado"}
    while True:
        restante = max(0.0, fin - time.time())
        espera = min(30.0, restante)
        doc = get("/result?id=" + urllib.parse.quote(tid) + "&wait=" + str(int(espera)), timeout=45)
        if "finished" in doc or doc.get("ok"):
            return doc
        ultimo = doc
        if restante <= 0:
            return {"ok": False, "error": "timeout esperando " + tid, "id": tid, "last": ultimo}
        time.sleep(0.4)


def result(tid: str, wait: float = 0.0) -> dict:
    return get("/result?id=" + urllib.parse.quote(tid) + "&wait=" + str(int(max(0, wait))), timeout=45)


def tasks() -> dict:
    return get("/tasks")


def images() -> dict:
    return get("/images")


def image(iid: str) -> dict:
    doc = get("/images")
    items = doc.get("images") or []
    for item in reversed(items):
        if item.get("id") == iid or item.get("name") == iid:
            ruta = Path(item.get("file", ""))
            existe = ruta.is_file()
            salida = dict(item)
            salida["exists"] = existe
            salida["size"] = ruta.stat().st_size if existe else None
            salida["path"] = str(ruta)
            return {"ok": existe, "image": salida, "error": None if existe else "el archivo no existe en disco"}
    return {"ok": False, "error": "imagen no encontrada: " + iid}


def log(n: int = 80) -> dict:
    return get("/log?n=" + str(max(1, min(400, int(n)))))


def cmd(kind: str, wait: float = 30.0, **params) -> dict:
    cuerpo = {"kind": kind}
    cuerpo.update(params)
    if kind == "EVAL":
        cuerpo["token"] = token()
    doc = post("/flow/cmd", cuerpo, timeout=40)
    if not doc.get("ok") or not wait:
        return doc
    return wait_result(doc.get("id", ""), timeout=wait)


def state(wait: float = 25.0) -> dict:
    doc = post("/flow/state", {}, timeout=30)
    if not doc.get("ok"):
        return doc
    return wait_result(doc.get("id", ""), timeout=wait)


def inspect(wait: float = 25.0) -> dict:
    doc = post("/flow/inspect", {}, timeout=30)
    if not doc.get("ok"):
        return doc
    return wait_result(doc.get("id", ""), timeout=wait)


def probe(text: str = "SONDEO-1234", forzar: bool = False, wait: float = 60.0) -> dict:
    doc = post("/flow/probe", {"text": text, "forzar": forzar}, timeout=30)
    if not doc.get("ok"):
        return doc
    return wait_result(doc.get("id", ""), timeout=wait)


def dump(wait: float = 30.0) -> dict:
    doc = post("/flow/dump", {}, timeout=30)
    if not doc.get("ok"):
        return doc
    return wait_result(doc.get("id", ""), timeout=wait)


def menu(wait: float = 30.0) -> dict:
    doc = post("/flow/menu", {}, timeout=30)
    if not doc.get("ok"):
        return doc
    return wait_result(doc.get("id", ""), timeout=wait)


def open_url(url: str, wait: float = 20.0) -> dict:
    if not url:
        return cmd("ENSURE_PROJECT", wait=wait)
    doc = post("/flow/abrir", {"url": url}, timeout=30)
    if not doc.get("ok"):
        return doc
    return wait_result(doc.get("id", ""), timeout=wait)


def settings(model: str = "", aspect: str = "", wait: float = 60.0) -> dict:
    """Aplica modelo y/o proporción y devuelve el ajuste más el estado real."""
    doc = cmd("AJUSTES", wait=wait, modelo=model or None, aspecto=aspect or None)
    vivo = state(wait=20)
    return {"ok": bool(doc.get("ok")), "ajuste": doc, "estado": vivo.get("state"), "estado_error": vivo.get("error")}


def set_model(name: str, wait: float = 60.0) -> dict:
    return cmd("SET_MODEL", wait=wait, name=name)


def set_aspect(ratio: str, wait: float = 60.0) -> dict:
    return cmd("SET_ASPECT", wait=wait, ratio=ratio)


def write(text: str, wait: float = 15.0) -> dict:
    return cmd("ESCRIBIR", wait=wait, texto=text)


def submit(wait: float = 20.0) -> dict:
    return cmd("SUBMIT_BOX", wait=wait)


def clear(wait: float = 15.0) -> dict:
    return cmd("CLEAR_PROMPT", wait=wait)


def focus(wait: float = 15.0) -> dict:
    return cmd("FOCUS_COMPOSER", wait=wait)


def _guardar_base64(b64: str, mime: str, destino: Path) -> Path:
    crudo = base64.b64decode(b64)
    ext = {"image/webp": ".webp", "image/png": ".png",
           "image/jpeg": ".jpg", "image/jpg": ".jpg"}.get(mime, ".webp")
    nombre = "flow_" + time.strftime("%Y%m%d_%H%M%S") + "_" + hashlib.sha1(crudo).hexdigest()[:8] + ext
    destino.mkdir(parents=True, exist_ok=True)
    ruta = destino / nombre
    ruta.write_bytes(crudo)
    return ruta


def capture(limit: int = 4, quality: str = "2k", nuevas: list | None = None,
            destino: str = "", wait: float = 90.0) -> dict:
    """Captura imágenes de la página y las guarda. Nunca devuelve base64."""
    params = {"max": int(limit), "calidad": quality}
    if nuevas is not None:
        params["nuevas"] = nuevas
    doc = cmd("CAPTURE_IMAGES", wait=wait, **params)
    salida = doc.get("salida") or {}
    if isinstance(salida, dict) and salida.get("images") is not None:
        carpeta = Path(destino) if destino else (BRIDGE_DIR / "data" / "images")
        guardadas = []
        for img in salida.get("images") or []:
            meta = {k: v for k, v in img.items() if k not in ("base64", "data")}
            b64 = img.get("base64")
            if b64:
                try:
                    ruta = _guardar_base64(b64, img.get("mime", "image/webp"), carpeta)
                    meta["file"] = str(ruta)
                    meta["name"] = ruta.name
                    meta["bytes"] = ruta.stat().st_size
                except Exception as exc:
                    meta["error"] = str(exc)
            guardadas.append(meta)
        salida = dict(salida)
        salida["images"] = guardadas
        doc["salida"] = salida
    return doc


def wait_done(timeout_ms: int = 180000, images_before: int = 0, wait: float = 200.0) -> dict:
    return cmd("WAIT_DONE", wait=wait, timeoutMs=int(timeout_ms), imagenesAntes=int(images_before))


def click(x: int, y: int, wait: float = 20.0) -> dict:
    doc = post("/flow/cmd", {"kind": "CLICK", "x": int(x), "y": int(y)}, timeout=30)
    if not doc.get("ok"):
        return doc
    return wait_result(doc.get("id", ""), timeout=wait)


def eval_js(code: str, wait: float = 30.0) -> dict:
    doc = post("/flow/cmd", {"kind": "EVAL", "codigo": code}, timeout=40,
               headers={"X-Token": token()})
    if not doc.get("ok"):
        return doc
    return wait_result(doc.get("id", ""), timeout=wait)


def dom(selector: str, limit: int = 20, wait: float = 30.0) -> dict:
    js = ("(() => { const s = " + json.dumps(selector) + "; const max = " + str(int(limit)) + ";"
          " return [...document.querySelectorAll(s)].slice(0, max).map((e) => {"
          " const r = e.getBoundingClientRect();"
          " return { tag: e.tagName.toLowerCase(),"
          " text: (e.innerText || e.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 400),"
          " aria: e.getAttribute('aria-label') || '',"
          " role: e.getAttribute('role') || '',"
          " cls: typeof e.className === 'string' ? e.className.slice(0, 120) : '',"
          " rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } };"
          " }); })()")
    return eval_js(js, wait=wait)


def generate_bridge(prompt: str, model: str = "", aspect: str = "", quality: str = "2k",
                    wait_seconds: int = 240, image: str = "", images: list | None = None,
                    aspect_in_prompt: bool = True, no_panel: bool = False,
                    wait: bool = True) -> dict:
    """Camino viejo: una sola tarea del puente. Sirve para editar una imagen."""
    cuerpo = {
        "prompt": prompt,
        "wait_seconds": max(120, int(wait_seconds)),
        "want_images": True,
        "max_images": 4,
        "quality": quality,
        "aspecto_en_prompt": bool(aspect_in_prompt),
        "no_panel": bool(no_panel),
    }
    if model:
        cuerpo["model"] = model
    if aspect:
        cuerpo["aspect"] = aspect
    if image:
        cuerpo["image"] = image
    if images:
        cuerpo["images"] = images
    doc = post("/flow/generate", cuerpo, timeout=40)
    if not doc.get("ok") or not wait:
        return doc
    return wait_result(doc.get("id", ""), timeout=max(120, int(wait_seconds)) + 60)


def _gate(segundos_entre: float = 30.0, tope_hora: int = 20) -> dict:
    """Mismo freno que el puente: 30 s entre pedidos y 20 por hora.

    Los dos valores se pueden subir por entorno (FLOW_SEGUNDOS_ENTRE,
    FLOW_TOPE_HORA) para una tanda puntual; el freno del puente no cambia.
    """
    segundos_entre = float(os.environ.get("FLOW_SEGUNDOS_ENTRE", segundos_entre))
    tope_hora = int(os.environ.get("FLOW_TOPE_HORA", tope_hora))
    marca = BRIDGE_DIR / "data" / "mcp_generaciones.json"
    try:
        marcas = json.loads(marca.read_text(encoding="utf-8"))
    except Exception:
        marcas = []
    ahora = time.time()
    marcas = [t for t in marcas if isinstance(t, (int, float)) and ahora - t < 3600]
    if len(marcas) >= tope_hora:
        return {"ok": False, "error": "limite de " + str(tope_hora) + " generaciones por hora"}
    if marcas:
        falta = segundos_entre - (ahora - max(marcas))
        if falta > 0:
            time.sleep(falta)
    marcas.append(time.time())
    try:
        marca.parent.mkdir(parents=True, exist_ok=True)
        marca.write_text(json.dumps(marcas[-40:]), encoding="utf-8")
    except OSError:
        pass
    return {"ok": True}


def _slug_aspecto(aspect: str) -> str:
    if aspect == "9:16":
        return "Vertical 9:16 composition. "
    if aspect == "1:1":
        return "Square 1:1 composition. "
    if aspect == "4:3":
        return "4:3 composition. "
    if aspect == "3:4":
        return "Vertical 3:4 composition. "
    if aspect == "16:9":
        return "Horizontal 16:9 composition. "
    return ""


def send_box(wait: float = 20.0) -> dict:
    """Coordenadas del botón de enviar que pertenece al composer visible."""
    js = """(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 40 && r.height > 20 && r.bottom > 0 && r.top < innerHeight; };
  const cajas = [...document.querySelectorAll('flow-base-prompt-box, flow-prompt-box')].filter(vis);
  if (!cajas.length) return { ok: false, error: 'sin composer visible' };
  const b = cajas[cajas.length - 1];
  const send = [...b.querySelectorAll('button,[role="button"]')].find((x) => /iniciar generaci|generar|enviar|send|submit/i.test((x.getAttribute('aria-label') || '') + ' ' + (x.textContent || '')));
  if (!send) return { ok: false, error: 'sin boton de enviar en el composer' };
  const r = send.getBoundingClientRect();
  const cr = b.getBoundingClientRect();
  return { ok: true, box: { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }, composer: { x: Math.round(cr.x), y: Math.round(cr.y), w: Math.round(cr.width), h: Math.round(cr.height) }, visible: r.top >= 0 && r.bottom <= innerHeight };
})()"""
    doc = eval_js(js, wait=wait)
    return doc.get("salida") or {}


def _base_url(url: str) -> str:
    """Identidad de la imagen, sin sufijo de tamaño ni de sesion.

    La misma foto aparece como =s1600 en state y =s2048 en la captura, con o
    sin authuser: se compara solo el id de /asb/.
    """
    m = re.search(r"/asb/([A-Za-z0-9_\-]+)", url or "")
    return m.group(1) if m else (url or "").split("=s")[0]


def settle(max_wait: float = 75.0) -> dict:
    """Espera a que la pagina quede quieta: sin generar y con el mismo conteo.

    Sin esto, la imagen del pedido anterior llega tarde, entra como "nueva" en
    el pedido siguiente y cada archivo termina guardando la escena anterior.
    """
    fin = time.time() + max_wait
    st: dict = {}
    previo = -1
    iguales = 0
    while time.time() < fin:
        st = state(wait=15).get("state") or {}
        n = len(st.get("urls") or [])
        if not st.get("generating") and n == previo and n:
            iguales += 1
            if iguales >= 3:
                return st
        else:
            iguales = 0
        previo = n
        time.sleep(3)
    return st


def generate(prompt: str, model: str = "", aspect: str = "", quality: str = "2k",
             wait_seconds: int = 240, image: str = "", images: list | None = None,
             aspect_in_prompt: bool = True, no_panel: bool = False,
             wait: bool = True, destino: str = "") -> dict:
    """Genera en la UI actual: escribe, hace clic real en enviar, espera y captura.

    La UI de agente de Flow no tiene el panel de ajustes viejo. Este camino usa
    el boton real de enviar y despues guarda las imagenes nuevas en disco.
    Si viene image, delega en el camino viejo para adjuntar la referencia.
    """
    if image or images:
        return generate_bridge(prompt, model=model, aspect=aspect, quality=quality,
                               wait_seconds=wait_seconds, image=image, images=images,
                               aspect_in_prompt=aspect_in_prompt, no_panel=no_panel, wait=wait)
    if not wait:
        return {"ok": False, "error": "generate sin espera no esta soportado; usa wait=true"}

    gate = _gate()
    if not gate.get("ok"):
        return gate

    st = settle()
    urls_antes = list(st.get("urls") or [])
    imagenes_antes = len(urls_antes)
    if not imagenes_antes:
        return {"ok": False, "error": "la pagina no tiene imagenes; abri un proyecto en Flow"}

    texto = prompt.strip()
    if model and "nano banana" not in texto.lower():
        texto += " Use " + model + "."
    if aspect and aspect_in_prompt:
        texto = _slug_aspecto(aspect) + texto

    clear(wait=15)
    escrito = write(texto, wait=20)
    if not (escrito.get("salida") or {}).get("ok", True):
        return {"ok": False, "error": "no pude escribir el prompt", "detalle": escrito}
    vivo = (state(wait=15).get("state") or {}).get("composerText") or ""
    if texto[:40] and texto[:40] not in vivo:
        clear(wait=15)
        write(texto, wait=20)

    sb = send_box()
    box = sb.get("box")
    if not box:
        eval_js("window.scrollTo(0, document.body.scrollHeight); 'ok'", wait=15)
        time.sleep(1)
        sb = send_box()
        box = sb.get("box")
    if not box:
        caja = cmd("SUBMIT_BOX", wait=20)
        box = (caja.get("salida") or {}).get("box")
    if not box:
        return {"ok": False, "error": "no encontre el boton de enviar", "detalle": sb}

    clic = click(int(box.get("x", 0)), int(box.get("y", 0)), wait=20)
    if not clic.get("ok"):
        return {"ok": False, "error": "el clic real no llego", "detalle": clic}

    # La UI nueva tarda y WAIT_DONE confunde "empezo" con "termino": se mira el
    # estado real hasta que haya URLs nuevas y la app deje de generar.
    fin = time.time() + max(120, int(wait_seconds))
    vivo = {}
    while time.time() < fin:
        vivo = state(wait=10).get("state") or {}
        urls = vivo.get("urls") or []
        if len(urls) > imagenes_antes and not vivo.get("generating"):
            break
        time.sleep(4)
    else:
        return {"ok": False, "error": "Flow no termino la generacion", "estado": vivo}

    # La pagina tiene que quedar quieta antes de capturar: si no, se guarda la
    # imagen del pedido anterior, que llego tarde.
    quieto = settle()
    urls_despues = list(quieto.get("urls") or [])
    viejas = {_base_url(u) for u in urls_antes}
    nuevas = [u for u in urls_despues if _base_url(u) not in viejas]
    if not nuevas:
        return {"ok": False, "error": "termino pero no aparecio una imagen nueva",
                "estado": quieto}

    cap = capture(limit=6, quality=quality, nuevas=urls_antes, destino=destino, wait=120)
    imgs = ((cap.get("salida") or {}).get("images") or [])
    objetivo = {_base_url(u) for u in nuevas}
    imgs = [im for im in imgs if _base_url(im.get("url", "")) in objetivo]
    if not imgs:
        # El filtro de nuevas del content script compara la URL completa, que
        # cambia de tamano y de authuser. Si no coincide, se baja todo y se
        # filtra aca por id.
        cap = capture(limit=8, quality=quality, destino=destino, wait=150)
        imgs = [im for im in ((cap.get("salida") or {}).get("images") or [])
                if _base_url(im.get("url", "")) in objetivo]
    usado = quieto.get("ultimoLote") or {}
    if not imgs:
        return {"ok": False, "error": "la imagen nueva no se pudo bajar",
                "nuevas": nuevas[:2], "detalle": cap, "usado": usado}
    return {"ok": True, "images": imgs, "usado": usado, "prompt": texto,
            "nuevas": len(nuevas), "estado": quieto}


def restart() -> dict:
    return post("/extension/restart", {}, timeout=330, headers={"X-Token": token()})


def pretty(doc) -> str:
    return json.dumps(doc, ensure_ascii=False, indent=2)
