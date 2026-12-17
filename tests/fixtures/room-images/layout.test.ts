import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { agentRoomCatalog } from "../../../src/main/market/agentRoomCatalog.js";
import { installAgentRoom, removeAgentRoom } from "../../../src/main/market/agentRoomImages.js";
import { inspectRoomAssets } from "../../../src/main/market/jobRoom/room.js";

const inputs = process.env.AGENC_ROOM_IMAGE_INPUTS;
const release = process.env.AGENC_ROOM_IMAGE_RELEASE;
const group = process.env.AGENC_ROOM_IMAGE_GROUP;
const selected = (pin: { group: string }) => !group || pin.group === group;
for (const cpu of ["x64", "arm64"]) {
  it.skipIf(!inputs || !release)(
    `installs pinned ${cpu} release files over loopback`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "verified-room-images-"));
      const files = new Map(agentRoomCatalog(cpu, {}).filter(selected).map((pin) => [pin.delta.name, pin.delta.bytes]));
      const requests: string[] = [];
      const server = createServer((req, res) => {
        const name = req.url?.slice(1) ?? "";
        const size = files.get(name);
        if (!size) return void res.writeHead(404).end();
        requests.push(name);
        res.writeHead(200, { "content-length": size });
        createReadStream(join(release!, basename(name))).pipe(res);
      });
      try {
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing port.");
        const catalog = agentRoomCatalog(cpu, {
          AGENC_AGENT_ROOM_FILES_URL: `http://127.0.0.1:${address.port}`,
        });
        expect(catalog).toHaveLength(8);
        const pins = catalog.filter(selected);
        expect(pins).toHaveLength(group === "acp" ? 4 : group ? 1 : 8);
        const base = pins[0]!.base;
        for (const name of [base.kernel.file, base.rootfs.file, "manifest.json"])
          await copyFile(join(inputs!, base.arch, "base", name), join(dir, name));
        for (const pin of pins) {
          await installAgentRoom({ assetsDir: dir, pin, fetch });
          const room = inspectRoomAssets(join(dir, pin.group), pin.arch, pin.target);
          expect((await stat(join(room.dir, room.rootfs))).size).toBe(pin.target.rootfs.bytes);
          expect(JSON.parse(await readFile(join(room.dir, "manifest.json"), "utf8"))).toEqual(
            pin.imageManifest,
          );
        }
        expect(new Set(requests)).toEqual(new Set(files.keys()));
        expect(requests).toHaveLength(group ? 1 : 5);
        for (const pin of pins) await removeAgentRoom(dir, pin);
        expect((await stat(join(dir, base.rootfs.file))).size).toBe(base.rootfs.bytes);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );
}
