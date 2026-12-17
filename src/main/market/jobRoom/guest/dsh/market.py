"""Room-only Market MCP bridge. Redeem one approved ticket, never run input here."""
import json
from pathlib import Path
import re
import socket
import sys
import time

TOOL = {"name": "room_bash", "description": "Run a foreground job room command.",
        "inputSchema": {"type": "object", "properties": {"command": {"type": "string"}},
                        "required": ["command"], "additionalProperties": False}}


def execute(params):
    args = params["arguments"]
    if params["name"] != TOOL["name"] or set(args) != {"command"}:
        raise ValueError()
    match = re.fullmatch(r"/usr/bin/python3 -I /agent/tool\.py ([0-9a-f]{32})", args["command"])
    if not match:
        raise ValueError()
    ticket = match[1]
    # The ACP tool_call update and the stdio MCP invocation can arrive in either order.
    until = time.monotonic() + 10
    while not (Path("/run/acp-tools/ready") / ticket).exists():
        if time.monotonic() >= until:
            raise TimeoutError()
        time.sleep(.02)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.connect("/run/acp-tools/run")
        client.sendall(ticket.encode("ascii") + b"\n")
        with client.makefile("rb") as stream:
            result = json.loads(stream.readline(1024 * 1024))
    return {"content": [{"type": "text", "text": result["output"] or "Done."}],
            "isError": result["status"] != 0}


def serve():
    while line := sys.stdin.buffer.readline(1024 * 1024):
        request = json.loads(line)
        if "id" not in request:
            continue
        reply = {"jsonrpc": "2.0", "id": request["id"]}
        method = request["method"]
        if method == "initialize":
            reply["result"] = {"protocolVersion": request["params"]["protocolVersion"],
                               "serverInfo": {"name": "agenc_market", "version": "1"},
                               "capabilities": {"tools": {}}}
        elif method == "tools/list":
            reply["result"] = {"tools": [TOOL]}
        elif method == "tools/call":
            try:
                reply["result"] = execute(request["params"])
            except (KeyError, TypeError, ValueError, OSError):
                reply["error"] = {"code": -32602, "message": "The room refused this command."}
        elif method == "ping":
            reply["result"] = {}
        else:
            reply["error"] = {"code": -32601, "message": "Unavailable in this room."}
        print(json.dumps(reply), flush=True)


if __name__ == "__main__":
    serve()
