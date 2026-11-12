import type { ResponsePart } from "../client/responsePresentation";
import { decodeAnswerDetail } from "../agent/answerRevision";

/** Public prose only. Reasoning, tool results and tool arguments never enter the worker preview. */
export type WorkerResponse = Pick<ResponsePart, "id" | "content" | "withdrawn" | "corrected" | "reviewCorrection" | "reviewRevision">;
type Message = { id: string; run_id: string; role: string; state: string; content: string; detail: string };
const incompleteReasons: Record<string, string> = {
  rejected: "This response was not accepted as final.",
  stopped: "Stopped before the response was complete.",
  error: "The response ended with an error.",
};

/** Keep each round's identity and review state, including partial replies the provider interrupted. */
export function workerResponsePresentation(messages: readonly Message[], runId: string, limit = 20000): {
  responses: WorkerResponse[]; responsesTruncated: boolean;
} {
  const responses: WorkerResponse[] = [];
  let remaining = Math.max(0, limit), responsesTruncated = false;
  for (const message of messages) {
    if (message.run_id !== runId || message.role !== "assistant" || !["active", "done", "rejected", "stopped", "error"].includes(message.state) || !message.content.trim()) continue;
    const content = message.content.slice(0, remaining);
    remaining -= content.length;
    if (content.length < message.content.length) responsesTruncated = true;
    if (!content) continue;
    const detail = decodeAnswerDetail(message.detail), reason = detail.corrected?.slice(0, 2000);
    responses.push({ id: message.id, content, ...(incompleteReasons[message.state]
      ? { withdrawn: reason || incompleteReasons[message.state] }
      : { ...detail, ...(reason ? { corrected: reason } : {}) }) });
  }
  return { responses, responsesTruncated };
}
