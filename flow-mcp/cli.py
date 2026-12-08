#!/usr/bin/env python3
"""CLI del MCP de Flow. Mismas funciones que las herramientas, sin cliente MCP."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import client  # noqa: E402


def show(doc) -> None:
    print(json.dumps(doc, ensure_ascii=False, indent=2))


def trim_dump(doc: dict, max_chars: int) -> dict:
    d = doc.get("dump")
    if isinstance(d, dict):
        for clave in ("html", "toolbar"):
            valor = d.get(clave)
            if isinstance(valor, str) and len(valor) > max_chars:
                d[clave] = valor[:max_chars]
                doc["truncated"] = True
    return doc


def main() -> int:
    ap = argparse.ArgumentParser(description="Flow MCP por línea de comandos")
    sub = ap.add_subparsers(dest="cmd", required=True)

    sub.add_parser("status")
    sub.add_parser("state")
    sub.add_parser("inspect")
    p = sub.add_parser("dump"); p.add_argument("--max", type=int, default=20000)
    sub.add_parser("menu")
    p = sub.add_parser("open"); p.add_argument("--url", default="")

    p = sub.add_parser("settings")
    p.add_argument("--model", default="")
    p.add_argument("--aspect", default="")

    p = sub.add_parser("model"); p.add_argument("name")
    p = sub.add_parser("aspect"); p.add_argument("ratio")
    p = sub.add_parser("write"); p.add_argument("text", nargs="+")
    sub.add_parser("submit")
    sub.add_parser("clear")
    sub.add_parser("focus")

    p = sub.add_parser("generate")
    p.add_argument("prompt", nargs="+")
    p.add_argument("--model", default="")
    p.add_argument("--aspect", default="")
    p.add_argument("--quality", default="2k")
    p.add_argument("--wait", type=int, default=600)
    p.add_argument("--image", default="")
    p.add_argument("--destino", default="")
    p.add_argument("--no-panel", action="store_true")
    p.add_argument("--no-aspect-in-prompt", action="store_false", dest="aspect_in_prompt", default=True)
    p.add_argument("--no-auto-open", action="store_false", dest="auto_open", default=True)
    p.add_argument("--async", action="store_true", dest="no_wait")

    p = sub.add_parser("wait"); p.add_argument("id"); p.add_argument("--seconds", type=int, default=180)
    p = sub.add_parser("result"); p.add_argument("id"); p.add_argument("--seconds", type=int, default=0)
    sub.add_parser("tasks")
    sub.add_parser("images")
    p = sub.add_parser("image"); p.add_argument("id")
    p = sub.add_parser("capture"); p.add_argument("--max", type=int, default=4); p.add_argument("--quality", default="2k"); p.add_argument("--destino", default="")
    p = sub.add_parser("click"); p.add_argument("x", type=int); p.add_argument("y", type=int)
    p = sub.add_parser("eval"); p.add_argument("code", nargs="+")
    p = sub.add_parser("dom"); p.add_argument("selector"); p.add_argument("--limit", type=int, default=20)
    p = sub.add_parser("command"); p.add_argument("kind"); p.add_argument("--params", default="{}"); p.add_argument("--wait", type=int, default=30)
    p = sub.add_parser("log"); p.add_argument("-n", type=int, default=80)
    sub.add_parser("restart")

    a = ap.parse_args()

    if a.cmd == "status": show(client.status())
    elif a.cmd == "state": show(client.state())
    elif a.cmd == "inspect": show(client.inspect())
    elif a.cmd == "dump": show(trim_dump(client.dump(), a.max))
    elif a.cmd == "menu": show(client.menu())
    elif a.cmd == "open": show(client.open_url(a.url))
    elif a.cmd == "settings": show(client.settings(a.model, a.aspect))
    elif a.cmd == "model": show(client.set_model(a.name))
    elif a.cmd == "aspect": show(client.set_aspect(a.ratio))
    elif a.cmd == "write": show(client.write(" ".join(a.text)))
    elif a.cmd == "submit": show(client.submit())
    elif a.cmd == "clear": show(client.clear())
    elif a.cmd == "focus": show(client.focus())
    elif a.cmd == "generate":
        show(client.generate(" ".join(a.prompt), model=a.model, aspect=a.aspect,
                             quality=a.quality, wait_seconds=a.wait, image=a.image,
                             aspect_in_prompt=a.aspect_in_prompt, no_panel=a.no_panel,
                             wait=not a.no_wait, destino=a.destino, auto_open=a.auto_open))
    elif a.cmd == "wait": show(client.wait_result(a.id, timeout=a.seconds))
    elif a.cmd == "result": show(client.result(a.id, wait=a.seconds))
    elif a.cmd == "tasks": show(client.tasks())
    elif a.cmd == "images": show(client.images())
    elif a.cmd == "image": show(client.image(a.id))
    elif a.cmd == "capture": show(client.capture(a.max, a.quality, destino=a.destino))
    elif a.cmd == "click": show(client.click(a.x, a.y))
    elif a.cmd == "eval": show(client.eval_js(" ".join(a.code)))
    elif a.cmd == "dom": show(client.dom(a.selector, limit=a.limit))
    elif a.cmd == "command": show(client.cmd(a.kind, wait=a.wait, **json.loads(a.params)))
    elif a.cmd == "log": show(client.log(a.n))
    elif a.cmd == "restart": show(client.restart())
    else:
        ap.print_help()
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
