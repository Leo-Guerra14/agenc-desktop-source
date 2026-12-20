import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Call, Chat, Input, Model, PageEvent, WebState } from "../../shared/web.js";
import { AgencClient } from "../../vendor/agenc-sdk/client.js";
import { promptEventFromNotification, sessionIdFromNotification, type AgencPromptEvent } from "../../vendor/agenc-sdk/events.js";
import { isJsonObject, type JsonObject } from "../../vendor/agenc-sdk/protocol.js";
import { NON_PUBLIC_DAEMON_METHOD } from "../daemon-methods.js";
import { PipeTransport } from "../daemon/pipeTransport.js";
import { durableSessionId, findRollout, resumeSourceProof } from "../daemon/sessionFiles.js";
import { inspectTurnNotification, toUiTurnEventFromNotification } from "../turn-notification.js";
import { normalizeLegacyTranscript, normalizeTranscriptV2 } from "../transcript-snapshot.js";
import { secret } from "./access.js";
import { providerEnvOverrides } from "../providerEnvOverrides.js";
import { models } from "./machine.js";

export interface Launch {
  folderProblem?: string | undefined;
  commandNotice?: string | undefined;
  node: string;
  cli: string;
  folder: string;
  state: string;
  env: NodeJS.ProcessEnv;
}

// Only these project tools can be dispatched. Freeze the mode and require
// an ask rule even for reads that Core would normally permit automatically.
const tools = ["exec_command", "FileRead", "Edit", "MultiEdit", "Write", "Glob", "Grep", "AskUserQuestion"];

async function guardTools(client: AgencClient, sessionId: string) {
  const request = client.request.bind(client) as unknown as (
    method: typeof NON_PUBLIC_DAEMON_METHOD.sessionPermissionRule, params: JsonObject,
  ) => Promise<JsonObject>;
  let rules: unknown[] = [];
  for (const rule of tools) {
    const result = await request(NON_PUBLIC_DAEMON_METHOD.sessionPermissionRule,
      { sessionId, operation: "add", behavior: "ask", rule });
    if (result.sessionId !== sessionId || !isJsonObject(result.sessionRules)) throw new Error("Cannot verify approvals");
    rules = Array.isArray(result.sessionRules.ask) ? result.sessionRules.ask : [];
  }
  if (!tools.every(name => rules.includes(name))) throw new Error("Missing approval rules");
}

type Ask = Extract<AgencPromptEvent, { type: "permission_request" }>;
interface Turn {
  id: string;
  sessionId: string;
  clientMessageId: string;
  turnId?: string;
  stopping: boolean;
  epoch: number;
  cancelSent: boolean;
  stopTimer?: NodeJS.Timeout;
  seen: Set<string>;
  asks: Map<string, Ask>;
}

export class Core {
  readonly #db: DatabaseSync;
  readonly #live = new Map<string, string>();
  readonly #models: Model[];
  #client?: AgencClient;
  #child?: ChildProcessWithoutNullStreams;
  #exited: Promise<void> = Promise.resolve();
  #status: WebState["core"] = "stopped";
  #turn?: Turn;
  #busy = false;
  #epoch = 0;
  #v2 = false;

  constructor(private readonly launch: Launch, private readonly emit: (event: PageEvent) => void,
      private readonly containsSecret: (value: unknown) => boolean) {
    this.#models = models(launch.env);
    // Only the web host's ids for this folder. Never adopt a terminal chat,
    // a child agent or another project's authority from a global listing.
    this.#db = new DatabaseSync(join(launch.state, "chats.db"));
    this.#db.exec(`CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY, folder TEXT NOT NULL, provider TEXT NOT NULL,
      model TEXT NOT NULL, title TEXT NOT NULL, updated INTEGER NOT NULL)`);
  }

  #statusChanged(status: WebState["core"]) {
    this.#status = status;
    this.emit({ kind: "core", status });
  }

  start() {
    if (this.#child || this.#status !== "stopped") throw new Error("Already running");
    const { node, cli, folder, env } = this.launch;
    const child = spawn(node, [cli, "daemon", "start", "--foreground", "--stdio"], {
      cwd: folder, env, shell: false, detached: false, stdio: "pipe",
    });
    this.#child = child;
    this.#statusChanged("starting");
    this.#exited = new Promise(resolve => child.once("close", () => {
      this.#epoch++;
      this.#live.clear();
      clearTimeout(this.#turn?.stopTimer);
      this.#turn = undefined;
      this.#child = undefined;
      this.#client = undefined;
      this.#statusChanged("stopped");
      resolve();
    }));
    const transport = new PipeTransport(child, message => this.#notification(message), () => {}, {
      maxLine: 16 * 1024 * 1024, stream: true, failure: () => "Core stopped",
      stop: () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.stdin.end();
        const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
        timer.unref();
        child.once("close", () => clearTimeout(timer));
      },
    });
    const client = new AgencClient({ transport, clientName: "agenc-desktop-web" });
    this.#client = client;
    void client.initialize().then(result => {
      if (this.#client !== client) return;
      const methods = result.capabilities["daemon.methods"];
      this.#v2 = isJsonObject(methods) && methods["session.transcript.v2"] === true;
      this.#statusChanged("ready");
    }).catch(() => client.close());
  }

  async close() {
    this.disconnect();
    await this.#client?.close();
    await this.#exited;
    this.#db.close();
  }

  disconnect() {
    this.#epoch++;
    // The next page can arrive before the previous request or cancel completes.
    if (this.#status === "ready" && (this.#busy || this.#turn)) this.#statusChanged("finishing");
    if (this.#turn) this.#stop(this.#turn);
  }

  #resumeAfterDisconnect() {
    if (this.#status === "finishing" && !this.#turn && !this.#busy) this.#statusChanged("ready");
  }

  #stop(turn: Turn) {
    turn.stopping = true;
    // A disconnected page cannot wait for an unreported turn id or a
    // missing cancel reply. Retire this client if it fails to settle.
    turn.stopTimer ??= setTimeout(() => {
      if (this.#turn === turn) void this.#client?.close();
    }, 5000).unref();
    for (const [pendingId, ask] of turn.asks) {
      turn.asks.delete(pendingId);
      this.emit({ kind: "resolved", pendingId });
      this.#deny(turn, ask);
    }
    // A stop before turn_started is deferred, never sent as a session-wide cancel.
    if (!turn.cancelSent && turn.turnId) {
      turn.cancelSent = true;
      void this.#client?.request("session.cancelTurn", {
        sessionId: turn.sessionId, expectedTurnId: turn.turnId,
      }).catch(() => { if (this.#turn === turn) void this.#client?.close(); });
    }
  }

  #deny(turn: Turn, ask: Ask) {
    void this.#client?.request("tool.deny", {
      sessionId: turn.sessionId, requestId: ask.requestId, reason: "Declined",
    }).catch(() => {});
  }

  async #decide(input: Input<"decide">) {
    const turn = this.#turn;
    const ask = turn?.asks.get(input.pendingId);
    if (!turn || turn.stopping || !ask || !this.#client) throw new Error("Expired approval");
    const { allow, pendingId, answers } = input;
    if (answers && (!allow || ask.toolName !== "AskUserQuestion")) throw new Error("Invalid decision");
    // Consume first, even on a failed response. Never retry a grant.
    turn.asks.delete(pendingId);
    this.emit({ kind: "resolved", pendingId });
    const ids = { sessionId: turn.sessionId, requestId: ask.requestId };
    if (allow) {
      await this.#client.request("tool.approve", {
        ...ids, scope: "once",
        ...(answers && isJsonObject(ask.input) ? { askUserQuestionInput: { ...ask.input, answers } } : {}),
      });
    } else await this.#client.request("tool.deny", { ...ids, reason: "denied in AgenC Desktop" });
    return null;
  }

  #notification(message: JsonObject) {
    const turn = this.#turn;
    if (!turn || sessionIdFromNotification(message) !== turn.sessionId) return;
    const raw = inspectTurnNotification(message);
    if (raw.clientMessageId && raw.clientMessageId !== turn.clientMessageId) return;
    if (turn.turnId && raw.turnId && raw.turnId !== turn.turnId) return;
    const event = promptEventFromNotification(message);
    if (raw.clientMessageId === turn.clientMessageId) turn.turnId ??= raw.turnId;
    if (event?.type === "permission_request") {
      if (turn.seen.has(event.requestId)) return;
      turn.seen.add(event.requestId);
      if (turn.stopping || !turn.turnId || raw.turnId !== turn.turnId || event.kind ||
          !event.toolName || !tools.includes(event.toolName) || this.containsSecret(event.input)) {
        this.#deny(turn, event);
      } else {
        const pendingId = secret();
        turn.asks.set(pendingId, event);
        this.emit({ kind: "permission", permission: { ...event, requestId: pendingId, pendingId, sessionId: turn.id } });
      }
    }
    if (turn.stopping) return this.#stop(turn);
    if (event?.type === "elicitation_request" || event?.type === "gap") return this.#stop(turn);
    // message.stream publishes both the record of a delta and its live chunk.
    if (raw.eventType === "agent_message_delta") return;
    const ui = toUiTurnEventFromNotification(raw, event, { timeline: true });
    if (ui && ["text_delta", "message_committed", "tool_call", "tool_result", "reasoning", "plan_update"].includes(ui.type)) {
      this.emit({ kind: "event", event: ui });
    }
  }

  #state(): WebState {
    const chats = this.#db.prepare("SELECT id, provider, model, title FROM chats WHERE folder=? ORDER BY updated DESC")
      .all(this.launch.folder) as Chat[];
    return {
      ...(this.launch.folderProblem ? { folderProblem: this.launch.folderProblem } : {}),
      ...(this.launch.commandNotice ? { commandNotice: this.launch.commandNotice } : {}),
      core: this.#status, folder: this.launch.folder, models: this.#models, chats,
      timeline: process.env.AGENC_DESKTOP_TIMELINE !== "0" };
  }

  #chat(id: string): Chat {
    const row = this.#db.prepare("SELECT id, provider, model, title FROM chats WHERE folder=? AND id=?")
      .get(this.launch.folder, id) as Chat | undefined;
    if (!row) throw new Error("Unknown chat");
    return row;
  }

  #save(chat: Chat): Chat {
    this.#db.prepare("INSERT OR REPLACE INTO chats VALUES (?, ?, ?, ?, ?, ?)")
      .run(chat.id, this.launch.folder, chat.provider, chat.model, chat.title, Date.now());
    return chat;
  }

  #selection({ provider, model }: Model): Model {
    const choice = this.#models.find(item => item.provider === provider && item.model === model);
    if (!choice) throw new Error("Unknown model");
    return choice;
  }

  async #create(client: AgencClient, choice: Model, resumeId?: string) {
    const cwd = this.launch.folder;
    const home = join(this.launch.state, "core");
    const runtimeOptions = {
      simpleMode: false, lightMode: false, dangerouslyBypassApprovalsAndSandbox: false, stdinDataMode: false,
      remoteMode: false, allowUntrustedHooks: false, pluginStorageRoot: join(home, "plugins"),
    };
    let params: JsonObject;
    if (resumeId) {
      // Core can restore a saved conversation during startup. Only reattach
      // the exact durable id already recorded for this project.
      const current = await client.attachAgent(resumeId).catch(() => undefined);
      if (current?.attach.sessionIds.length) {
        if (current.attach.agentId !== resumeId || current.attach.sessionIds.length !== 1) throw new Error("Ambiguous chat");
        await guardTools(client, current.attach.sessionIds[0]);
        this.#live.set(resumeId, current.attach.sessionIds[0]);
        return resumeId;
      }
      const { rolloutPath } = await findRollout(join(home, "projects"), [resumeId]);
      if (!rolloutPath) throw new Error("Missing history");
      params = { resumeSessionId: resumeId, resumeRolloutPath: rolloutPath,
        resumeSourceProof: await resumeSourceProof(rolloutPath, cwd) };
    } else params = { objective: "Interactive session", deferInitialTurn: true, unattendedAllow: [] };
    const agent = await client.spawnAgent({ ...params, cwd, provider: choice.provider,
      // Core clears omitted session variables. Keep the key and its endpoint
      // together in the private pipe, using the same rules as Desktop.
      envOverrides: providerEnvOverrides(this.launch.env),
      toolPolicy: { enabledTools: tools, frozenPermissionMode: true },
      ...(choice.model !== "default" && { model: choice.model }), permissionMode: "default", runtimeOptions });
    const { attach } = await client.attachAgent(agent.agentId);
    const sessionId = agent.sessionId ?? attach.sessionIds[0];
    if (!sessionId || !attach.sessionIds.includes(sessionId) || attach.agentId !== agent.agentId) throw new Error("Attachment changed");
    const id = resumeId ?? durableSessionId({ sessionId, agentId: agent.agentId });
    if (!/^[\w-]{1,160}$/.test(id)) throw new Error("Invalid conversation");
    await guardTools(client, sessionId);
    this.#live.set(id, sessionId);
    return id;
  }

  #finish(turn: Turn, code: number) {
    if (this.#turn !== turn) return;
    clearTimeout(turn.stopTimer);
    this.#turn = undefined;
    if (turn.epoch === this.#epoch) this.emit({ kind: "finished", code: turn.stopping ? 130 : code });
    else this.#resumeAfterDisconnect();
  }

  async call(call: Exclude<Call, { name: "connect" | "pair" | "files" | "jobs" }>) {
    if (call.name === "state") return this.#state();
    if (this.launch.folderProblem) throw new Error(this.launch.folderProblem);
    if (call.name === "restart") { this.start(); return null; }
    const client = this.#client;
    if (!client || this.#status !== "ready") throw new Error("Core stopped");
    if (call.name === "decide") return this.#decide(call.input);
    if (call.name === "stop") {
      if (!this.#turn || call.input.id !== this.#turn.id) throw new Error("No matching turn");
      this.#stop(this.#turn);
      return null;
    }
    if (this.#turn || this.#busy) throw new Error("Chat busy");
    this.#busy = true;
    const epoch = this.#epoch;
    try {
      if (call.name === "create") {
        const choice = this.#selection(call.input);
        const id = await this.#create(client, choice);
        return this.#save({ id, title: "New chat", ...choice });
      }
      const chat = this.#chat(call.input.id);
      if (!this.#live.has(chat.id)) await this.#create(client, this.#selection(chat), chat.id);
      const sessionId = this.#live.get(chat.id);
      if (!sessionId || epoch !== this.#epoch) throw new Error("Page changed");
      if (call.name === "open") {
        if (this.#v2) {
          const snapshot = await client.request("session.transcript.v2", { sessionId });
          return { ...normalizeTranscriptV2(sessionId, snapshot), sessionId: chat.id };
        }
        const { messages } = await client.request("session.transcript", { sessionId });
        return normalizeLegacyTranscript(chat.id, messages);
      }
      if (call.name === "model") {
        const choice = this.#selection(call.input);
        const request = client.request.bind(client) as unknown as (name: typeof NON_PUBLIC_DAEMON_METHOD.sessionSetModel, params: JsonObject) => Promise<JsonObject>;
        const response = await request(NON_PUBLIC_DAEMON_METHOD.sessionSetModel, { sessionId, ...choice });
        if (response.applied !== true) throw new Error("Model unavailable");
        return this.#save({ ...chat, ...choice });
      }
      const text = call.input.text;
      this.#save({ ...chat, title: chat.title === "New chat" ? text.trim().split("\n")[0].slice(0, 80) : chat.title });
      const turn: Turn = { id: chat.id, sessionId, epoch, clientMessageId: randomUUID(),
        seen: new Set(), asks: new Map(), stopping: false, cancelSent: false };
      this.#turn = turn;
      this.emit({ kind: "submitted", id: chat.id, operationId: turn.clientMessageId, text });
      void client.request("message.stream", {
        sessionId, clientMessageId: turn.clientMessageId, content: text, ifBusy: "reject",
      }).then(result => this.#finish(turn, result.terminal?.code ?? 0), () => this.#finish(turn, 1));
      return null;
    } finally {
      this.#busy = false;
      this.#resumeAfterDisconnect();
    }
  }
}
