import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/**
 * The durable identity of a conversation.
 *
 * The daemon mints a live-registry id per process (`session_<uuid>`) and files
 * the conversation on disk under a durable thread id (`conv-...`), exposed as
 * the row's `agentId`. The app used the live id as the conversation's
 * identity, so every daemon restart minted a new one for the same
 * conversation: the title, group, pin and order stored against it were lost,
 * rows folded or swapped, and cached ids addressed a dead daemon.
 *
 * Gated on the ephemeral side rather than the durable one: only a row whose
 * own id is a live-registry id can be rewritten. A persisted row already
 * carries its durable id, and a child thread whose `agentId` is its parent
 * must keep its own.
 */
export function durableSessionId(row: {
  readonly sessionId: string;
  readonly agentId?: string;
}): string {
  if (!row.sessionId.startsWith("session_")) return row.sessionId;
  const agentId = row.agentId;
  return typeof agentId === "string" &&
    agentId.length > 0 &&
    agentId !== row.sessionId &&
    !agentId.startsWith("agent_")
    ? agentId
    : row.sessionId;
}

export async function findRollout(projectsRoot: string, candidates: readonly string[]) {
  for (const project of await readdir(projectsRoot).catch(() => [])) {
    for (const candidate of candidates) {
      const sessionDir = join(projectsRoot, project, "sessions", candidate);
      const files = await readdir(sessionDir).catch(() => []);
      const rollouts = files
        .filter(
          (file) => file.startsWith("rollout-") && file.endsWith(".jsonl"),
        )
        .sort();
      const newest = rollouts.at(-1);
      if (newest !== undefined) {
        return { rolloutPath: join(sessionDir, newest), resumeId: candidate };
      }
    }
  }
  return { rolloutPath: undefined, resumeId: undefined };
}

export async function resumeSourceProof(rolloutPath: string, cwd: string) {
  // Core checks this proof against exact (bigint) file ids. NTFS ids pass
  // 2^53, where a plain number rounds, and Core refused the reopen of any
  // Windows chat whose rollout or folder had such an id.
  const [rolloutStat, cwdStat, rolloutBytes] = await Promise.all([
    stat(rolloutPath, { bigint: true }),
    stat(cwd, { bigint: true }),
    readFile(rolloutPath),
  ]);
  return {
    dev: rolloutStat.dev.toString(10),
    ino: rolloutStat.ino.toString(10),
    size: rolloutStat.size.toString(10),
    sha256: createHash("sha256").update(rolloutBytes).digest("hex"),
    cwdDev: cwdStat.dev.toString(10),
    cwdIno: cwdStat.ino.toString(10),
  };
}
