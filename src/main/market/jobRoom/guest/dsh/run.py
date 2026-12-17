"""Relay dsh over the ACP room channel and gate its Market command tickets."""
import http.server
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading

sys.path.insert(0, str(Path(__file__).resolve().parent))
import base
import toolroom
from gateway import Gateway


def run():
    Path("/proc/sys/kernel/yama/ptrace_scope").write_text("2")
    command = Path("/run/command").read_text()
    if re.fullmatch(r"# model check [0-9a-f]{32}", command.partition("\n")[0]):
        return base.run()
    if command.strip() != "acp-job dsh":
        return 1
    toolroom.programs["dsh"] = "/agent/node"
    tool_socket = toolroom.prepare()
    ready = toolroom.CONTROL / "ready"
    ready.mkdir()
    os.chown(ready, 1001, 1001)
    ready.chmod(0o711)
    gateway = http.server.HTTPServer(("127.0.0.1", 18321), Gateway)
    gateway.agent = "dsh"
    stdin, writer = os.pipe()
    reader, stdout = os.pipe()
    for fd in (writer, reader):
        os.fchmod(fd, 0)
    cli = subprocess.Popen(base.JOB + ["/usr/bin/python3", "-I", "/agent/start.py"],
                           env=base.ENV, cwd="/work", stdin=stdin, stdout=stdout,
                           stderr=subprocess.DEVNULL, close_fds=True)
    os.close(stdin)
    os.close(stdout)
    supervise = toolroom.start(tool_socket, cli.pid, "dsh", base.ENV, (writer, reader, gateway.fileno()))
    gateway.verify_request = lambda conn, address: address[0] == "127.0.0.1" and supervise({"peer": address[1]})
    channel = base.become_relay()
    gateway.channel = channel
    threading.Thread(target=gateway.serve_forever, daemon=True).start()
    with os.fdopen(writer, "wb") as sink, os.fdopen(reader, "rb") as source:
        reply = channel.exchange({"acp": "start"})
        while True:
            if "toolGrant" in reply:
                grant = reply["toolGrant"]
                if not supervise({"grant": grant}):
                    return 1
                # Only a validated, single-use ticket can reach the isolated command user.
                (ready / grant["ticket"]).touch(exist_ok=False)
            if "send" in reply:
                sink.write(json.dumps(reply["send"], separators=(",", ":")).encode() + b"\n")
                sink.flush()
            if reply.get("done") is True:
                if not supervise({"release": True}):
                    return 1
                print('{"complete":true}')
                return 0
            line = source.readline(base.SLOT + 1)
            if len(line) > base.SLOT or not line.endswith(b"\n"):
                return 1
            reply = channel.exchange({"acp": "message", "message": json.loads(line)})


if __name__ == "__main__":
    try:
        sys.exit(run())
    except Exception:
        sys.exit("The room agent could not finish.")
