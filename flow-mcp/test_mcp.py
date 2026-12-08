import asyncio
import json
import sys
import tempfile
import time
from pathlib import Path

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

sys.path.insert(0, str(Path(__file__).resolve().parent))
import client  # noqa: E402


def run_unit_tests() -> None:
    assert client.normalize_model("pro") == "Nano Banana Pro"
    assert client.normalize_model("2.1") == "Nano Banana 2.1"
    assert client.normalize_model("lite") == "Nano Banana 2 Lite"

    assert client.normalize_aspect("vertical") == ("9:16", None)
    assert client.normalize_aspect("cuadrado") == ("1:1", None)
    assert client.normalize_aspect("16:9") == ("16:9", None)
    _, err = client.normalize_aspect("21:9")
    assert err is not None

    assert client._slug_aspecto("16:9", "landscape photo") == ""
    assert client._slug_aspecto("16:9", "a lighthouse") == "Horizontal 16:9 composition. "
    assert client._slug_aspecto("9:16", "vertical tower") == ""

    assert client.generate("")["ok"] is False
    assert client.generate("test", aspect="21:9")["ok"] is False

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        sample_bytes = b"RIFF1234WEBP"
        file_dest = tmp_path / "salida.webp"
        saved_file = client._guardar_en_destino(sample_bytes, "image/webp", file_dest)
        assert saved_file == file_dest and saved_file.is_file()

        dir_dest = tmp_path / "carpeta"
        saved_in_dir = client._guardar_en_destino(sample_bytes, "image/webp", dir_dest)
        assert saved_in_dir.parent == dir_dest and saved_in_dir.is_file()

    print("UNIT TESTS: OK")


async def main() -> int:
    run_unit_tests()

    t0 = time.time()
    st_settle = client.settle(max_wait=30.0)
    dt = time.time() - t0
    assert dt < 15.0, f"settle tardo demasiado ante error: {dt:.1f}s"
    print(f"SETTLE FAST-FAIL: OK ({dt:.2f}s, error={st_settle.get('_error')!r})")

    server = str(Path(__file__).with_name("server.py"))
    params = StdioServerParameters(command=sys.executable, args=[server])
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            tools = await session.list_tools()
            print("TOOLS", len(tools.tools))
            print(", ".join(t.name for t in tools.tools))
            res = await session.call_tool("status", {})
            print("STATUS isError:", res.isError)
            texto = "".join(getattr(c, "text", "") for c in res.content)
            doc = json.loads(texto)
            print("STATUS ok:", doc.get("ok"), "extension:", doc.get("health", {}).get("extension_connected"))
            res2 = await session.call_tool("state", {})
            texto2 = "".join(getattr(c, "text", "") for c in res2.content)
            print("STATE isError:", res2.isError, "chars:", len(texto2))
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
