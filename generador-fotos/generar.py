#!/usr/bin/env python3
"""Genera una imagen con Flow y la deja lista. Un solo comando.

Uso:
    generar.py "un faro al atardecer"                 -> imagen en el Escritorio
    generar.py "un faro al atardecer" --fondo         -> además la pone de fondo
    generar.py "..." --modelo "Nano Banana Pro" --aspecto 16:9
    generar.py --estado                               -> ¿está todo conectado?

Habla con el puente local (GeneradorFotos.exe) en http://127.0.0.1:8788.
No abre nada raro: usa tu Chrome con tu sesión, a través de la extensión.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE = "http://127.0.0.1:8788"
DESKTOP = Path.home() / "Desktop"

# La consola de Windows usa cp1252 y no puede con ⟳, ·, → ni las tildes de mis
# propios textos. Sin esto el CLI se cae justo cuando más se lo necesita.
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def api(path: str, data=None, timeout: float = 20.0):
    url = BASE + path
    if data is None:
        req = urllib.request.Request(url)
    else:
        req = urllib.request.Request(url, data=json.dumps(data).encode(), headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except Exception:
            return e.code, {"ok": False, "error": f"HTTP {e.code}"}
    except Exception as e:
        return 0, {"ok": False, "error": str(e)}


def check_state() -> int:
    st, doc = api("/doctor")
    if not doc.get("puente"):
        print("El puente no responde. Arrancalo con el acceso del Escritorio o con start-bridge.cmd.")
        print("  detalle:", doc.get("error"))
        return 1
    puente = doc["puente"]
    print("Puente: OK")
    print("Extensión:", "conectada" if puente.get("extension_connected") else "NO conectada",
          "" if puente.get("extension_connected") else f"(hace {puente.get('segundos_desde_ultima_conexion')} s que no aparece)")
    print("Pendientes:", puente.get("pendientes") or "ninguno")
    print("Pedidos última hora:", puente.get("pedidos_ultima_hora"), "/", puente.get("tope_por_hora"))
    print("Imágenes guardadas:", puente.get("imagenes_guardadas"))
    if doc.get("problemas"):
        print("\nProblemas:")
        for x in doc["problemas"]:
            print("  -", x)
    if doc.get("pasos"):
        print("\nQué hacer:")
        for x in doc["pasos"]:
            print("  ", x)
    return 0 if doc.get("ok") else 1


def a_formato_de_fondo(path: Path) -> Path:
    """Windows pone el fondo con BMP/JPG/PNG: el WebP de Flow a veces no lo acepta.

    Solo se convierte para el fondo; el archivo original queda como vino de Flow.
    """
    if path.suffix.lower() in (".png", ".jpg", ".jpeg", ".bmp"):
        return path
    try:
        from PIL import Image  # type: ignore
        destino = path.with_suffix(".png")
        with Image.open(path) as im:
            im.convert("RGB").save(destino, "PNG")
        return destino
    except Exception as e:
        print("  (no pude convertirlo a PNG para el fondo:", e, ")")
        return path


def set_wallpaper(path: Path) -> bool:
    """Pone la imagen de fondo con el API de Windows (sin tocar el registro)."""
    ps = f'''
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W {{
  [DllImport("user32.dll", CharSet=CharSet.Auto)]
  public static extern int SystemParametersInfo(int uAction, int uParam, string lpvParam, int fuWinIni);
}}
"@
[W]::SystemParametersInfo(20, 0, "{path}", 3)
'''
    try:
        out = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, timeout=60)
        return out.returncode == 0
    except Exception:
        return False


def main() -> int:
    ap = argparse.ArgumentParser(description="Genera una imagen con Flow y la deja lista.")
    ap.add_argument("prompt", nargs="?", help="qué querés generar")
    ap.add_argument("--modelo", default="Nano Banana Pro",
                    help="Nano Banana Pro | Nano Banana 2.1 | Nano Banana 2 Lite")
    ap.add_argument("--aspecto", default="16:9", help="16:9 | 4:3 | 1:1 | 3:4 | 9:16")
    ap.add_argument("--sin-panel", action="store_true",
                        help="no toca el panel de ajustes (deja cero clics sinteticos en la pagina)")
    ap.add_argument("--sin-aspecto-en-prompt", action="store_false", dest="aspecto_en_prompt",
                        default=True,
                        help="no agrega la proporcion al prompt (Flow la toma mejor asi)")
    ap.add_argument("--calidad", "--resolucion", default="2k", choices=["1k", "2k", "1K", "2K"],
                    help="resolución de descarga: 1k o 2k (por defecto: 2k)")
    ap.add_argument("--espera", type=int, default=1200,
                    help="segundos máximos de espera (Flow encola: Nano Banana Pro pasa de 5 min)")
    ap.add_argument("--fondo", action="store_true", help="además la pone de fondo de pantalla")
    ap.add_argument("--escritorio", action="store_true", default=True, help=argparse.SUPPRESS)
    ap.add_argument("--sin-escritorio", action="store_false", dest="escritorio",
                    help="no copiarla al Escritorio")
    ap.add_argument("--estado", "--doctor", action="store_true", dest="estado",
                    help="diagnóstico: dice qué falta si algo no anda")
    args = ap.parse_args()

    if args.estado or not args.prompt:
        return check_state()

    st, r = api("/flow/generate", {
        "prompt": args.prompt,
        "model": args.modelo,
        "aspect": args.aspecto,
    "aspecto_en_prompt": args.aspecto_en_prompt,
    "no_panel": args.sin_panel,
        "quality": args.calidad.lower(),
        "wait_seconds": args.espera,
    })
    if not r.get("ok"):
        print("No se pudo encolar:", r.get("error"))
        if r.get("pending_id"):
            print("  Esperá a que termine", r["pending_id"], "y probá de nuevo.")
        return 1

    tid = r["id"]
    print(f"Pedido enviado ({tid}). Esperando a Flow…")
    t0 = time.time()
    visto = None
    res = None
    while time.time() - t0 < args.espera + 90:
        # Long-poll: el puente contesta EN CUANTO hay resultado. Antes se consultaba
        # cada 6 s y eso sumaba hasta 6 s al final de cada pedido.
        _, chk = api(f"/result?id={tid}&wait=15", timeout=40)
        if chk.get("finished"):
            res = chk
            break
        _, tasks = api("/tasks")
        pend = [t for t in (tasks.get("pending") or []) if t.get("id") == tid]
        estado = pend[0].get("status") if pend else None
        if estado and estado != visto:
            print(f"  [{int(time.time() - t0)}s] {estado}")
            visto = estado

    if res is None:
        _, res = api(f"/result?id={tid}")
    if not res.get("ok"):
        print("Falló:", res.get("error"))
        if res.get("avisos"):
            print("  avisos:", res["avisos"])
        return 1

    imgs = res.get("images") or []
    if not imgs:
        print("Terminó pero no encontré imágenes:", res.get("imageError") or res.get("error"))
        return 1

    primera = Path(imgs[0]["file"])
    destino = primera
    if args.escritorio:
        destino = DESKTOP / primera.name
        try:
            shutil.copy2(primera, destino)
            print("Imagen en el Escritorio:", destino)
        except Exception as e:
            print("No pude copiarla al Escritorio:", e)
            destino = primera
    print("Original:", primera)

    if res.get("avisos"):
        print("Avisos:", res["avisos"])

    if args.fondo:
        if set_wallpaper(a_formato_de_fondo(destino)):
            print("Fondo de pantalla actualizado.")
        else:
            print("No pude cambiar el fondo; la imagen igual está guardada.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
