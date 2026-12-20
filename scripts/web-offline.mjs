// Loaded by the test Node command only. Neither --check nor Market leaves the fixture.
globalThis.fetch = async (url, init) => {
  if (url === "https://agenc.ag/" && init.method === "HEAD") return new Response(null);
  if (url !== "https://agenc.ag/tasks/feed.json") throw new Error("Unexpected fetch");
  return Response.json({ items: [{
    id: "A".repeat(43), status: "open", deadlineUnix: 4070952000,
    title: "Review <strong>this file</strong>", rewardLamports: "1000000",
    rewardMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    url: "javascript:alert(1)",
  }] });
};

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const unknownSize = fs.existsSync("test.disk-unknown");
if (unknownSize || fs.existsSync("test.disk-full")) {
  const statfs = fs.statfsSync;
  fs.statfsSync = (...args) => ({ ...statfs(...args), blocks: unknownSize ? 0 : 100, bfree: 0, bavail: 0 });
  syncBuiltinESMExports();
}
