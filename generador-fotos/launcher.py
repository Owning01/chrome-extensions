#!/usr/bin/env python3
"""Lanzador de Generador Fotos.

Hace todo en un solo proceso (GeneradorFotos.exe):
  1. Levanta el puente (WebSocket 8787 + API HTTP 8788).
  2. Mantiene un Chrome propio, con las páginas de generación, fuera de tu vista.
  3. Reinicia Chrome si se cierra.

Modos:
    GeneradorFotos.exe --setup     Abre el Chrome del puente para configurarlo una vez.
    GeneradorFotos.exe             Modo normal: Chrome oculto y siempre disponible.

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
GEMINI_URL = "https://gemini.google.com/app"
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
    """Abre Chrome tal cual lo abrirías vos: tu perfil, sin banderas, con Flow listo.

    No usa --user-data-dir ni ninguna opción de automatización: es tu Chrome normal.
    """
    if user_chrome_open():
        return False
    chrome = find_chrome()
    if not chrome:
        log("No encontré Chrome para abrir.")
        return False
    try:
        subprocess.Popen([chrome, GEMINI_URL], creationflags=DETACHED, close_fds=True)
        log("Chrome estaba cerrado: lo abrí con tu perfil (sin banderas).")
        return True
    except Exception as exc:
        log(f"No pude abrir Chrome: {exc}")
        return False


def launch_chrome(chrome: str, profile: Path, setup: bool = False) -> None:
    profile.mkdir(parents=True, exist_ok=True)
    args = [chrome, f"--user-data-dir={profile}", *COMMON_FLAGS]
    if setup:
        args += ["chrome://extensions", GEMINI_URL]
    else:
        # Ventana real pero fuera de pantalla: Chrome renderiza normal y nadie la ve.
        args += ["--window-position=-3200,-3200", "--window-size=1280,900", GEMINI_URL]
    try:
        subprocess.Popen(args, creationflags=DETACHED, close_fds=True)
        log("Chrome " + ("de configuración abierto" if setup else "oculto arrancado"))
    except Exception as exc:
        log(f"No pude abrir Chrome: {exc}")


def kill_chrome(profile: Path) -> bool:
    """Cierra el Chrome del puente. Devuelve True si cerró alguno."""
    ps = (
        "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | "
        f"Where-Object {{ $_.CommandLine -like '*{PROFILE_MARK}*' }} | "
        "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
    )
    try:
        subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps],
            capture_output=True, text=True, timeout=40, creationflags=NO_WINDOW,
        )
        return True
    except Exception as exc:
        log(f"No pude cerrar Chrome: {exc}")
        return False


def lock_path(profile: Path) -> Path:
    return profile / ".setup_lock"


def setup_mode(chrome: str, profile: Path) -> None:
    log("=== MODO CONFIGURACIÓN (una sola vez) ===")
    log("1) En la pestaña de extensiones: activá 'Modo de desarrollador' y 'Cargar descomprimida'.")
    log(f"2) Elegí esta carpeta: {EXTENSION_DIR}")
    log("   Chrome va a pedir aceptar el permiso 'Depurar otros programas'.")
    log("   Sin ese permiso, Flow no puede generar (necesita una tecla real).")
    log("3) Iniciá sesión en Gemini y en Flow con tu cuenta.")
    log("4) Cerrá esa ventana de Chrome. El puente sigue solo con Chrome oculto.")
    profile.mkdir(parents=True, exist_ok=True)
    lock_path(profile).write_text(str(time.time()), encoding="utf-8")
    if chrome_running(profile):
        log("Cerrando el Chrome oculto para abrir la ventana de configuración...")
        kill_chrome(profile)
        time.sleep(4)  # espera a que se libere el perfil
    launch_chrome(chrome, profile, setup=True)
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        log("Fin del modo configuración")


def supervise(chrome: str, profile: Path) -> None:
    checks = 0
    warned = False
    while True:
        try:
            lock = lock_path(profile)
            if lock.exists():
                if chrome_running(profile):
                    # Configuración en curso: no me meto.
                    time.sleep(20)
                    continue
                # La ventana de configuración ya se cerró.
                try:
                    lock.unlink()
                except OSError:
                    pass
                log("Configuración terminada. Sigo con Chrome oculto.")
                warned = False
            if not chrome_running(profile):
                launch_chrome(chrome, profile, setup=False)
            if not warned and not bridge.state["ws_connected"] and checks >= 8:
                warned = True
                log("Ojo: Chrome está abierto pero la extensión no se conectó.")
                log("Corré GeneradorFotos.exe --setup para instalarla e iniciar sesión.")
            checks += 1
            time.sleep(20)
        except KeyboardInterrupt:
            log("Cortando por pedido del usuario")
            return
        except Exception as exc:
            log(f"Error en la supervisión: {exc}")
            time.sleep(20)


def main() -> int:
    ap = argparse.ArgumentParser(description="Generador Fotos: puente + Chrome oculto")
    ap.add_argument("--setup", action="store_true", help="configurar el Chrome del puente una vez")
    ap.add_argument("--ws", type=int, default=8787, help="puerto WebSocket")
    ap.add_argument("--http", type=int, default=8788, help="puerto del API")
    ap.add_argument("--data", type=str, default=None, help="carpeta de datos")
    ap.add_argument("--profile", type=str, default=None, help="perfil de Chrome del puente")
    ap.add_argument("--downloads", type=str, default=str(bridge.DEFAULT_DOWNLOADS))
    ap.add_argument("--attach-chrome", action="store_true",
                    help="Corre Chrome con perfil propio (para configurar). Por defecto no abre Chrome.")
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
        log("4) Iniciá sesión en Gemini y en Flow.")
        setup_mode(chrome, profile)
        return 0

    if args.attach_chrome:
        chrome = args.chrome or find_chrome()
        profile = Path(args.profile) if args.profile else (bridge.ROOT / "chrome-profile")
        log(f"Chrome: {chrome}")
        log(f"Perfil: {profile}")
        log("Se abre el Chrome propio del puente.")
        supervise(chrome, profile)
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
