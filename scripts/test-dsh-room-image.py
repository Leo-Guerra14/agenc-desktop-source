"""Small offline checks for the dsh vendor layout and scoped guest MCP server."""
import hashlib
from io import BytesIO
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

room = runpy.run_path(str(Path(__file__).with_name("build-dsh-room-image.py")))
guest = room["GUEST"]


class RoomTest(unittest.TestCase):
    def test_acp_launch(self):
        base = runpy.run_path(str(guest.parent / "agent/run.py"))
        start = runpy.run_path(str(guest / "start.py"))["start"]
        with patch.dict("os.environ", base["ENV"], clear=True), patch("os.getuid", return_value=1000), \
                patch("tempfile.mkdtemp", return_value="/tmp/dsh-test") as home, patch("os.execve") as launch:
            start()
        home.assert_called_once_with(prefix="dsh-", dir="/tmp")
        launch.assert_called_once_with(
            "/agent/node", ["/agent/node", "/agent/node_modules/@deepseek-ai/dsh/lib/bin.js",
                            "acp", "--patch", "/agent/room.yml"],
            {**base["ENV"], "DSH_HOME": "/tmp/dsh-test", "DSH_TELEMETRY_DISABLED": "1",
             "ROOM_API_KEY": "room-placeholder", "PATH": "/agent:/usr/bin:/bin"})
        self.assertFalse(any("DEEPSEEK" in name or "AGENC" in name for name in launch.call_args.args[2]))

    def test_pins(self):
        package = json.loads((room["PINS"] / "package.json").read_text())
        lock = json.loads((room["PINS"] / "package-lock.json").read_text())["packages"]
        self.assertEqual(package["dependencies"], lock[""]["dependencies"])
        for arch in ("x86_64", "aarch64"):
            node, *deps = room["archives"](arch)
            self.assertEqual(len(node[2]), 64)
            self.assertTrue(all(len(item[2]) == 128 for item in deps))
            self.assertIn("node_modules/@deepseek-ai/dsh", [item[3] for item in deps])

    def test_archive(self):
        def extract(root, name, data=b"test", damage=False):
            archive = root / "example.tgz"
            with tarfile.open(archive, "w:gz") as tgz:
                for path, content in [("package/./cli.js", b"test"), (name, data)]:
                    item = tarfile.TarInfo(path)
                    item.size = len(content)
                    tgz.addfile(item, BytesIO(content))
            digest = hashlib.sha512(archive.read_bytes()).hexdigest()
            if damage:
                archive.write_bytes(b"corrupt")
            entry = (archive.name, None, digest, "node_modules/example")
            with patch.dict(room["install"].__globals__, archives=lambda arch: [entry]):
                room["install"](root / "agent", root, "x86_64")

        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            with self.assertRaisesRegex(ValueError, "differs from its pin"):
                extract(root, "package/cli.js", damage=True)
            self.assertFalse((root / "agent").exists())
            extract(root, "package/cli.js")
            with self.assertRaisesRegex(ValueError, "Conflicting"):
                extract(root, "package/cli.js", data=b"changed")
            with self.assertRaisesRegex(ValueError, "Unexpected"):
                extract(root, "package/../escape")
            self.assertEqual((root / "agent/node_modules/example/cli.js").read_bytes(), b"test")

    def test_bridge_has_only_the_room_tool_and_refuses_raw_commands(self):
        def ask(method, params):
            request = json.dumps(dict(id=1, jsonrpc="2.0", method=method, params=params))
            response = subprocess.run([sys.executable, "-I", guest / "market.py"], text=True,
                                      input=request + "\n", capture_output=True, check=True, timeout=3)
            self.assertEqual(response.stderr, "")
            return json.loads(response.stdout)

        tools = ask("tools/list", {})["result"]["tools"]
        self.assertEqual([tool["name"] for tool in tools], ["room_bash"])
        for args in [dict(command="echo practice"), dict(command="a" * 32),
                     dict(command="/usr/bin/python3 -I /agent/tool.py " + "a" * 32, extra="unexpected")]:
            result = ask("tools/call", dict(name="room_bash", arguments=args))
            self.assertEqual(result["error"]["code"], -32602)
            self.assertNotIn(args["command"], str(result))


if __name__ == "__main__":
    unittest.main()
