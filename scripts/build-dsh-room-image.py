"""Vendor pinned Node and dsh archives, or build a dsh room entirely offline."""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
from urllib.request import urlopen

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("builder", Path(__file__).with_name("build-agent-room-image.py"))
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
PINS = builder.ROOT / "packaging/job-room-dsh"
NODE = json.loads((PINS / "binaries.json").read_text())
GUEST = builder.GUEST.parent / "dsh"


def archives(arch):
    cpu = NODE[arch]["cpu"]
    name = f"node-v{NODE['node']}-linux-{cpu}.tar.xz"
    yield name, f"https://nodejs.org/dist/v{NODE['node']}/{name}", NODE[arch]["sha256"], None
    packages = json.loads((PINS / "package-lock.json").read_text())["packages"]
    if packages["node_modules/@deepseek-ai/dsh"]["version"] != packages[""]["dependencies"]["@deepseek-ai/dsh"]:
        raise ValueError("Unpinned dsh.")
    for dest, entry in sorted(packages.items()):
        if not dest or any(value not in entry.get(field, [value]) for field, value in
                           (("os", "linux"), ("cpu", cpu), ("libc", "glibc"))):
            continue
        # No office previews or speech in the headless ACP profile.
        if entry.get("optional") and dest.startswith(("node_modules/@deepseek-ai/libreoffice-kit-",
                                                       "node_modules/sherpa-onnx-")):
            continue
        url = entry["resolved"]
        method, encoded = entry["integrity"].split("-", 1)
        if (not dest.startswith("node_modules/") or ".." in Path(dest).parts or method != "sha512"
                or not url.startswith("https://registry.npmjs.org/")):
            raise ValueError("Invalid locked dependency.")
        digest = base64.b64decode(encoded, validate=True).hex()
        yield digest + ".tgz", url, digest, dest


def verify(file, expected):
    with file.open("rb") as data:
        if hashlib.file_digest(data, "sha512" if len(expected) == 128 else "sha256").hexdigest() != expected:
            raise ValueError("Archive differs from its pin: " + file.name)


def fetch(vendor, arch):
    vendor.mkdir(parents=True, exist_ok=True)

    def download(item):
        name, url, expected, _ = item
        target = vendor / name
        if not target.exists():
            with tempfile.TemporaryDirectory(dir=vendor) as scratch:
                copy = Path(scratch) / name
                with urlopen(url, timeout=90) as response, copy.open("xb") as out:
                    shutil.copyfileobj(response, out)
                verify(copy, expected)
                copy.rename(target)
        verify(target, expected)

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(download, {item[0]: item for item in archives(arch)}.values()))


def install(agent, vendor, arch):
    # Use npm's locked layout. No lifecycle scripts, installers or native builds.
    for name, _, expected, dest in archives(arch):
        archive = vendor / name
        verify(archive, expected)
        with tarfile.open(archive) as release:
            if dest is None:
                binary = release.getmember(name.removesuffix(".tar.xz") + "/bin/node")
                with release.extractfile(binary) as src, (agent / "node").open("xb") as out:
                    shutil.copyfileobj(src, out)
                (agent / "node").chmod(0o755)
                continue
            for member in release:
                if member.isdir():
                    continue
                path = Path(member.name)
                if not member.isfile() or path.is_absolute() or ".." in path.parts or len(path.parts) < 2:
                    raise ValueError("Unexpected npm archive member: " + member.name)
                target = agent / dest / Path(*path.parts[1:])
                target.parent.mkdir(parents=True, exist_ok=True)
                # Some upstream tarballs (agent-base) spell the same file with and
                # without "./". Permit only identical copies, never an overwrite.
                if target.exists():
                    with release.extractfile(member) as src:
                        if target.read_bytes() != src.read():
                            raise ValueError("Conflicting npm archive member: " + member.name)
                    continue
                with release.extractfile(member) as src, target.open("xb") as out:
                    shutil.copyfileobj(src, out)
                target.chmod(0o755 if member.mode & 0o111 else 0o644)


def build(base, vendor, dest, arch):
    def populate(agent):
        install(agent, vendor, arch)
        for name in ("run.py", "start.py", "market.py", "room.yml"):
            shutil.copyfile(GUEST / name, agent / name)
        for name, target in (("agent/init", "init"), ("agent/run.py", "base.py"),
                             ("acp/toolroom.py", "toolroom.py"), ("acp/run.py", "gateway.py")):
            shutil.copyfile(builder.GUEST.parent / name, agent / target)
        (agent / "init").chmod(0o755)

    previous = os.umask(0o022)
    try:
        builder.build(base, None, dest, arch, None, populate=populate)
    finally:
        os.umask(previous)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("arch", choices=("x86_64", "aarch64"))
    parser.add_argument("vendor", type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--fetch", action="store_true", help="Download and verify the locked archives only.")
    mode.add_argument("--build", nargs=2, type=Path, metavar=("BASE", "DEST"))
    args = parser.parse_args()
    if args.fetch:
        fetch(args.vendor, args.arch)
    else:
        build(args.build[0], args.vendor, args.build[1], args.arch)
