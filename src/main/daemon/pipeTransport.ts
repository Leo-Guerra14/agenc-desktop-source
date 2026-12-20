import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { AgencTransport } from "../../vendor/agenc-sdk/client.js";
import type { AgencDaemonMethod, AgencDaemonRequest, AgencDaemonResponse, JsonObject, RequestId } from "../../vendor/agenc-sdk/protocol.js";

/** A single child connection. Keep the original SSH error codes private to the transport. */
export class PipeTransport implements AgencTransport {
  #pending = new Map<RequestId, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> | null }>();
  #closed = false;
  #buffer = "";
  #stderr = "";
  #decoder = new StringDecoder("utf8");
  constructor(private readonly child: ChildProcessWithoutNullStreams,
    private readonly onNotification: (value: JsonObject) => void,
    private readonly onClose: (code: string) => void,
    private readonly options: {
      maxLine: number;
      failure: (stderr: string) => string;
      stop: () => void;
      stream: boolean;
    }) {
    child.stdout.on("data", (chunk: Buffer) => this.#read(this.#decoder.write(chunk)));
    child.stderr.on("data", (chunk: Buffer) => {
      if (!options.stream) this.#stderr = (this.#stderr + chunk.toString("utf8")).slice(-4096);
    });
    child.once("error", () => this.#fail("SSH_UNAVAILABLE"));
    child.once("close", () => this.#fail(options.failure(this.#stderr)));
    child.stdin.on("error", () => this.#fail("SSH_DISCONNECTED"));
    child.stderr.on("error", () => this.#fail("SSH_DISCONNECTED"));
    child.stdout.on("error", () => this.#fail("SSH_DISCONNECTED"));
  }
  #read(chunk: string): void {
    if (this.#closed) return;
    this.#buffer += chunk;
    let newline: number;
    while (!this.#closed && (newline = this.#buffer.indexOf("\n")) !== -1) {
      const line = this.#buffer.slice(0, newline); this.#buffer = this.#buffer.slice(newline + 1);
      if (Buffer.byteLength(line) > this.options.maxLine) { this.#fail("SSH_MESSAGE_LIMIT"); return; }
      let value: JsonObject;
      try { value = JSON.parse(line) as JsonObject; } catch { this.#fail("SSH_CORE_VERSION"); return; }
      if (!value || typeof value !== "object" || Array.isArray(value) || value.jsonrpc !== "2.0") { this.#fail("SSH_CORE_VERSION"); return; }
      if (typeof value.id === "string" || typeof value.id === "number") {
        const pending = this.#pending.get(value.id);
        if (!pending) continue;
        this.#pending.delete(value.id); if (pending.timer) clearTimeout(pending.timer); pending.resolve(value);
      } else if (typeof value.method === "string") this.onNotification(value);
    }
    if (Buffer.byteLength(this.#buffer) > this.options.maxLine) this.#fail("SSH_MESSAGE_LIMIT");
  }
  request<M extends AgencDaemonMethod>(request: AgencDaemonRequest<M>): Promise<AgencDaemonResponse<M>> {
    if (this.#closed) return Promise.reject(new Error("SSH_DISCONNECTED"));
    if (this.#pending.size >= 64 || this.#pending.has(request.id)) return Promise.reject(new Error("SSH_BUSY"));
    const line = JSON.stringify(request) + "\n";
    if (Buffer.byteLength(line) > this.options.maxLine || this.child.stdin.writableLength + Buffer.byteLength(line) > 4 * this.options.maxLine) return Promise.reject(new Error("SSH_MESSAGE_LIMIT"));
    return new Promise((resolve, reject) => {
      const timer = request.method === "message.send" || (this.options.stream && request.method === "message.stream") ? null : setTimeout(() => { this.#pending.delete(request.id); reject(new Error("SSH_TIMEOUT")); }, 30_000);
      timer?.unref();
      this.#pending.set(request.id, { resolve: (value) => resolve(value as AgencDaemonResponse<M>), reject, timer });
      this.child.stdin.write(line, (error) => { if (error) this.#fail("SSH_DISCONNECTED"); });
    });
  }
  #fail(code: string): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) { if (pending.timer) clearTimeout(pending.timer); pending.reject(new Error(code)); }
    this.#pending.clear(); this.#stderr = ""; this.#buffer = "";
    this.options.stop();
    this.onClose(code);
  }
  async close(): Promise<void> { this.#fail("SSH_DISCONNECTED"); }
}
