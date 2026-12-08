#!/usr/bin/env python3
"""Lanzador de Generador Fotos.

Hace todo en un solo proceso (GeneradorFotos.exe):
  1. Levanta el puente (WebSocket 8787 + API HTTP 8788).
  2. Trabaja sobre TU Chrome, con tu perfil y la extension cargada.
  3. Abre una pestaña de Flow solo si hace falta.

Modos:
    GeneradorFotos.exe --setup     Abre chrome://extensions en tu Chrome una vez.
    GeneradorFotos.exe             Modo normal: solo el puente, sobre tu Chrome.

El navegador del puente NO usa automatización: es un Chrome normal, con perfil
propio y sin ninguna bandera de automatización. Por eso no se distingue de un Chrome común.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

# Chrome rechaza cualquier archivo que empiece con "_" dentro de la extensión.
# Sin esto, importar bridge.py deja una carpeta __pycache__ al lado.
sys.dont_write_bytecode = True

import bridge  # noqa: E402

PROFILE_MARK = "generador-fotos-profile"
FLOW_URL = "https://flow.google.com/"
EXTENSIONS_URL = "chrome://extensions/"
EXTENSION_DIR = HERE / "extension"
SETUP_MARK = ".setup_done"

CHROME_CANDIDATES = [
    r"%PROGRAMFILES%\Google\Chrome\Application\chrome.exe",
    r"%PROGRAMFILES(X86)%\Google\Chrome\Application\chrome.exe",
    r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe",
]

NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
DETACHED = 0x00000008

# Banderas normales de uso. Nada de --enable-automation ni depuración remota:
# eso es lo que delata a un navegador automatizado.
COMMON_FLAGS = [
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-features=CalculateNativeWinOcclusion",
]


def log(text: str) -> None:
    bridge.log("[lanzador] " + text)
def find_chrome() -> str | None:
    """Busca chrome.exe en las rutas típicas y en el registro."""
    for cand in CHROME_CANDIDATES:
        p = Path(os.path.expandvars(cand))
        if p.exists():
            return str(p)
    try:
        import winreg
        for root in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
            key = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe"
            try:
                with winreg.OpenKey(root, key) as k:
                    val = winreg.QueryValue(k, None)
                    if val and Path(val).exists():
                        return val
            except OSError:
                continue
    except ImportError:
        pass
    return None


def chrome_running(profile: Path) -> bool:
    """True si hay un Chrome abierto con nuestro perfil (modo --attach-chrome)."""
    ps = (
        "(Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | "
        f"Where-Object {{ $_.CommandLine -like '*{PROFILE_MARK}*' }} | Measure-Object).Count"
    )
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps],
            capture_output=True, text=True, timeout=30, creationflags=NO_WINDOW,
        )
        return int((out.stdout or "0").strip() or 0) > 0
    except Exception as exc:
        log(f"No pude comprobar Chrome: {exc}")
        return True  # ante la duda, no arranco otro


def user_chrome_open() -> bool:
    """True si el Chrome del usuario está abierto (tiene ventana)."""
    ps = ("(Get-Process chrome -ErrorAction SilentlyContinue | "
          "Where-Object { $_.MainWindowTitle } | Measure-Object).Count")
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps],
            capture_output=True, text=True, timeout=25, creationflags=NO_WINDOW,
        )
        return int((out.stdout or "0").strip() or 0) > 0
    except Exception:
        return True


def open_user_chrome() -> bool:
    """Abre Flow en el Chrome del usuario: sin banderas y con su perfil.

    Si Chrome ya esta abierto, se suma una pestaña a esa misma ventana. No se usa
    --user-data-dir ni ninguna bandera de automatizacion.
    """
    chrome = find_chrome()
    if not chrome:
        log("No encontre Chrome para abrir.")
        return False
    try:
        subprocess.Popen([chrome, FLOW_URL], creationflags=DETACHED, close_fds=True)
        log("Abrí Flow en tu Chrome (sin banderas y con tu perfil).")
        return True
    except Exception as exc:
        log(f"No pude abrir Chrome: {exc}")
        return False


def main() -> int:
    ap = argparse.ArgumentParser(description="Generador Fotos: puente sobre tu Chrome")
    ap.add_argument("--setup", action="store_true", help="abrir chrome://extensions en tu Chrome una vez")
    ap.add_argument("--ws", type=int, default=8787, help="puerto WebSocket")
    ap.add_argument("--http", type=int, default=8788, help="puerto del API")
    ap.add_argument("--data", type=str, default=None, help="carpeta de datos")
    ap.add_argument("--profile", type=str, default=None, help="(obsoleto) ya no se usa: el puente trabaja sobre tu Chrome")
    ap.add_argument("--downloads", type=str, default=str(bridge.DEFAULT_DOWNLOADS))
    ap.add_argument("--attach-chrome", action="store_true",
                    help="(Compatibilidad) Ya no abre Chrome: se usa tu Chrome con la extension.")
    ap.add_argument("--no-chrome", action="store_true", help="(Compatibilidad) Igual que sin flags: solo el puente.")
    ap.add_argument("--chrome", type=str, default=None, help="ruta a chrome.exe")
    args = ap.parse_args()

    try:
        bridge.start_in_thread(
            ws_port=args.ws, http_port=args.http, downloads=args.downloads,
            watch=True, data_dir=args.data,
        )
    except RuntimeError as exc:
        if args.setup:
            log(f"Ya hay un puente corriendo ({exc}). Sigo solo con la configuración de Chrome.")
        else:
            log(f"Ya hay una instancia corriendo ({exc}). Salgo.")
            return 0

    if args.no_chrome and not args.setup and not args.attach_chrome:
        log("Generador Fotos arriba (solo puente; tu Chrome habla por la extensión)")
        try:
            while True:
                time.sleep(3600)
        except KeyboardInterrupt:
            return 0

    if args.setup:
        chrome = args.chrome or find_chrome()
        profile = Path(args.profile) if args.profile else (bridge.ROOT / "chrome-profile")
        log("1) En extensiones: 'Modo de desarrollador' + 'Cargar descomprimida'.")
        log(f"2) Elegí: {EXTENSION_DIR}")
        log("3) Aceptá el permiso 'Depurar otros programas' (lo necesita Flow).")
        log("4) Iniciá sesión en Flow.")
        # Sin --user-data-dir ni banderas: se abre una pestaña en TU Chrome.
        if chrome:
            subprocess.Popen([chrome, EXTENSIONS_URL, FLOW_URL],
                             creationflags=DETACHED, close_fds=True)
        else:
            log("No encontre Chrome para abrir la configuracion.")
        return 0

    # Default: NO se abre ningún Chrome. El puente escucha y TU Chrome
    # (con tu sesión y la extensión cargada) es el que trabaja.
    # Si tu Chrome está cerrado, se abre solo cuando llega un pedido.
    bridge.set_chrome_hook(open_user_chrome)
    log("Generador Fotos arriba. Usa tu Chrome con la extensión.")
    log("Si tu Chrome está cerrado, se abre solo cuando pidas una imagen.")
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        return 0
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # sin consola, hay que dejar rastro en disco
        try:
            (HERE / "launcher-error.log").write_text(f"{time.ctime()} {exc!r}\n", encoding="utf-8")
        except OSError:
            pass
        raise
