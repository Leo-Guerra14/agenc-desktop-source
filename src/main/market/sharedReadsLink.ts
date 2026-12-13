import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { MarketCallResult } from "../../shared/market.js";
import type { PolicyView } from "./clientPolicy.js";

/**
 * Shared Market reads: prices, task lists and open-job checks that are the same for everyone are read
 * from AgenC's storefront once instead of from Solana by every install.
 *
 * Two things decide whether the wallet may use them: AgenC's server says it offers them (the policy's
 * `sharedReads`), and the person has not turned them off in Settings > Market. The wallet falls back to
 * Solana by itself for any read the storefront cannot answer, and signs nothing from storefront data
 * without reading the chain first. This file only hands the wallet the two answers.
 */

export interface SharedReadsState {
  /** The person's own switch. On unless they turned it off. */
  readonly enabled: boolean;
  /** AgenC's server offers shared reads to this install now. */
  readonly offered: boolean;
}

/** The person's switch, kept in a small file in the profile. */
export interface SharedReadsSwitch {
  enabled(): boolean;
  set(on: boolean): void;
}

export function sharedReadsFile(userDataPath: string): string {
  return path.join(userDataPath, "market-shared-reads.json");
}

export function fileSwitch(file: string): SharedReadsSwitch {
  let cached: boolean | null = null;
  const read = (): boolean => {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { enabled?: unknown };
      return parsed.enabled !== false;
    } catch {
      return true;
    }
  };
  return {
    enabled: () => (cached ??= read()),
    set: (on) => {
      cached = on;
      mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ enabled: on }), { mode: 0o600 });
      renameSync(temp, file);
    },
  };
}

export interface SharedReadsLinkDeps {
  readonly policy: { view(): PolicyView; subscribe(listener: (view: PolicyView) => void): () => void };
  readonly switch: SharedReadsSwitch;
  /** Whether the policy is read at all (AgenC's own connection, mainnet). Off it, shared reads stay off. */
  readonly onAgencConnection?: () => boolean;
}

export type WalletCall = (method: "shared.set", params: { enabled: boolean; baseUrl: string | null }) => Promise<MarketCallResult>;

const RETRY_MS = [5_000, 15_000, 60_000];
interface Attachment {
  readonly call: WalletCall;
  key: string;
  sent: boolean;
  writing: boolean;
  retries: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** Hands the wallet "may I use shared reads, and where" whenever either answer changes or the wallet starts. */
export class SharedReadsLink {
  readonly #deps: SharedReadsLinkDeps;
  #wallet: Attachment | null = null;
  #unsubscribe: (() => void) | null = null;

  constructor(deps: SharedReadsLinkDeps) {
    this.#deps = deps;
  }

  /** What the wallet should be told now. */
  desired(): { enabled: boolean; baseUrl: string | null } {
    const offered = this.#offered();
    return { enabled: offered && this.#deps.switch.enabled(), baseUrl: offered ? this.#deps.policy.view().sharedReads.baseUrl : null };
  }

  #offered(): boolean {
    return (this.#deps.onAgencConnection?.() ?? true) && this.#deps.policy.view().sharedReads.enabled;
  }

  state(): SharedReadsState {
    return { enabled: this.#deps.switch.enabled(), offered: this.#offered() };
  }

  /** A wallet is up: tell it, and keep telling it when the answers change. */
  attach(call: WalletCall): void {
    this.detach();
    this.#wallet = { call, key: "", sent: false, writing: false, retries: 0 };
    this.#unsubscribe ??= this.#deps.policy.subscribe(() => { void this.push(); });
    void this.push();
  }

  detach(): void {
    clearTimeout(this.#wallet?.timer);
    this.#wallet = null;
  }

  stop(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.detach();
  }

  setEnabled(on: boolean): SharedReadsState {
    this.#deps.switch.set(on);
    void this.push();
    return this.state();
  }

  /** Serialize changes so an older write cannot overwrite a newer choice. */
  async push(): Promise<void> {
    const wallet = this.#wallet;
    if (!wallet || wallet.writing) return;
    const want = this.desired();
    const key = JSON.stringify(want);
    if (wallet.key !== key) {
      clearTimeout(wallet.timer);
      wallet.timer = undefined;
      wallet.key = key;
      wallet.sent = false;
      wallet.retries = 0;
    }
    if (wallet.sent || wallet.timer !== undefined) return;
    wallet.writing = true;
    let retryable = true;
    try {
      const answer = await wallet.call("shared.set", want);
      wallet.sent = answer.ok === true;
      if (!answer.ok) {
        retryable = answer.error.retryable ?? ["NETWORK", "BUSY", "INTERNAL", "NOT_AVAILABLE"].includes(answer.error.code);
      }
    } catch {
      // A broken connection can also reject the call.
    } finally {
      wallet.writing = false;
    }
    if (this.#wallet !== wallet) return;
    if (key !== JSON.stringify(this.desired())) return this.push();
    const delay = RETRY_MS[wallet.retries];
    if (wallet.sent || !retryable || delay === undefined) return;
    wallet.retries++;
    wallet.timer = setTimeout(() => {
      wallet.timer = undefined;
      void this.push();
    }, delay);
    wallet.timer.unref?.();
  }
}
