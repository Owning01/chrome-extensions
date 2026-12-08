"""Cliente HTTP del puente GeneradorFotos (Flow). Sin dependencias externas.

El puente vive en http://127.0.0.1:8788 y habla con la extensión de Chrome.
Este módulo no sabe de MCP: lo usan el servidor y la CLI.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import re
import shutil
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

VALID_MODELS = {
    "pro": "Nano Banana Pro",
    "nano banana pro": "Nano Banana Pro",
    "2.1": "Nano Banana 2.1",
    "nano banana 2.1": "Nano Banana 2.1",
    "lite": "Nano Banana 2 Lite",
    "2 lite": "Nano Banana 2 Lite",
    "nano banana 2 lite": "Nano Banana 2 Lite",
    "3": "Nano Banana 3",
    "nb3": "Nano Banana 3",
    "nano banana 3": "Nano Banana 3",
}

VALID_ASPECTS = {
    "16:9": "16:9",
    "horizontal": "16:9",
    "landscape": "16:9",
    "9:16": "9:16",
    "vertical": "9:16",
    "portrait": "9:16",
    "1:1": "1:1",
    "cuadrado": "1:1",
    "square": "1:1",
    "4:3": "4:3",
    "3:4": "3:4",
}

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}


def normalize_model(model: str) -> str:
    m = (model or "").strip()
    if not m:
        return ""
    limpio = re.sub(r"^[^\w]+", "", m).strip().lower()
    return VALID_MODELS.get(limpio, m)


def normalize_aspect(aspect: str) -> tuple[str, str | None]:
    a = (aspect or "").strip()
    if not a:
        return "", None
    norm = VALID_ASPECTS.get(a.lower())
    if not norm:
        return "", f"aspecto no soportado: {a!r} (usa 16:9, 4:3, 1:1, 3:4 o 9:16)"
    return norm, None


def normalize_quality(quality: str) -> str:
    q = (quality or "2k").strip().lower()
    return q if q in ("1k", "2k") else "2k"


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
    """Salud, doctor y log reciente en un solo documento (fallo rápido si el puente está caído)."""
    h = health()
    if not h.get("ok"):
        return {
            "ok": False,
            "bridge": BASE,
            "health": h,
            "error": h.get("error") or "el puente no responde",
            "pasos": [
                f"Arrancá el puente desde fuente: pythonw {BRIDGE_DIR / 'launcher.py'}",
                "No uses GeneradorFotos.exe viejo porque no expone /flow/cmd.",
            ],
        }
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


def open_url(url: str = "", wait: float = 25.0) -> dict:
    if not url:
        res = cmd("ENSURE_PROJECT", wait=wait)
        err = str(res.get("error") or (res.get("salida") or {}).get("error") or "").lower()
        if not res.get("ok") and "no hay pestaña" in err:
            abierto = post("/flow/abrir", {"url": "https://flow.google.com/"}, timeout=30)
            if abierto.get("ok"):
                wait_result(abierto.get("id", ""), timeout=20.0)
                time.sleep(2.5)
                return cmd("ENSURE_PROJECT", wait=wait)
        return res
    doc = post("/flow/abrir", {"url": url}, timeout=30)
    if not doc.get("ok"):
        return doc
    return wait_result(doc.get("id", ""), timeout=wait)


def _panel_fallback_note(doc: dict) -> dict:
    err = str(doc.get("error") or (doc.get("salida") or {}).get("error") or "")
    if "ajustes" in err.lower():
        out = dict(doc)
        out["nota"] = (
            "En la UI actual de agente de Flow, el panel clásico de ajustes puede no existir. "
            "Pasá model y aspect directo a generate(model=..., aspect=...)."
        )
        return out
    return doc


def settings(model: str = "", aspect: str = "", wait: float = 60.0) -> dict:
    """Aplica modelo y/o proporción y devuelve el ajuste más el estado real."""
    m = normalize_model(model) if model else ""
    a, err = normalize_aspect(aspect) if aspect else ("", None)
    if err:
        return {"ok": False, "error": err}
    doc = _panel_fallback_note(cmd("AJUSTES", wait=wait, modelo=m or None, aspecto=a or None))
    vivo = state(wait=20)
    return {
        "ok": bool(doc.get("ok")),
        "ajuste": doc,
        "estado": vivo.get("state"),
        "estado_error": vivo.get("error"),
    }


def set_model(name: str, wait: float = 60.0) -> dict:
    return _panel_fallback_note(cmd("SET_MODEL", wait=wait, name=normalize_model(name)))


def set_aspect(ratio: str, wait: float = 60.0) -> dict:
    a, err = normalize_aspect(ratio)
    if err:
        return {"ok": False, "error": err}
    return _panel_fallback_note(cmd("SET_ASPECT", wait=wait, ratio=a))


def write(text: str, wait: float = 15.0) -> dict:
    return cmd("ESCRIBIR", wait=wait, texto=text)


def submit(wait: float = 20.0) -> dict:
    return cmd("SUBMIT_BOX", wait=wait)


def clear(wait: float = 15.0) -> dict:
    return cmd("CLEAR_PROMPT", wait=wait)


def focus(wait: float = 15.0) -> dict:
    return cmd("FOCUS_COMPOSER", wait=wait)


def _convert_image_bytes(crudo: bytes, target_ext: str) -> bytes:
    """Convierte bytes de imagen a la extensión solicitada si PIL está disponible."""
    fmt_map = {".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WEBP", ".bmp": "BMP"}
    fmt = fmt_map.get(target_ext.lower())
    if not fmt:
        return crudo
    try:
        from PIL import Image  # type: ignore
        with Image.open(io.BytesIO(crudo)) as im:
            if fmt in ("JPEG", "BMP") and im.mode in ("RGBA", "LA", "P"):
                im = im.convert("RGB")
            buf = io.BytesIO()
            im.save(buf, format=fmt)
            return buf.getvalue()
    except Exception:
        return crudo


def _guardar_en_destino(crudo: bytes, mime: str, destino: str | Path, indice: int = 0) -> Path:
    """Guarda bytes en destino (acepta tanto carpeta como ruta exacta de archivo)."""
    ext_orig = {"image/webp": ".webp", "image/png": ".png",
                "image/jpeg": ".jpg", "image/jpg": ".jpg"}.get(mime, ".webp")
    default_name = f"flow_{time.strftime('%Y%m%d_%H%M%S')}_{hashlib.sha1(crudo).hexdigest()[:8]}{ext_orig}"

    if not destino:
        carpeta = BRIDGE_DIR / "data" / "images"
        carpeta.mkdir(parents=True, exist_ok=True)
        ruta = carpeta / default_name
        ruta.write_bytes(crudo)
        return ruta

    dest_path = Path(destino)
    if dest_path.suffix.lower() in IMAGE_EXTS and not dest_path.is_dir():
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        if indice > 0:
            ruta = dest_path.with_name(f"{dest_path.stem}_{indice + 1}{dest_path.suffix}")
        else:
            ruta = dest_path
        datos = crudo if dest_path.suffix.lower() == ext_orig else _convert_image_bytes(crudo, dest_path.suffix)
        ruta.write_bytes(datos)
        return ruta

    dest_path.mkdir(parents=True, exist_ok=True)
    ruta = dest_path / default_name
    ruta.write_bytes(crudo)
    return ruta


def _copiar_archivo_a_destino(origen: Path, destino: str, indice: int = 0) -> Path:
    if not destino or not origen.is_file():
        return origen
    dest_path = Path(destino)
    if dest_path.suffix.lower() in IMAGE_EXTS and not dest_path.is_dir():
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        ruta = dest_path if indice == 0 else dest_path.with_name(f"{dest_path.stem}_{indice + 1}{dest_path.suffix}")
        if origen.suffix.lower() == dest_path.suffix.lower():
            shutil.copy2(origen, ruta)
        else:
            ruta.write_bytes(_convert_image_bytes(origen.read_bytes(), dest_path.suffix))
        return ruta
    dest_path.mkdir(parents=True, exist_ok=True)
    ruta = dest_path / origen.name
    shutil.copy2(origen, ruta)
    return ruta


def capture(limit: int = 4, quality: str = "2k", nuevas: list | None = None,
            destino: str = "", wait: float = 90.0) -> dict:
    """Captura imágenes de la página y las guarda. Nunca devuelve base64."""
    params: dict = {"max": int(limit), "calidad": normalize_quality(quality)}
    if nuevas is not None:
        params["nuevas"] = nuevas
    doc = cmd("CAPTURE_IMAGES", wait=wait, **params)
    salida = doc.get("salida") or {}
    if isinstance(salida, dict) and salida.get("images") is not None:
        guardadas = []
        for idx, img in enumerate(salida.get("images") or []):
            meta = {k: v for k, v in img.items() if k not in ("base64", "data")}
            b64 = img.get("base64")
            if b64:
                try:
                    crudo = base64.b64decode(b64)
                    ruta = _guardar_en_destino(crudo, img.get("mime", "image/webp"), destino, indice=idx)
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


def _gate_limits() -> tuple[float, int]:
    segundos_entre = float(os.environ.get("FLOW_SEGUNDOS_ENTRE", "30.0"))
    tope_hora = int(os.environ.get("FLOW_TOPE_HORA", "20"))
    return segundos_entre, tope_hora


def _gate_read() -> list[float]:
    marca = BRIDGE_DIR / "data" / "mcp_generaciones.json"
    try:
        marcas = json.loads(marca.read_text(encoding="utf-8"))
    except Exception:
        marcas = []
    ahora = time.time()
    return [float(t) for t in marcas if isinstance(t, (int, float)) and ahora - float(t) < 3600]


def _gate_check(wait_gap: bool = True) -> dict:
    """Verifica el ritmo (30 s entre pedidos, 20 por hora) sin consumir turno aún."""
    segundos_entre, tope_hora = _gate_limits()
    marcas = _gate_read()
    if len(marcas) >= tope_hora:
        mas_vieja = min(marcas)
        retry = max(1, int(3600 - (time.time() - mas_vieja)) + 1)
        return {"ok": False, "error": f"límite de {tope_hora} generaciones por hora", "retry_after": retry}
    if marcas:
        falta = segundos_entre - (time.time() - max(marcas))
        if falta > 0:
            if not wait_gap:
                return {"ok": False, "error": f"esperá {int(falta) + 1}s entre pedidos", "retry_after": int(falta) + 1}
            time.sleep(falta)
    return {"ok": True}


def _gate_commit() -> None:
    """Registra una generación efectivamente enviada."""
    marca = BRIDGE_DIR / "data" / "mcp_generaciones.json"
    marcas = _gate_read()
    marcas.append(time.time())
    try:
        marca.parent.mkdir(parents=True, exist_ok=True)
        marca.write_text(json.dumps(marcas[-40:]), encoding="utf-8")
    except OSError:
        pass


def _slug_aspecto(aspect: str, prompt: str = "") -> str:
    """Prefijo de proporción solo si el prompt aún no lo expresa."""
    p = (prompt or "").lower()
    if aspect and (aspect in p):
        return ""
    if aspect == "9:16":
        return "" if "vertical" in p else "Vertical 9:16 composition. "
    if aspect == "1:1":
        return "" if ("cuadrad" in p or "square" in p) else "Square 1:1 composition. "
    if aspect == "4:3":
        return "4:3 composition. "
    if aspect == "3:4":
        return "" if "vertical" in p else "Vertical 3:4 composition. "
    if aspect == "16:9":
        return "" if ("horizontal" in p or "landscape" in p) else "Horizontal 16:9 composition. "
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
    """Identidad de la imagen, sin sufijo de tamaño ni de sesión."""
    m = re.search(r"/asb/([A-Za-z0-9_\-]+)", url or "")
    return m.group(1) if m else (url or "").split("=s")[0]


def _proyecto_valido(st_doc: dict) -> bool:
    st = st_doc.get("state") or {}
    url = str(st.get("url") or "")
    return bool(st.get("hasComposer")) or "/project/" in url


def settle(max_wait: float = 30.0, checks: int = 1, interval: float = 1.2) -> dict:
    """Espera a que la página quede quieta sin desperdiciar tiempo innecesario.

    Sale inmediatamente si no hay pestaña de Flow o no hay proyecto abierto.
    Con checks=1 responde en ~0.3-0.5 s cuando Flow ya está listo.
    """
    fin = time.time() + max_wait
    last_doc: dict = {}
    previo = -1
    iguales = 0
    while time.time() < fin:
        last_doc = state(wait=15)
        if not last_doc.get("ok"):
            return {"_error": last_doc.get("error") or "no se pudo leer el estado de Flow", "_doc": last_doc}
        st = last_doc.get("state") or {}
        if not _proyecto_valido(last_doc):
            return {"_error": "no hay un proyecto de Flow abierto", "_state": st}
        if st.get("generating"):
            iguales = 0
            previo = len(st.get("urls") or [])
            time.sleep(interval)
            continue
        n = len(st.get("urls") or [])
        if checks <= 1:
            return st
        if n == previo:
            iguales += 1
            if iguales >= checks:
                return st
        else:
            iguales = 1
        previo = n
        time.sleep(interval)
    return (last_doc.get("state") or {})


def generate_bridge(prompt: str, model: str = "", aspect: str = "", quality: str = "2k",
                    wait_seconds: int = 600, image: str = "", images: list[str] | None = None,
                    aspect_in_prompt: bool = True, no_panel: bool = False,
                    wait: bool = True, destino: str = "") -> dict:
    """Camino del puente (/flow/generate). Usado para editar con imagen de referencia."""
    ref = image or (images[0] if images else "")
    avisos_extra: list[str] = []
    if images and len(images) > 1:
        avisos_extra.append("Flow adjunta un ingrediente por petición en /flow/generate; se usó el primero.")

    gate = _gate_check(wait_gap=True)
    if not gate.get("ok"):
        return gate

    cuerpo: dict = {
        "prompt": prompt,
        "wait_seconds": max(120, int(wait_seconds)),
        "want_images": True,
        "max_images": 4,
        "quality": normalize_quality(quality),
        "aspecto_en_prompt": bool(aspect_in_prompt),
        "no_panel": bool(no_panel),
    }
    if model:
        cuerpo["model"] = normalize_model(model)
    if aspect:
        a, err = normalize_aspect(aspect)
        if err:
            return {"ok": False, "error": err}
        cuerpo["aspect"] = a
    if ref:
        cuerpo["image"] = ref

    doc = post("/flow/generate", cuerpo, timeout=40)
    if not doc.get("ok"):
        return doc
    _gate_commit()
    if not wait:
        return doc

    res = wait_result(doc.get("id", ""), timeout=max(120, int(wait_seconds)) + 60)
    if res.get("ok") and destino and res.get("images"):
        nuevas_imgs = []
        for idx, im in enumerate(res.get("images") or []):
            copia = dict(im)
            f = im.get("file")
            if f:
                try:
                    dest_file = _copiar_archivo_a_destino(Path(f), destino, indice=idx)
                    copia["file"] = str(dest_file)
                    copia["name"] = dest_file.name
                    copia["original_file"] = f
                except Exception as exc:
                    copia["copy_error"] = str(exc)
            nuevas_imgs.append(copia)
        res["images"] = nuevas_imgs
    if avisos_extra:
        res["avisos"] = list(res.get("avisos") or []) + avisos_extra
    return res


def generate(prompt: str, model: str = "", aspect: str = "", quality: str = "2k",
             wait_seconds: int = 600, image: str = "", images: list[str] | None = None,
             aspect_in_prompt: bool = True, no_panel: bool = False,
             wait: bool = True, destino: str = "", auto_open: bool = True) -> dict:
    """Genera en la UI actual de Flow: asegura proyecto, escribe, envía por CDP y guarda."""
    prompt_limpio = (prompt or "").strip()
    if not prompt_limpio:
        return {"ok": False, "error": "falta 'prompt'"}

    # Nano Banana 3 es el default de la cuenta Pro desde 2026-12: si no piden
    # otro modelo, se pide ese (el agente lo lee del prompt y lo confirma).
    norm_model = normalize_model(model) or "Nano Banana 3"
    norm_aspect, aspect_err = normalize_aspect(aspect)
    if aspect_err:
        return {"ok": False, "error": aspect_err}
    norm_quality = normalize_quality(quality)

    if image or images:
        return generate_bridge(
            prompt_limpio, model=norm_model, aspect=norm_aspect, quality=norm_quality,
            wait_seconds=wait_seconds, image=image, images=images,
            aspect_in_prompt=aspect_in_prompt, no_panel=no_panel, wait=wait, destino=destino,
        )
    if not wait:
        return {"ok": False, "error": "generate sin espera no está soportado; usá wait=true"}

    gate = _gate_check(wait_gap=True)
    if not gate.get("ok"):
        return gate

    st = settle()
    if st.get("_error") and auto_open:
        opened = open_url("", wait=25.0)
        if opened.get("ok"):
            time.sleep(1.5)
            st = settle()
    if st.get("_error"):
        return {"ok": False, "error": st["_error"], "detalle": st.get("_doc") or st.get("_state")}

    urls_antes = list(st.get("urls") or [])
    imagenes_antes = len(urls_antes)

    texto = prompt_limpio
    if norm_model and "nano banana" not in texto.lower():
        texto += " Use " + norm_model + "."
    if norm_aspect and aspect_in_prompt:
        texto = _slug_aspecto(norm_aspect, texto) + texto

    clear(wait=15)
    escrito = write(texto, wait=20)
    if not (escrito.get("salida") or {}).get("ok", True):
        return {"ok": False, "error": "no pude escribir el prompt", "detalle": escrito}

    muestra = texto[:40]
    vivo = (state(wait=15).get("state") or {}).get("composerText") or ""
    if muestra and muestra not in vivo:
        clear(wait=15)
        write(texto, wait=20)
        vivo = (state(wait=15).get("state") or {}).get("composerText") or ""
        if muestra not in vivo:
            return {"ok": False, "error": "el texto no quedó en el composer de Flow", "composerText": vivo}

    # Preferimos SUBMIT_BOX del content script (sin abrir debugger/Runtime.evaluate);
    # solo caemos a send_box() por eval si no devolvió coordenadas.
    caja = cmd("SUBMIT_BOX", wait=15)
    box = (caja.get("salida") or {}).get("box")
    sb: dict = caja
    if not box:
        sb = send_box()
        box = sb.get("box")
    if not box:
        eval_js("window.scrollTo(0, document.body.scrollHeight); 'ok'", wait=15)
        time.sleep(0.8)
        caja = cmd("SUBMIT_BOX", wait=15)
        box = (caja.get("salida") or {}).get("box") or send_box().get("box")
    if not box:
        return {"ok": False, "error": "no encontré el botón de enviar", "detalle": sb}

    clic = click(int(box.get("x", 0)), int(box.get("y", 0)), wait=20)
    if not clic.get("ok"):
        return {"ok": False, "error": "el clic real no llegó", "detalle": clic}

    _gate_commit()

    t_inicio = time.time()
    fin = t_inicio + max(120, int(wait_seconds))
    vivo_st: dict = {}
    vio_generando = False
    parado_sin_imagen = 0
    while time.time() < fin:
        st_doc = state(wait=10)
        vivo_st = st_doc.get("state") or {}
        urls = vivo_st.get("urls") or []
        generando = bool(vivo_st.get("generating"))
        if generando:
            vio_generando = True
            parado_sin_imagen = 0
        if len(urls) > imagenes_antes and not generando:
            break
        if vio_generando and not generando and len(urls) <= imagenes_antes:
            parado_sin_imagen += 1
            if parado_sin_imagen >= 3:
                return {
                    "ok": False,
                    "error": vivo_st.get("error") or "Flow detuvo la generación sin producir imágenes nuevas",
                    "estado": vivo_st,
                }
        time.sleep(2.0 if (time.time() - t_inicio) < 30 else 3.5)
    else:
        return {"ok": False, "error": "Flow no terminó la generación a tiempo", "estado": vivo_st}

    quieto = settle(max_wait=15.0, checks=2, interval=1.0)
    if quieto.get("_error"):
        quieto = vivo_st
    urls_despues = list(quieto.get("urls") or [])
    viejas = {_base_url(u) for u in urls_antes}
    nuevas = [u for u in urls_despues if _base_url(u) not in viejas]
    if not nuevas:
        return {"ok": False, "error": "terminó pero no apareció una imagen nueva", "estado": quieto}

    cap = capture(limit=6, quality=norm_quality, nuevas=urls_antes, destino=destino, wait=120)
    imgs = ((cap.get("salida") or {}).get("images") or [])
    objetivo = {_base_url(u) for u in nuevas}
    imgs = [im for im in imgs if _base_url(im.get("url", "")) in objetivo]
    if not imgs:
        cap = capture(limit=8, quality=norm_quality, destino=destino, wait=150)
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
