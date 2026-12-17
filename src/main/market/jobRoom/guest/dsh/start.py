"""Start the pinned dsh ACP profile with a disposable home and the room gateway."""
import os
import tempfile


def start():
    if os.getuid() != 1000:
        raise ValueError("Expected the job user.")
    home = tempfile.mkdtemp(prefix="dsh-", dir="/tmp")
    env = {**os.environ, "DSH_HOME": home, "DSH_TELEMETRY_DISABLED": "1",
           "ROOM_API_KEY": "room-placeholder", "PATH": "/agent:/usr/bin:/bin"}
    args = ["/agent/node", "/agent/node_modules/@deepseek-ai/dsh/lib/bin.js",
            "acp", "--patch", "/agent/room.yml"]
    os.execve(args[0], args, env)


if __name__ == "__main__":
    start()
