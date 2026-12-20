import type { TranscriptSnapshot } from "../../shared/types.js";
import type { PageEvent } from "../../shared/web.js";
import { createSessionProjection, isTurnBusy, reduceSessionProjection, type SessionProjection } from "../src/sessionProjection.js";
import { isTimelineOnlyEvent, reduceTranscriptSnapshot, reduceTurnExtras, type ExtrasState } from "../src/turnExtras.js";

interface ChatView {
  id: string;
  projection: SessionProjection;
  extras: ExtrasState;
}

export function emptyChat(snapshot?: TranscriptSnapshot): ChatView {
  if (!snapshot) return { id: "", projection: createSessionProjection({ hydration: { status: "ready", buffered: [] } }), extras: {} };
  const requestId = snapshot.sessionId;
  const loading = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId });
  return { id: requestId, extras: reduceTranscriptSnapshot({}, snapshot),
    projection: reduceSessionProjection(loading, { type: "hydrate_succeeded", requestId, snapshot }) };
}

// The stream, including the submitted prompt, is ordered. Do not insert a
// second local echo when the HTTP response and the first delta race.
export function project(view: ChatView, message: PageEvent): ChatView {
  const { id: sessionId, projection, extras } = view;
  const receivedAt = Date.now();
  if (message.kind === "core" && message.status === "stopped" && isTurnBusy(projection.turn)) {
    return project(view, { kind: "finished", code: 130 });
  }
  if (message.kind === "submitted") {
    const { id, operationId, text } = message;
    const ids = { operationId, clientMessageId: operationId };
    const pending = reduceSessionProjection(projection, {
      type: "submit_requested", ...ids, itemId: operationId, content: text, submittedAt: receivedAt,
    });
    return { id, extras, projection: reduceSessionProjection(pending, { type: "admission_received",
      admission: { ...ids, accepted: true, acceptedAt: new Date(receivedAt).toISOString() }, receivedAt }) };
  }
  const { operationId, turnId } = projection.turn;
  if (!operationId) return view;
  if (message.kind === "event") {
    const { event } = message;
    const envelope = { operationId, clientMessageId: operationId, event };
    return { id: sessionId,
      extras: reduceTurnExtras(extras, { kind: "turn-event", sessionId, ...envelope }, receivedAt),
      projection: isTimelineOnlyEvent(event) ? projection :
        reduceSessionProjection(projection, { type: "live_event", envelope, receivedAt }),
    };
  }
  if (message.kind === "finished") {
    const exitCode = message.code;
    const result = { exitCode, finalMessage: "",
      stopReason: exitCode === 0 ? "completed" : exitCode === 130 ? "stopped" : "errored" } as const;
    const fields = { operationId, ...(turnId && { turnId }), result };
    return { id: sessionId,
      extras: reduceTurnExtras(extras, { kind: "turn-result", sessionId, ...fields }, receivedAt),
      projection: reduceSessionProjection(projection, { type: "turn_result", ...fields, receivedAt }),
    };
  }
  return view;
}
