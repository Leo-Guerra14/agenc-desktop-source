import { z } from "zod";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { searchComposerFiles } from "../composerFiles.js";
import type { Job } from "../../shared/web.js";

// Reuse Desktop's bounded, ignore-aware index. Verify names even for tracked,
// deleted or replaced files. There is no browser endpoint for their contents.
export async function projectFiles(root: string, query: string): Promise<string[]> {
  const { paths } = await searchComposerFiles(root, query);
  const names: string[] = [];
  for (const path of paths) {
    const parts = path.split("/");
    if (parts.some(p => !p || p.startsWith(".") || /[\\\x00-\x1f]|\.vault\.json$|keypair.*\.json$/i.test(p))) continue;
    let current = root;
    for (const [i, part] of parts.entries()) {
      current = join(current, part);
      const stat = await lstat(current).catch(() => undefined);
      if (stat?.isFile() && i === parts.length - 1) names.push(path);
      if (!stat?.isDirectory()) break;
    }
  }
  return names;
}

const FEED = "https://agenc.ag/tasks/feed.json";
const MAX_FEED = 1_048_576;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

// Feed amounts are decimal strings in the mint's base units, even for USDC.
// Never infer a mint from a price or use a destination supplied in a job.
const item = z.object({
  id: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
  title: z.string().min(1).max(1024),
  status: z.literal("open"),
  rewardLamports: z.string().regex(/^\d{1,20}$/),
  rewardMint: z.literal(USDC).nullable(),
  deadlineUnix: z.number().int().positive().max(8_640_000_000_000),
});

function job(value: unknown): Job[] {
  const result = item.safeParse(value);
  if (!result.success || result.data.deadlineUnix * 1000 <= Date.now()) return [];
  const { id, title, rewardLamports, rewardMint, deadlineUnix } = result.data;
  const digits = rewardMint === USDC ? 6 : 9;
  const amount = rewardLamports.padStart(digits + 1, "0");
  const fraction = amount.slice(-digits).replace(/0+$/, "").padEnd(2, "0");
  return [{
    title: title.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, " "),
    reward: amount.slice(0, -digits) + "." + fraction + (rewardMint === USDC ? " USDC" : " SOL"),
    end: new Date(deadlineUnix * 1000).toISOString(),
    url: "https://agenc.ag/tasks/" + id,
  }];
}

export async function market(load: typeof fetch = fetch): Promise<Job[]> {
  const response = await load(FEED, { redirect: "error", signal: AbortSignal.timeout(6000) });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_FEED) {
    await response.body?.cancel();
    throw new Error("Market unavailable");
  }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of response.body) {
    if ((size += part.byteLength) > MAX_FEED) throw new Error("Feed too large");
    parts.push(Buffer.from(part));
  }
  const data: unknown = JSON.parse(Buffer.concat(parts).toString());
  const { items } = z.object({ items: z.array(z.unknown()).max(1000) }).parse(data);
  return items.flatMap(job).slice(0, 100);
}
