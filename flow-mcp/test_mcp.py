import asyncio
import json
import sys
from pathlib import Path

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


async def main() -> int:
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
