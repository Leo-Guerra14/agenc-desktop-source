import type { BrowserBridge, Input, Name, PageEvent, Results } from "../../shared/web.js";

// A cookie is scoped to the hostname. The second half stays with the
// browser origin (including the port). A stream lease lives in one tab only.
const storage = "agenc-web:origin";
let proof = "";
let lease = "";
let stream: AbortController | undefined;
try { proof = localStorage.getItem(storage) ?? ""; } catch { /* private browsing */ }

async function post<K extends Name>(name: K, input: Input<K>, signal?: AbortSignal) {
  return fetch("/api/" + name, {
    method: "POST", credentials: "same-origin", mode: "same-origin", redirect: "error",
    referrerPolicy: "origin", signal,
    headers: { "content-type": "application/json", "x-agenc-proof": proof, "x-agenc-page": lease },
    body: JSON.stringify(input),
  });
}

function call<K extends keyof Results>(name: K) {
  return async (input: Input<K>): Promise<Results[K]> => {
    const page = lease;
    if (name !== "pair" && !page) throw new Error("Page disconnected");
    const result = await post(name, input, AbortSignal.timeout(60_000));
    if (page !== lease) throw new Error("Page changed");
    if (!result.ok) throw new Error("Request failed");
    const value = await result.json();
    if (page !== lease) throw new Error("Page changed");
    return value;
  };
}

export const bridge: BrowserBridge = Object.freeze({
  pair: call("pair"), state: call("state"), create: call("create"), open: call("open"),
  model: call("model"), send: call("send"), stop: call("stop"), decide: call("decide"),
  restart: call("restart"), files: call("files"), jobs: call("jobs"),
});

// The shared renderer reads these three properties. Clipboard access remains
// subject to the browser's own permissions and never travels to the host.
let timeline = false;
export function installBrowserBridge() {
  const renderer = {
    platform: "browser", get timeline() { return timeline; },
    clipboardWrite: async (text: string) => navigator.clipboard.writeText(text),
  } satisfies Pick<Window["agenc"], "platform" | "timeline" | "clipboardWrite">;
  Object.defineProperty(window, "agenc", { value: Object.freeze(renderer) });
}

export function setTimeline(value: boolean) {
  timeline = value;
  document.documentElement.classList.toggle("tl-look", value);
  document.documentElement.classList.toggle("tl-motion", value);
}

export type Connection = "connecting" | "connected" | "takeover" | "replaced" | "pair" | "offline";
export async function connect(code: string, takeover: boolean, status: (value: Connection) => void,
    receive: (event: PageEvent) => void) {
  stream?.abort();
  const controller = new AbortController();
  stream = controller;
  lease = "";
  status("connecting");
  try {
    if (code) {
      try {
        const pair = await bridge.pair({ code });
        if (controller.signal.aborted) return;
        proof = pair.proof;
      } catch {
        if (!controller.signal.aborted) status("pair");
        return;
      }
      code = "";
      try { localStorage.setItem(storage, proof); } catch { /* tab only */ }
    }
    const response = await post("connect", { takeover }, controller.signal);
    if (controller.signal.aborted) return;
    if (response.status === 409) return status("takeover");
    if (response.status === 403) return status("pair");
    if (!response.ok || !response.body) return status("offline");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    while (!controller.signal.aborted) {
      const chunk = await reader.read();
      if (controller.signal.aborted || chunk.done) break;
      buffer += chunk.value;
      let next;
      while ((next = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, next);
        buffer = buffer.slice(next + 1);
        if (!line) continue;
        const event: PageEvent = JSON.parse(line);
        if (event.kind === "connected") {
          lease = event.lease;
          status("connected");
        } else if (event.kind === "replaced") {
          lease = "";
          return status("replaced");
        } else receive(event);
      }
    }
  } catch { /* No automatic reconnect or retry of a turn or approval. */ }
  if (!controller.signal.aborted) {
    controller.abort();
    lease = "";
    status("offline");
  }
}

window.addEventListener("pagehide", () => { lease = ""; stream?.abort(); });
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
