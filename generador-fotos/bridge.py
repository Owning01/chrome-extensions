#!/usr/bin/env python3
"""Generador Fotos: puente entre el harness local y la extensión Chrome.

Qué hace:
  1. Escucha a la extensión por WebSocket (ws://127.0.0.1:8787).
  2. Expone un API HTTP simple para el harness (http://127.0.0.1:8788).
  3. Guarda en disco cada imagen generada (no se pierde nada).
  4. Vigila la carpeta Descargas para capturar imágenes guardadas desde el navegador.

Uso:
    python bridge.py                 # puertos 8787 (ws) y 8788 (http)
    python bridge.py --ws 9000 --http 9001

Dependencia: pip install websockets
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import json
import os
import re
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
import secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("GB_DATA_DIR") or (ROOT / "data"))
IMAGES = DATA / "images"
TASKS = DATA / "tasks"
LOGS = DATA / "bridge.log"


def configure(data_dir=None) -> None:
    """Permite fijar dónde viven los datos (lo usa el lanzador con --data)."""
    global DATA, IMAGES, TASKS, LOGS
    if data_dir:
        DATA = Path(data_dir)
    IMAGES = DATA / "images"
    TASKS = DATA / "tasks"
    LOGS = DATA / "bridge.log"
    for d in (DATA, IMAGES, TASKS):
        d.mkdir(parents=True, exist_ok=True)


configure()

# --- Límites de uso: evitan ráfagas que parezcan robot y protegen la cuenta ---
MIN_GAP_SEC = float(os.environ.get("GB_MIN_GAP", "30"))
# Tope por hora. Flow acepta 40, pero un humano no llega a 20: bajar el tope
# es la forma mas barata de que el patron de uso no parezca una maquina.
MAX_PER_HOUR = int(os.environ.get("GB_MAX_PER_HOUR", "20"))
_gen_times: list = []

DEFAULT_DOWNLOADS = Path(os.path.expanduser("~")) / "Downloads"
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp"}
MIME_EXT = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
            ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
            ".bmp": "image/bmp"}

state = {
    "ws_connected": False,
    "ws_conn": None,    # websocket activo (para keep-alive)
    "pending": {},       # id -> {prompt, created, wait_seconds, status}
    "results": {},       # id -> result dict
    "order": [],         # ids en orden de creación
    "images": [],        # imágenes recibidas [{id, file, bytes, at, from}]
    "seq": 0,
}
lock = threading.Lock()


_log_ring: list = []


def log(msg: str) -> None:
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    try:
        _log_ring.append(line)
        if len(_log_ring) > 400:
            del _log_ring[:200]
    except Exception:
        pass
    # Un carácter fuera de cp1252 en un mensaje NO puede tumbar la conexión: pasó de
    # verdad (una flecha en un log de la extensión mató el WebSocket entero).
    try:
        print(line, flush=True)
    except UnicodeEncodeError:
        try:
            print(line.encode("ascii", "replace").decode("ascii"), flush=True)
        except Exception:
            pass
    try:
        # Rotación: el log crecía sin límite (meses de corridas en un solo archivo).
        if LOGS.exists() and LOGS.stat().st_size > 4_000_000:
            respaldo = LOGS.with_name(LOGS.name + ".1")
            try:
                if respaldo.exists():
                    respaldo.unlink()
                LOGS.rename(respaldo)
            except OSError:
                pass
        with LOGS.open("a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def new_id(prefix: str = "t") -> str:
    """Identificador corto y único para cada tarea."""
    with lock:
        state["seq"] += 1
        return f"{prefix}{state['seq']}-{uuid.uuid4().hex[:6]}"


# ---------------------------------------------------------------- Seguridad
# El puente escucha en 127.0.0.1, pero eso NO lo hace privado: cualquier página web
# abierta en el navegador puede hacerle un POST simple (sin CORS de por medio) y
# disparar generaciones, pedir un reinicio o subir un archivo local a Flow. Por eso:
#   1. se rechaza cualquier pedido con un Origin que no sea local o de la extensión;
#   2. los POST con cuerpo tienen que ser application/json (el POST "simple" es el
#      camino clásico del CSRF, y exigir JSON obliga a un preflight que no contestamos);
#   3. el reinicio de la extensión pide un token que vive en data/token.txt;
#   4. para editar, solo se aceptan imágenes del store o de carpetas de usuario
#      conocidas: nada del perfil de Chrome ni de claves.

def token_path() -> Path:
    return DATA / "token.txt"


def token_actual() -> str:
    """Crea (una vez) y devuelve el token de control. Los secretos no van al log."""
    p = token_path()
    try:
        if not p.exists():
            p.write_text(secrets.token_urlsafe(24), encoding="utf-8")
        return p.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def token_ok(handler) -> bool:
    esperado = token_actual()
    if not esperado:
        return True  # sin archivo no se puede exigir: no se deja el sistema trabado
    dado = handler.headers.get("X-Token") or ""
    if not dado:
        q = urllib.parse.parse_qs(urllib.parse.urlparse(handler.path).query)
        dado = (q.get("token") or [""])[0]
    return bool(dado) and secrets.compare_digest(dado, esperado)


def ruta_imagen_permitida(ruta: str) -> bool:
    """¿Se puede leer este archivo para editarlo? Solo carpetas de usuario conocidas."""
    if not ruta:
        return False
    try:
        r = Path(ruta).resolve()
    except (OSError, ValueError):
        return False
    if not r.is_file():
        return False
    if any(part.startswith(".") for part in r.parts):
        return False
    bases = [IMAGES, DATA, Path.cwd()]
    casa = Path(os.path.expanduser("~"))
    for sub in ("Desktop", "Escritorio", "Pictures", "Imágenes", "Imagenes",
                "Downloads", "Descargas"):
        bases.append(casa / sub)
    for base in bases:
        try:
            r.relative_to(Path(base).resolve())
            return True
        except (ValueError, OSError):
            continue
    return False


_keepalive_threads = []

# Gancho opcional: lo usa el lanzador para abrir el Chrome del usuario si está cerrado.
chrome_hook = None


def set_chrome_hook(fn) -> None:
    global chrome_hook
    chrome_hook = fn


def ensure_browser(timeout: float = 35.0) -> dict:
    """Si la extensión no está conectada, intenta abrir el navegador del usuario.

    Sirve para el caso 'mi Chrome está cerrado': el puente lo abre tal cual,
    con el perfil de siempre y sin banderas, y espera a que la extensión enganche.
    """
    if state["ws_connected"]:
        return {"ok": True, "already": True}
    if chrome_hook is None:
        return {"ok": False, "error": "sin forma de abrir el navegador"}
    try:
        chrome_hook()
    except Exception as exc:
        return {"ok": False, "error": f"no pude abrir el navegador: {exc}"}
    deadline = time.time() + timeout
    while time.time() < deadline:
        if state["ws_connected"]:
            log("Extensión conectada tras abrir el navegador.")
            return {"ok": True, "opened": True}
        time.sleep(1.0)
    return {"ok": False, "error": f"abril el navegador pero la extensión no se conectó en {int(timeout)}s"}

def _start_keepalive():
    if _keepalive_threads and _keepalive_threads[-1].is_alive():
        return   # ya hay uno corriendo
    t = threading.Thread(target=_keepalive_loop, daemon=True)
    t.start()
    _keepalive_threads.append(t)


_keepalive_activo = True


def _keepalive_loop():
    """Manda un latido cada 5 s por el event loop del WebSocket.

    Sin esto Chrome mata el service worker de la extensión a los ~30 s y el
    puente deja de verla.
    """
    while _keepalive_activo:
        time.sleep(5.0)
        wc = state.get("ws_conn")
        loop = globals().get("LOOP")
        if wc is None or loop is None or not state.get("ws_connected"):
            break
        try:
            # El latido lleva la huella del código: si cambió en disco, la
            # extensión se recarga sola en segundos (los alarms de Chrome tardan
            # hasta un minuto y no siempre despiertan al service worker).
            aviso = {"type": "ping", "codeHash": code_hash_cached()}
            fut = asyncio.run_coroutine_threadsafe(wc.send(json.dumps(aviso)), loop)
            fut.result(timeout=10)
        except Exception:
            break

# Como el agente de Flow entiende la relacion de aspecto: por palabras, no solo
# por el numero. Medido: "9:16" suelto en el prompt NO lo tomaba; "vertical" si.
PALABRA_ASPECTO = {
    "16:9": "horizontal",
    "4:3": "horizontal",
    "3:4": "vertical",
    "9:16": "vertical",
    "1:1": "cuadrado",
}


def prompt_con_aspecto(prompt: str, aspect: str) -> str:
    """Agrega la relacion de aspecto al prompt, con palabras que el agente entienda."""
    base = str(prompt or "").strip()
    clave = str(aspect or "").strip()
    if not base or not clave:
        return base
    # Si el prompt ya dice la proporcion, no se agrega dos veces.
    if clave in base or clave.replace(":", "x") in base.lower():
        return base
    palabra = PALABRA_ASPECTO.get(clave, clave)
    return f"{base}, {palabra}"


def rate_check() -> dict | None:
    """Controla el ritmo y que no haya dos pedidos a la vez.

    Reglas:
      - Un solo pedido en curso: no se manda otro hasta que vuelva el anterior.
      - Un pedido cada MIN_GAP_SEC y tope por hora.

    Solo consulta: el turno se reserva con rate_commit() cuando el envío salió bien.
    Devuelve None si se puede seguir, o un dict con el motivo y cuánto esperar.
    """
    now = time.time()
    with lock:
        # Un pendiente que no vuelve NUNCA deja el sistema trabado para siempre: si la
        # extensión se recarga o se cierra Chrome en medio de una tarea, el resultado no
        # llega y todo pedido nuevo recibía 409 hasta reiniciar el puente. Vencido el
        # plazo (espera + 60 s) se da por perdido, con el motivo escrito.
        for tid in [i for i in state["order"] if i in state["pending"]]:
            info = state["pending"][tid]
            limite = float(info.get("wait_seconds") or 180) + 60
            if now - float(info.get("created", now)) > limite:
                state["pending"].pop(tid, None)
                state["results"][tid] = {
                    "id": tid, "ok": False, "images": [],
                    "error": f"el pedido se venció sin respuesta ({int(limite)} s): ¿se recargó la extensión o se cerró Chrome?",
                    "finished": now,
                }
                log(f"Tarea {tid} vencida sin resultado: la libero")
        pending = [i for i in state["order"] if i in state["pending"]]
        if pending:
            tid = pending[0]
            info = state["pending"][tid]
            elapsed = now - info.get("created", now)
            left = max(1, int(info.get("wait_seconds", 180) - elapsed))
            return {
                "code": 409,
                "error": f"ya hay un pedido en curso ({tid}): esperá a que vuelva",
                "pending_id": tid,
                "pending_status": info.get("status"),
                "retry_after": left,
            }
        recent = [t for t in _gen_times if now - t < 3600]
        if len(recent) >= MAX_PER_HOUR:
            wait = int(3600 - (now - recent[0])) + 1
            return {"code": 429, "error": f"tope por hora alcanzado ({MAX_PER_HOUR} pedidos)", "retry_after": wait}
        if recent:
            gap = now - recent[-1]
            if gap < MIN_GAP_SEC:
                wait = int(MIN_GAP_SEC - gap) + 1
                return {"code": 429, "error": f"esperá {wait}s entre pedidos (ritmo humano)", "retry_after": wait}
    return None


def rate_commit() -> None:
    """Reserva el turno. Se llama solo cuando el pedido ya salió hacia el navegador."""
    with lock:
        _gen_times.append(time.time())


def save_image(b64: str, mime: str, meta: dict) -> dict:
    ext = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}.get(mime, ".png")
    name = f"foto_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:5]}{ext}"
    path = IMAGES / name
    raw = base64.b64decode(b64)
    path.write_bytes(raw)
    item = {
        "id": name.split(".")[0],
        "file": str(path),
        "name": name,
        "bytes": len(raw),
        "mime": mime,
        "at": time.time(),
        **{k: v for k, v in meta.items() if k in ("w", "h", "source", "task_id")},
    }
    with lock:
        state["images"].append(item)
        if len(state["images"]) > 500:
            state["images"] = state["images"][-500:]
    log(f"Imagen guardada: {name} ({len(raw) // 1024} KB)")
    return item


# ---------------------------------------------------------------- WebSocket

async def ws_client(websocket, ws_port: int) -> None:
    """Atiende una conexión de la extensión."""
    # Filtro de origen: los WebSocket NO pasan por CORS, así que cualquier página
    # abierta en el navegador puede abrir ws://127.0.0.1:8787 y hacerse pasar por la
    # extensión (leería los prompts y podría inyectar resultados falsos). Se rechaza
    # todo origen que no sea una extensión. Si el cliente no manda Origin, se acepta.
    try:
        headers = getattr(websocket, "request_headers", None)
        if headers is None:
            headers = getattr(getattr(websocket, "request", None), "headers", None)
        origen = (headers.get("Origin") if headers else "") or ""
    except Exception:
        origen = ""
    if origen and not origen.startswith(("chrome-extension://", "moz-extension://")):
        log(f"Rechacé una conexión WebSocket de origen ajeno: {origen}")
        try:
            await websocket.close(code=1008, reason="origen no permitido")
        except Exception:
            pass
        return
    state["ws_connected"] = True
    state["ws_conn"] = websocket
    state["last_connect"] = time.time()
    log("Extensión conectada")
    # Mantener vivo el SW: latido empieza ya, no cuando haya tareas.
    global _keepalive_threads
    _start_keepalive()
    try:
        async for raw in websocket:
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue
            await on_ws_message(websocket, msg)
    except Exception as exc:  # conexión cortada
        log(f"Conexión cerrada: {exc}")
    finally:
        # El service worker se despierta, reconecta y el socket viejo se cierra
        # después. Si eso marcaba "desconectada", el latido se cortaba y la extensión
        # quedaba dormida con el socket nuevo abierto. Solo limpio si el que se cierra
        # es el que está en uso.
        if state.get("ws_conn") is websocket:
            state["ws_connected"] = False
            state["ws_conn"] = None
            log("Extensión desconectada")
            # Las tareas en curso se dan por perdidas: sin extensión no hay resultado,
            # y si no se liberan, el próximo pedido recibe 409 para siempre.
            with lock:
                for tid in [i for i in state["order"] if i in state["pending"]]:
                    state["pending"].pop(tid, None)
                    state["results"][tid] = {
                        "id": tid, "ok": False, "images": [],
                        "error": "la extensión se desconectó mientras trabajaba",
                        "finished": time.time(),
                    }
                    log(f"Tarea {tid} en curso: la extensión se desconectó, la libero")
        else:
            log("Se cerró una conexión vieja (ya había otra abierta)")


async def on_ws_message(websocket, msg: dict) -> None:
    kind = msg.get("type")
    if kind == "hello":
        state["ext_code_version"] = msg.get("codeVersion")
        esperada = extension_code_version()
        aviso = ""
        if esperada is not None and (state["ext_code_version"] is None
                                     or state["ext_code_version"] < esperada):
            aviso = f" · ¡CÓDIGO VIEJO! en disco hay {esperada}"
        log(f"Extensión v{msg.get('version', '?')} · código {state['ext_code_version']} registrada{aviso}")
        return
    if kind == "extlog":
        # Log interno de la extensión: es la única ventana a lo que pasa allá.
        log(f"[ext/{msg.get('kind', '?')}] {msg.get('text', '')}")
        return
    if kind == "pong":
        return
    if kind == "progress":
        tid = msg.get("id")
        if tid in state["pending"]:
            state["pending"][tid]["status"] = "trabajando"
        return
    if kind == "accepted":
        tid = msg.get("id")
        if tid in state["pending"]:
            state["pending"][tid]["status"] = "en el chat"
            log(f"Tarea {tid} aceptada por la extensión")
        return
    if kind == "result":
        tid = msg.get("id")
        images = msg.get("images") or []
        saved = []
        for img in images:
            if img.get("base64"):
                try:
                    saved.append(save_image(img["base64"], img.get("mime", "image/png"),
                                            {"w": img.get("w"), "h": img.get("h"), "task_id": tid}))
                except Exception as exc:
                    log(f"No pude guardar una imagen: {exc}")
            elif img.get("url"):
                try:
                    req = urllib.request.Request(img["url"], headers={"User-Agent": "Mozilla/5.0"})
                    with urllib.request.urlopen(req, timeout=30) as resp:
                        data = resp.read()
                        mime = resp.headers.get("Content-Type") or "image/jpeg"
                        saved.append(save_image(base64.b64encode(data).decode("ascii"), mime,
                                                {"w": img.get("w"), "h": img.get("h"), "task_id": tid}))
                except Exception as exc:
                    log(f"No pude descargar imagen por URL: {exc}")
            elif img.get("error"):
                log(f"Extensión reportó error en imagen: {img['error']}")
        result = {
            "id": tid,
            "ok": bool(msg.get("ok")),
            "text": (msg.get("text") or "")[:20000],
            "images": saved,
            "error": msg.get("error"),
            "finished": time.time(),
        }
        # Todo lo demás que devuelve la extensión viaja tal cual: probe, state,
        # avisos, detalles, project. Antes solo se copiaba "state" y el resto del
        # diagnóstico se perdía en el camino (justo lo que hace falta para depurar).
        for clave, valor in msg.items():
            if clave in ("type", "id", "ok", "text", "images", "error", "base64"):
                continue
            result[clave] = valor
        with lock:
            state["results"][tid] = result
            state["pending"].pop(tid, None)
            # El historial de resultados crecía sin límite (uno por generación, con
            # los avisos y los tiempos adentro).
            if len(state["results"]) > 250:
                vigentes = set(state["order"][-150:])
                for viejo in [i for i in list(state["results"]) if i not in vigentes]:
                    state["results"].pop(viejo, None)
        log(f"Resultado {tid}: {'ok' if result['ok'] else 'error'} · {len(saved)} imagen(es)")
        return
    if kind == "error":
        log(f"Error de la extensión: {msg.get('error')}")


async def send_command(cmd: dict) -> None:
    """Envía un comando a la extensión conectada."""
    if not state["ws_connected"] or state.get("ws_conn") is None:
        raise RuntimeError("La extensión no está conectada")
    await state["ws_conn"].send(json.dumps(cmd))


async def make_server(ws_port: int):
    import websockets
    return await websockets.serve(lambda ws: ws_client(ws, ws_port), "127.0.0.1", ws_port, max_size=64 * 1024 * 1024)


# ---------------------------------------------------------------- HTTP API

def extension_dir():
    """Carpeta de la extensión, buscándola desde el exe o desde el script."""
    candidatos = []
    try:
        candidatos.append(Path(__file__).resolve().parent / "extension")
    except Exception:
        pass
    try:
        candidatos.append(Path(sys.executable).resolve().parent.parent / "extension")
    except Exception:
        pass
    candidatos.append(Path(DATA).resolve().parent / "extension")
    for c in candidatos:
        if (c / "manifest.json").exists():
            return c
    return None


def extension_hash():
    """Huella del código de la extensión: si cambia, la extensión se recarga sola."""
    d = extension_dir()
    if not d:
        return None
    h = hashlib.sha1()
    try:
        for f in sorted(d.rglob("*")):
            if f.is_file() and f.suffix.lower() in (".js", ".json", ".html", ".css"):
                h.update(f.name.encode("utf-8"))
                h.update(f.read_bytes())
    except Exception as exc:
        log(f"No pude calcular la huella de la extensión: {exc}")
        return None
    return h.hexdigest()


_code_hash_cache = {"hash": None, "ts": 0.0}


def extension_code_version():
    """La versión de código que declara background.js en disco."""
    d = extension_dir()
    if not d:
        return None
    try:
        txt = (d / "background.js").read_text(encoding="utf-8", errors="ignore")
    except Exception:
        return None
    m = re.search(r"const CODE_VERSION = (\d+)", txt)
    return int(m.group(1)) if m else None

def code_hash_cached(ttl: float = 15.0):
    """La huella del código de la extensión, recalculada como mucho cada ttl segundos."""
    ahora = time.time()
    if ahora - _code_hash_cache["ts"] > ttl:
        _code_hash_cache["hash"] = extension_hash()
        _code_hash_cache["ts"] = ahora
    return _code_hash_cache["hash"]

def doctor() -> dict:
    """Diagnóstico completo: dice qué falta cuando algo no funciona."""
    ahora = time.time()
    conectada = bool(state["ws_connected"])
    ultima = state.get("last_connect")
    pendientes = [i for i in state["order"] if i in state["pending"]]
    recientes = [t for t in _gen_times if ahora - t < 3600]

    problemas = []
    pasos = []
    if not conectada:
        problemas.append("La extensión no está conectada al puente.")
        pasos.append("Abrí Chrome (el puente lo abre solo si pedís algo) y recargá la")
        pasos.append("extensión 'Generador Fotos' en chrome://extensions (⟳).")
        if ultima:
            pasos.append(f"Última conexión: hace {int(ahora - ultima)} s.")
    conectada_v = state.get("ext_code_version")
    esperada_v = extension_code_version()
    if esperada_v is not None and (conectada_v is None or conectada_v < esperada_v):
        en_memoria = "sin dato (código anterior al 9)" if conectada_v is None else conectada_v
        problemas.append(
            f"La extensión corre código viejo (en memoria {en_memoria}, en disco {esperada_v})."
        )
        pasos.append("En chrome://extensions, ⟳ sobre 'Generador Fotos' (o POST /extension/restart).")
    if pendientes:
        problemas.append(f"Hay {len(pendientes)} pedido(s) en curso: {pendientes}.")
    if len(recientes) >= MAX_PER_HOUR:
        problemas.append("Tope por hora alcanzado: esperá antes de pedir otra imagen.")

    return {
        "ok": not problemas,
        "problemas": problemas,
        "pasos": pasos,
        "puente": {
            "extension_connected": conectada,
            "ext_code_version": state.get("ext_code_version"),
            "ext_code_version_en_disco": extension_code_version(),
            "segundos_desde_ultima_conexion": int(ahora - ultima) if ultima else None,
            "pendientes": pendientes,
            "pedidos_ultima_hora": len(recientes),
            "tope_por_hora": MAX_PER_HOUR,
            "minimo_entre_pedidos_seg": MIN_GAP_SEC,
            "imagenes_guardadas": len(state["images"]),
            "datos_en": str(DATA),
        },
        "como_usar": [
            'python generar.py "un faro al atardecer" --fondo',
            'POST /flow/generate {"prompt":"...","model":"Nano Banana 3","aspect":"16:9"}',
            'POST /flow/generate {"prompt":"cambiale el cielo, conservá el resto","image":"<id>"}',
        ],
    }


class ApiHandler(BaseHTTPRequestHandler):
    server_version = "GeneradorFotos/1.0"
    ws_port = 8787

    def log_message(self, *_args):
        pass  # silencio: el log propio alcanza

    def _json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _origen_ajeno(self) -> str:
        """Devuelve el Origin si viene de una web y no es local.

        Un WebSocket o un POST a 127.0.0.1 no pasan por CORS: sin este control,
        cualquier página abierta en el navegador puede manejar el puente.
        """
        o = self.headers.get("Origin") or ""
        if not o:
            return ""
        if o.startswith("chrome-extension://") or o.startswith("moz-extension://"):
            return ""
        if o.startswith("http://127.0.0.1") or o.startswith("http://localhost"):
            return ""
        if o == "null":
            return o
        return o

    def _read_json(self) -> dict:
        """Lee el cuerpo una sola vez; si se vuelve a pedir, devuelve lo mismo.

        Leer el cuerpo dos veces cuelga el handler para siempre: los bytes ya se
        consumieron, no hay más, y el socket no avisa. Pasó de verdad.
        """
        cache = getattr(self, "_json_cache", None)
        if cache is not None:
            return cache
        length = int(self.headers.get("Content-Length") or 0)
        data: dict = {}
        if length:
            try:
                raw = self.rfile.read(length)
                # utf-8-sig: tolera el BOM que agrega PowerShell al escribir archivos
                data = json.loads(raw.decode("utf-8-sig"))
            except (json.JSONDecodeError, UnicodeDecodeError):
                data = {}
        # Un cuerpo que es JSON válido pero no un objeto (una cadena suelta, una
        # lista) rompía el handler con AttributeError: 'str' object has no attribute
        # 'get'. Pasó con un POST armado desde PowerShell, que convierte el objeto
        # en su texto JSON.
        if not isinstance(data, dict):
            data = {}
        self._json_cache = data
        return data

    def do_GET(self) -> None:  # noqa: N802
        u = urllib.parse.urlparse(self.path)
        path = u.path.rstrip("/") or "/"

        if path == "/extension/version":
            self._json(200, {"ok": True, "hash": extension_hash(),
                         "dir": str(extension_dir() or "")})
            return

        if path == "/doctor":
            self._json(200, doctor())
            return

        if path == "/log":
            q = urllib.parse.parse_qs(u.query)
            n = int((q.get("n") or ["60"])[0])
            self._json(200, {"ok": True, "lines": _log_ring[-n:]})
            return

        if path == "/health":
            self._json(200, {
                "ok": True,
                "extension_connected": bool(state["ws_connected"]),
                "pending": len(state["pending"]),
                "images": len(state["images"]),
                "ws_port": self.ws_port,
            })
            return

        if path == "/tasks":
            with lock:
                items = [{"id": i, **{k: v for k, v in state["pending"][i].items()}} for i in state["order"] if i in state["pending"]]
            self._json(200, {"pending": items, "done": len(state["results"])})
            return

        if path == "/result":
            q = urllib.parse.parse_qs(u.query)
            tid = (q.get("id") or [""])[0]
            # Long-poll: GET /result?id=X&wait=30 espera hasta 30 s a que haya
            # resultado. Antes el cliente consultaba cada 6 s y eso sumaba hasta 6 s
            # al final de CADA pedido.
            try:
                espera = min(60.0, max(0.0, float((q.get("wait") or ["0"])[0] or 0)))
            except ValueError:
                espera = 0.0
            limite = time.time() + espera
            while True:
                resultado = None
                with lock:
                    if tid and tid in state["results"]:
                        resultado = state["results"][tid]
                    elif not tid and state["results"]:
                        last = state["order"][-1] if state["order"] else None
                        if last and last in state["results"]:
                            resultado = state["results"][last]
                if resultado is not None:
                    self._json(200, resultado)
                    return
                if time.time() >= limite:
                    break
                time.sleep(0.3)
            self._json(404, {"ok": False, "error": "sin resultado para ese id"})
            return

        if path == "/images":
            self._json(200, {"images": state["images"][-100:]})
            return

        if path == "/image":
            q = urllib.parse.parse_qs(u.query)
            iid = (q.get("id") or [""])[0]
            for item in reversed(state["images"]):
                if item["id"] == iid or item["name"] == iid:
                    data = Path(item["file"]).read_bytes()
                    self.send_response(200)
                    self.send_header("Content-Type", item.get("mime") or "image/png")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
            self._json(404, {"ok": False, "error": "imagen no encontrada"})
            return

        self._json(404, {"ok": False, "error": "ruta desconocida", "paths": ["/health", "/generate", "/tasks", "/result", "/images", "/image"]})

    def _flow_cmd(self, path: str, cmd: dict) -> None:
        """Manda un comando a la extensión y devuelve el id para consultar /result."""
        if not state["ws_connected"]:
            self._json(503, {"ok": False, "error": "la extensión no está conectada"})
            return
        tid = new_id("fx")
        with lock:
            state["pending"][tid] = {"id": tid, "engine": "flow", "status": "trabajando",
                                    "prompt": path, "created": time.time()}
            state["order"].append(tid)
        cmd = dict(cmd)
        cmd["id"] = tid
        try:
            fut = asyncio.run_coroutine_threadsafe(send_command(cmd), LOOP)
            fut.result(timeout=10)
        except Exception as exc:
            with lock:
                state["pending"].pop(tid, None)
            self._json(503, {"ok": False, "error": f"extensión no disponible: {exc}"})
            return
        self._json(200, {"ok": True, "id": tid, "note": "consultá /result?id=" + tid})

    def do_POST(self) -> None:  # noqa: N802
        ajeno = self._origen_ajeno()
        if ajeno:
            log(f"Rechacé un pedido de un origen ajeno: {ajeno}")
            self._json(403, {"ok": False, "error": "origen no permitido"})
            return
        largo = int(self.headers.get("Content-Length") or 0)
        if largo and "json" not in (self.headers.get("Content-Type") or "").lower():
            # Un POST "simple" (form, text/plain) no dispara preflight: es el camino
            # clásico del CSRF. Exigir JSON obliga al navegador a preguntar primero,
            # y el preflight no contesta CORS, así que la web queda bloqueada.
            self._json(415, {"ok": False, "error": "Content-Type tiene que ser application/json"})
            return
        u = urllib.parse.urlparse(self.path)
        path = u.path.rstrip("/") or "/"
        body = self._read_json()

        if path in ("/generate", "/flow/generate"):
            engine = "flow" if path == "/flow/generate" else "gemini"
            prompt = (body.get("prompt") or "").strip()
            if not prompt:
                self._json(400, {"ok": False, "error": "falta 'prompt'"})
                return
            # Si tu Chrome está cerrado, se abre tal cual: tu perfil, sin banderas.
            if not state["ws_connected"]:
                eb = ensure_browser()
                if not eb.get("ok"):
                    self._json(503, {"ok": False, "error": eb.get("error")})
                    return
            gate = rate_check()
            if gate:
                log(f"Pedido frenado: {gate['error']}")
                code = int(gate.pop("code", 429))
                self._json(code, {"ok": False, **gate})
                return
            images_in = body.get("images") or []  # ids de /images
            resolved = []
            for iid in images_in[:4]:
                for item in state["images"]:
                    if item["id"] == iid:
                        resolved.append({
                            "base64": base64.b64encode(Path(item["file"]).read_bytes()).decode("ascii"),
                            "mime": item.get("mime", "image/png"),
                            "name": item["name"],
                        })
                        break
            tid = body.get("id") or new_id()
            with lock:
                state["pending"][tid] = {
                    "engine": engine,
                    "prompt": prompt[:2000],
                    "created": time.time(),
                    "wait_seconds": int(body.get("wait_seconds") or 180),
                    "status": "en cola",
                }
                state["order"].append(tid)
                if len(state["order"]) > 200:
                    state["order"] = state["order"][-200:]
            command = {
                "id": tid,
                "prompt": prompt,
                "waitMs": int(body.get("wait_seconds") or 180) * 1000,
                "wantImages": body.get("want_images", True),
                "maxImages": int(body.get("max_images") or 4),
            }
            if engine == "flow":
                command["type"] = "flow"
                if body.get("model"):
                    command["model"] = str(body["model"])
                if body.get("aspect"):
                    command["aspect"] = str(body["aspect"])
                    # La proporcion va ADEMAS en el prompt: el agente de Flow lo lee
                    # y lo respeta (medido: "vertical" en el prompt -> 768x1376). El
                    # panel solo no alcanza, y el numero suelto tampoco.
                    if body.get("aspecto_en_prompt", True) is not False:
                        comando_prompt = prompt_con_aspecto(prompt, command["aspect"])
                        if comando_prompt != prompt:
                            command["prompt"] = comando_prompt
                            state["pending"][tid]["prompt"] = comando_prompt[:2000]
                if body.get("no_panel") or body.get("sin_panel"):
                    command["noPanel"] = True
                if body.get("quality") or body.get("calidad"):
                    command["quality"] = str(body.get("quality") or body.get("calidad"))
                # Imagen para editar: puede venir como id de /images o como ruta
                ref = body.get("image") or body.get("image_id")
                if ref:
                    ruta = None
                    for item in state["images"]:
                        if item.get("id") == ref or item.get("name") == ref:
                            ruta = item.get("file")
                            break
                    if not ruta and ruta_imagen_permitida(str(ref)):
                        ruta = str(ref)
                    elif not ruta:
                        log(f"Rechacé la ruta a editar (fuera de las carpetas permitidas): {ref}")
                    if ruta:
                        command["imagePath"] = ruta
                    else:
                        log(f"No encontré la imagen a editar: {ref}")
            else:
                command["type"] = "generate"
                command["images"] = resolved
            try:
                fut = asyncio.run_coroutine_threadsafe(send_command(command), LOOP)
                fut.result(timeout=10)
            except Exception as exc:
                with lock:
                    state["pending"].pop(tid, None)
                self._json(503, {"ok": False, "error": f"extensión no disponible: {exc}"})
                return
            log(f"Encolada tarea {engine} {tid}: {command.get('prompt', prompt)[:70]}")
            rate_commit()
            _start_keepalive()
            self._json(200, {"ok": True, "id": tid, "engine": engine, "status": "en cola"})
            return

        if path == "/extension/restart":
            if not token_ok(self):
                self._json(403, {"ok": False, "error": "falta el token de control (data/token.txt) en X-Token o ?token="})
                return
            # El service worker de Chrome carga el código del disco al arrancar.
            # Si se lo deja dormir (se corta el latido y la conexión), el próximo
            # arranque ya trae el código nuevo SIN que el usuario toque ⟳.
            global _keepalive_activo
            _keepalive_activo = False
            wc = state.get("ws_conn")
            loop = globals().get("LOOP")
            if wc is not None and loop is not None:
                try:
                    asyncio.run_coroutine_threadsafe(wc.close(), loop).result(timeout=5)
                except Exception as exc:
                    log(f"No pude cerrar la conexión: {exc}")
            log("Reinicio pedido: corté el latido y la conexión para que la extensión arranque su código nuevo.")
            for _ in range(60):
                time.sleep(5)
                if state.get("ws_connected"):
                    _keepalive_activo = True
                    log("La extensión volvió: su service worker es nuevo.")
                    self._json(200, {"ok": True, "note": "la extensión volvió con el código del disco"})
                    return
            _keepalive_activo = True
            self._json(504, {"ok": False, "error": "la extensión no volvió en 5 minutos"})
            return

        if path == "/flow/cmd":
            body = self._read_json()
            if str(body.get("kind") or "") == "CLICK":
                self._flow_cmd(path, {"type": "flow-click", "x": body.get("x"), "y": body.get("y")})
                return
            if str(body.get("kind") or "") == "EVAL":
                if not token_ok(self):
                    self._json(403, {"ok": False, "error": "EVAL pide el token de control (data/token.txt)"})
                    return
                self._flow_cmd(path, {"type": "flow-eval", "codigo": body.get("codigo")})
                return
            clase = {k: v for k, v in body.items() if k not in ("token",)}
            if not clase.get("kind"):
                self._json(400, {"ok": False, "error": "falta 'kind'"})
                return
            self._flow_cmd(path, {"type": "flow-cmd", **clase})
            return

        if path == "/flow/diag":
            self._flow_cmd(path, {"type": "flow-diag"})
            return

        if path == "/flow/tabs":
            self._flow_cmd(path, {"type": "flow-tabs"})
            return

        if path in ("/flow/dump", "/flow/menu", "/flow/abrir"):
            body = self._read_json()
            if path == "/flow/abrir":
                self._flow_cmd(path, {"type": "flow-abrir", "url": body.get("url")})
                return
            if path == "/flow/menu":
                self._flow_cmd(path, {"type": "flow-menu"})
                return
            self._flow_cmd(path, {"type": "flow-dump"})
            return

        if path == "/flow/inspect":
            if not state["ws_connected"]:
                self._json(503, {"ok": False, "error": "la extensión no está conectada"})
                return
            tid = new_id("fi")
            with lock:
                state["pending"][tid] = {"id": tid, "engine": "flow", "status": "inspeccionando",
                                        "prompt": "inspección", "created": time.time()}
                state["order"].append(tid)
            try:
                fut = asyncio.run_coroutine_threadsafe(send_command({"type": "flow-inspect", "id": tid}), LOOP)
                fut.result(timeout=10)
            except Exception as exc:
                with lock:
                    state["pending"].pop(tid, None)
                self._json(503, {"ok": False, "error": f"extensión no disponible: {exc}"})
                return
            self._json(200, {"ok": True, "id": tid})
            return

        if path == "/flow/probe":
            if not state["ws_connected"]:
                self._json(503, {"ok": False, "error": "la extensión no está conectada"})
                return
            body = self._read_json()
            tid = new_id("fp")
            with lock:
                state["pending"][tid] = {"id": tid, "engine": "flow", "status": "sondeando",
                                        "prompt": "sondeo de teclado", "created": time.time()}
                state["order"].append(tid)
            cmd = {"type": "flow-probe", "id": tid, "text": str(body.get("text") or "SONDEO-1234"),
                   "forzar": body.get("forzar")}
            try:
                fut = asyncio.run_coroutine_threadsafe(send_command(cmd), LOOP)
                fut.result(timeout=10)
            except Exception as exc:
                with lock:
                    state["pending"].pop(tid, None)
                self._json(503, {"ok": False, "error": f"extensión no disponible: {exc}"})
                return
            # Se responde el id al instante (igual que /flow/state):
            # el sondeo puede tardar (abre la pestaña si no está) y quedarse
            # esperando acá solo hacía que el cliente se cansara antes.
            self._json(200, {"ok": True, "id": tid, "note": "consultá /result?id=" + tid})
            return

        if path == "/flow/state":
            tid = new_id("fs")
            try:
                fut = asyncio.run_coroutine_threadsafe(send_command({"type": "flow-state", "id": tid}), LOOP)
                fut.result(timeout=10)
            except Exception as exc:
                self._json(503, {"ok": False, "error": f"extensión no disponible: {exc}"})
                return
            self._json(200, {"ok": True, "id": tid})
            return

        if path == "/capture":
            tid = new_id("c")
            try:
                fut = asyncio.run_coroutine_threadsafe(
                    send_command({"type": "capture", "id": tid, "max": int(body.get("max") or 6)}), LOOP)
                fut.result(timeout=10)
            except Exception as exc:
                self._json(503, {"ok": False, "error": f"extensión no disponible: {exc}"})
                return
            self._json(200, {"ok": True, "id": tid, "status": "capturando"})
            return

        if path == "/state":
            tid = new_id("s")
            try:
                fut = asyncio.run_coroutine_threadsafe(send_command({"type": "state", "id": tid}), LOOP)
                fut.result(timeout=10)
            except Exception as exc:
                self._json(503, {"ok": False, "error": f"extensión no disponible: {exc}"})
                return
            self._json(200, {"ok": True, "id": tid})
            return

        self._json(404, {"ok": False, "error": "ruta desconocida"})

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self.send_header("Allow", "GET, POST, OPTIONS")
        self.send_header("Content-Length", "0")
        self.end_headers()


class ApiServer(ThreadingHTTPServer):
    """Servidor HTTP que deja los errores en el log en vez de esconderlos.

    Sin esto, una excepción en un endpoint cierra la conexión sin decir nada:
    el cliente ve 'RemoteDisconnected' y no hay rastro de la causa.
    """

    def handle_error(self, request, client_address):
        import traceback
        ultimo = traceback.format_exc().strip().splitlines()[-1]
        log(f"Error en una petición ({client_address[0]}): {ultimo}")


def start_http(http_port: int, ws_port: int) -> ThreadingHTTPServer:
    handler = type("Handler", (ApiHandler,), {"ws_port": ws_port})
    srv = ApiServer(("127.0.0.1", http_port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def start_in_thread(ws_port: int = 8787, http_port: int = 8788, downloads=None,
                    watch: bool = True, data_dir=None) -> dict:
    """Levanta todo en threads (para el lanzador). Si el puerto está ocupado, falla."""
    configure(data_dir)
    global LOOP
    LOOP = asyncio.new_event_loop()

    try:
        http_srv = start_http(http_port, ws_port)
    except OSError as exc:
        raise RuntimeError(f"el puerto HTTP {http_port} ya está en uso: {exc}") from exc

    stop = threading.Event()
    if watch and downloads:
        threading.Thread(target=watch_downloads, args=(Path(downloads), stop), daemon=True).start()

    async def serve():
        import websockets
        async with websockets.serve(lambda ws: ws_client(ws, ws_port), "127.0.0.1", ws_port, max_size=64 * 1024 * 1024):
            log(f"WebSocket listo en ws://127.0.0.1:{ws_port}")
            log(f"API del harness en http://127.0.0.1:{http_port}")
            log(f"Imágenes en {IMAGES}")
            await asyncio.Future()

    def run_loop():
        asyncio.set_event_loop(LOOP)
        try:
            LOOP.run_until_complete(serve())
        except Exception as exc:
            log(f"El servidor WebSocket se detuvo: {exc}")

    thread = threading.Thread(target=run_loop, daemon=True)
    thread.start()

    def shutdown():
        stop.set()
        try:
            http_srv.shutdown()
        except Exception:
            pass

    return {"http": http_srv, "thread": thread, "stop": shutdown,
            "ws_port": ws_port, "http_port": http_port}


# ---------------------------------------------------------------- main

def main() -> None:
    ap = argparse.ArgumentParser(description="Generador Fotos: puente del harness")
    ap.add_argument("--ws", type=int, default=8787, help="puerto WebSocket (extensión)")
    ap.add_argument("--http", type=int, default=8788, help="puerto HTTP (harness)")
    ap.add_argument("--downloads", type=str, default=str(DEFAULT_DOWNLOADS), help="carpeta Descargas")
    ap.add_argument("--data", type=str, default=None, help="carpeta de datos")
    ap.add_argument("--no-watch", action="store_true", help="no vigilar Descargas")
    args = ap.parse_args()

    start_in_thread(args.ws, args.http, args.downloads, not args.no_watch, args.data)
    log("Generador Fotos arriba")
    token_actual()
    log(f"Token de control (para /extension/restart): {token_path()}")
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        log("Cortando por pedido del usuario")


# ---------------------------------------------------------------- Descargas

def watch_downloads(folder: Path, stop: threading.Event) -> None:
    """Vigila la carpeta Descargas: cada imagen nueva de Gemini/Flow se copia al store."""
    seen = set()
    log(f"Vigilando descargas en {folder}")
    while not stop.is_set():
        try:
            for p in folder.glob("*"):
                if p.suffix.lower() not in IMAGE_EXT or not p.is_file():
                    continue
                key = f"{p.name}:{p.stat().st_size}"
                if key in seen:
                    continue
                seen.add(key)
                if not any(t in p.name.lower() for t in ("gemini", "flow", "imagen", "image", "generated", "descarga")):
                    continue
                if time.time() - p.stat().st_mtime > 1800:
                    continue
                dest = IMAGES / p.name
                if dest.exists():
                    dest = IMAGES / f"{p.stem}_{uuid.uuid4().hex[:5]}{p.suffix}"
                try:
                    dest.write_bytes(p.read_bytes())
                except OSError:
                    continue
                item = {
                    "id": dest.stem, "file": str(dest), "name": dest.name,
                    "bytes": dest.stat().st_size,
                    "mime": MIME_EXT.get(dest.suffix.lower(), "image/png"),
                    "at": time.time(), "source": "descargas",
                }
                with lock:
                    state["images"].append(item)
                log(f"Desde Descargas: {dest.name}")
        except OSError:
            pass
        stop.wait(2.0)


LOOP: asyncio.AbstractEventLoop

if __name__ == "__main__":
    main()
