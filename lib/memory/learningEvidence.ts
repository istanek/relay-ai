import type { MessageRow } from "../storage/db";
import { splitHandle } from "../prompt/observations";
import { browserCallLabel } from "../integrations/browserTypes";
import { toolSpec } from "../tools/toolRegistry";

/**
 * Whether a tool's result is text from outside the conversation, by the tool's own entry in the registry (outsideText
 * "always": a fetched page, a web or X search, an MCP server's answer, another Chrome tab, the team board, and any tool
 * the registry does not know). Such a result supports no lesson, no retirement and no procedure. It is not shown to the
 * lesson check at all, so nothing a page or a server said reaches a bot's memory through it, in the model's words or
 * as a quote. An error of such a tool is its text too.
 *
 * The browser is not counted here: its result is kept as an observation in the app's own words, as it was
 * (scopedLearningContent). Google tools need no word here: a chat with Google sources is not learned from at all.
 * What this does not cover: a result of another tool that repeats outside text, such as the output of a command the
 * model ran after reading a page.
 */
export const outsideEvidence = (tool: string): boolean => tool !== "browser" && toolSpec(tool).outsideText === "always";

/** App-derived provenance, not a classification supplied by the extraction model. */
export type LearningEvidenceScope = {
  kind: "browser" | "checks" | "workspace_file";
  action?: string;
  path?: string;
};

type Requests = ReadonlyMap<string, { name: string; arguments: string } | null>;
/** Parse each request once per finished bot run, regardless of how many excerpts it supplied. */
export function learningRequestIndex(rows: MessageRow[]): Requests {
  const calls = new Map<string, { name: string; arguments: string } | null>();
  for (const message of rows) {
    if (message.role !== "assistant" || !message.tool_calls) continue;
    try {
      for (const call of JSON.parse(message.tool_calls)) if (typeof call?.id === "string")
        calls.set(call.id, calls.has(call.id) || typeof call.function?.name !== "string" || typeof call.function.arguments !== "string"
          ? null : { name: call.function.name, arguments: call.function.arguments });
    } catch { /* Missing request metadata does not enlarge the evidence scope. */ }
  }
  return calls;
}

/** Bind a browser result to its recorded request. Duplicate/missing IDs establish no action. */
export function learningEvidenceScope(row: Pick<MessageRow, "name" | "content" | "tool_call_id">, requests?: Requests): LearningEvidenceScope | undefined {
  if (row.name === "browser") {
    const call = requests?.get(row.tool_call_id);
    let action: string | undefined;
    if (call?.name === "browser") {
      try {
        action = browserCallLabel(JSON.parse(call.arguments));
      } catch { /* Keep an unclassified browser observation. */ }
    }
    return { kind: "browser", ...(action ? { action } : {}) };
  }
  if (row.name === "verify_task") return { kind: "checks" };
  if (["read_file", "search_files", "list_files"].includes(row.name)) {
    let path: string | undefined;
    try {
      const value = JSON.parse(splitHandle(row.content).content);
      if (typeof value.path === "string" && value.path.length <= 120 && !/[\r\n\0]/.test(value.path)) path = value.path;
    } catch { /* Source tool still establishes file provenance. */ }
    return { kind: "workspace_file", ...(path ? { path } : {}) };
  }
}

/**
 * A matching quote establishes that text was observed, not that the model's
 * paraphrase follows from it. For weak evidence sources keep the observation
 * and its scope instead of storing arbitrary claims as reusable methods.
 * Multi-step guidance belongs in a source-linked procedure with fresh checks.
 */
export function scopedLearningContent(source: { tool: string; scope?: LearningEvidenceScope }, quote: string, proposed: { topic: string; note: string }): { topic: string; content: string } {
  const scope = source.scope ?? learningEvidenceScope({ name: source.tool, content: "", tool_call_id: "" });
  if (scope?.kind === "browser") {
    const action = scope.action ?? "result";
    return {
      topic: `browser ${action} observation`,
      content: `Observed browser ${action}: ${JSON.stringify(quote.trim())}. This records one action in this bot's isolated browser session; it does not establish unrecorded interactions, reload persistence or other viewport sizes.`,
    };
  }
  if (scope?.kind === "checks") return {
    topic: "recorded acceptance checks",
    content: `Recorded acceptance-check excerpt: ${JSON.stringify(quote.trim())}. Only the recorded checks apply. File text, visibility and page-load checks do not establish interactive behavior, reload persistence or mobile layout.`,
  };
  if (scope?.kind === "workspace_file") return {
    topic: scope.path ? `file evidence: ${scope.path}`.slice(0, 60) : "workspace file evidence",
    content: `Observed workspace file${scope.path ? ` ${scope.path}` : " content"}: ${JSON.stringify(quote.trim())}. This source is a workspace file, not a saved Shared project knowledge note or proof of runtime behavior.`,
  };
  return { topic: proposed.topic, content: proposed.note.trim() };
}
