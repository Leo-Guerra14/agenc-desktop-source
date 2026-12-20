import { createRoot } from "react-dom/client";
import { EmptyState } from "../src/components/Onboarding.js";
import { applyTheme, loadSettings } from "../src/settings.js";
import type { PageEvent } from "../../shared/web.js";
import { connect, installBrowserBridge, type Connection } from "./bridge.js";
import { WebApp } from "./WebApp.js";
import "../chatStyles.js";
import "./page.css";

let code = location.hash.slice(1);
history.replaceState(null, "", "/");
installBrowserBridge();
applyTheme(loadSettings());
const root = createRoot(document.getElementById("root")!);
let receive: ((message: PageEvent) => void) | undefined;

function show(status: Connection) {
  receive = undefined;
  if (status === "connected") {
    root.render(<WebApp subscribe={callback => { receive = callback; }} />);
    return;
  }
  const offer = status === "takeover" || status === "replaced";
  const message = {
    connecting: "Connecting…",
    takeover: "AgenC is open on another page. Taking over stops its current reply.",
    replaced: "Another page took over this chat.",
    pair: "Press Enter in the terminal or send SIGUSR2 for a new address.",
    offline: "The connection to AgenC closed.",
  }[status];
  root.render(<div className="app web-status"><EmptyState tagline={<p role="status">{message}</p>}
    below={(offer || status === "offline") && <button className="btn-primary"
      onClick={() => start("", offer)}>{offer ? "Take over" : "Reconnect"}</button>} /></div>);
}

function start(value: string, takeover: boolean) {
  void connect(value, takeover, show, event => receive?.(event));
}

start(code, false);
code = "";
