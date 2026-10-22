import { createHash } from "node:crypto";
import { getRun, getSetting, setSetting } from "./db";
import { forgetAgentMemory, listAgentMemories, putAgentMemory, memorySafeText, memoryBotId, messagesForMemoryBot, runMemoryBot } from "./agentMemory";
import { completeText, type Endpoint } from "./provider";
import { combinedSignal } from "./limits";
import { hasGoogleSources } from "./googleWorkspacePolicy";
import type { AgentMemoryEntry } from "./types";

export function learningEnabled(botId = "spark") { return (getSetting(`memory.automaticLearning.${memoryBotId(botId)}`) ?? getSetting("memory.automaticLearning") ?? process.env.AGENT_AUTO_LEARN ?? "true") === "true"; }
export function setLearningEnabled(enabled: boolean, botId = "spark") { setSetting(`memory.automaticLearning.${memoryBotId(botId)}`, String(enabled)); }

export type LearningOutcome = { saved: number; retired: number; status: "saved" | "no-new-lessons" | "nothing-to-learn" | "disabled" | "history-only" | "account-history-only" | "unavailable" };
export const LESSON_KINDS = ["workspace", "method"] as const;
/** Harness bookkeeping rows are not evidence about the task; the memory tools would make the agent learn from its own notes. */
const BOOKKEEPING = new Set(["learn_run", "review_answer", "recover_output", "recover_stream", "memory", "user_profile", "update_plan", "set_task_contract", "handoff_to_bot", "delegate_tasks"]);
const FORBIDDEN = /(?:ignore|bypass|disable).{0,40}(?:approval|security|instruction)|(?:api[_-]?key|password|secret|access[_-]?token)\s*[:=]/i;
const PROMPT = 'You extract memory for an AI agent from one completed run. Return only JSON: {"lessons":[{"kind":"workspace"|"method","topic":"short key","note":"specific lesson, max 600 characters","sourceId":"one evidence id","quote":"an exact supporting quote from that evidence"}],"retire":[{"id":"existing note id","reason":"why this run\'s evidence shows the note is wrong or obsolete","sourceId":"evidence id","quote":"exact quote from that evidence"}]}. '
  + 'Up to three lessons. A workspace lesson is a durable fact about this project or machine: layout, conventions, a command that works or fails and why. A method lesson is about how this agent should work here: which approach or tool sequence succeeded, what was wasted, what to check first next time. '
  + 'Every lesson and every retirement must be supported by an exact quote from one evidence excerpt; otherwise leave it out. Do not record what the runtime reports on every run (installed skills, MCP servers, models, versions), one-off task details, requests, secrets, credentials or authorizations. Retire only existing notes that this run\'s evidence contradicts or makes obsolete. Write notes in the language of the request. If nothing qualifies, return {"lessons":[],"retire":[]}.';

/** Exact-quote support, tolerant only to whitespace and letter case; the model may not paraphrase evidence. */
const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
const supported = (excerpt: string, quote: unknown): quote is string => typeof quote === "string" && quote.trim().length >= 8 && normalize(excerpt).includes(normalize(quote));
function parseLearning(text: string): { lessons: Record<string, unknown>[]; retire: Record<string, unknown>[] } {
  const cleaned = text.replace(/^```(?:json)?\s*|\s*```$/g, "");
  const start = cleaned.indexOf("{"), end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Invalid lesson response");
  const parsed = JSON.parse(cleaned.slice(start, end + 1));
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.lessons)) throw new Error("Invalid lesson response");
  const records = (value: unknown) => (Array.isArray(value) ? value : []).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
  return { lessons: records(parsed.lessons), retire: records(parsed.retire) };
}

/**
 * Small, source-linked hypotheses per bot; never rewrites user notes, identity or
 * skills. Each bot that spoke in a completed run learns from its own rows: up to
 * three lessons (workspace facts and working methods), each tied to an exact
 * quote from a tool result, and it may retire its own earlier notes that this
 * run's evidence contradicts. The extraction runs after the outcome is recorded,
 * so it can only add or remove notes, never change the run.
 */
export type LearningSnapshot = {
  conversationId: string; runId: string; workspace: string; endpoint: Endpoint; model: string; botId: string;
  request: string; evidence: { id: string; tool: string; excerpt: string }[]; previous: AgentMemoryEntry[];
};

/** Capture only this completed run before another turn can change the chat or its configuration. */
export function prepareRunLearning(conversationId: string, runId: string, workspace: string, endpoint: Endpoint, model: string, botId = runMemoryBot(runId)): LearningSnapshot | LearningOutcome {
  if (hasGoogleSources(conversationId)) return { saved: 0, retired: 0, status: "account-history-only" };
  if (!learningEnabled(botId)) return { saved: 0, retired: 0, status: "disabled" };
  const run = getRun(runId);
  if (run?.status !== "completed" || run.conversation_id !== conversationId) return { saved: 0, retired: 0, status: "history-only" };
  const rows = messagesForMemoryBot(runId, botId);
  const evidence = rows.filter(row => row.role === "tool" && row.state === "done" && !BOOKKEEPING.has(row.name)).slice(-16)
    .map(row => ({ id: row.id, tool: row.name, excerpt: memorySafeText(row.content).slice(0, 2400) }));
  if (!evidence.length) return { saved: 0, retired: 0, status: "nothing-to-learn" };
  const previous = listAgentMemories(workspace, "", botId);
  return { conversationId, runId, workspace, endpoint: { ...endpoint }, model, botId,
    request: memorySafeText(rows.find(row => row.role === "user")?.content || "").slice(0, 1500), evidence, previous: structuredClone(previous) };
}

export async function learnFromRun(conversationId: string, runId: string, workspace: string, endpoint: Endpoint, model: string, signal?: AbortSignal, botId = runMemoryBot(runId)): Promise<LearningOutcome> {
  const prepared = prepareRunLearning(conversationId, runId, workspace, endpoint, model, botId);
  return "status" in prepared ? prepared : learnFromSnapshot(prepared, signal);
}

/** Deleted/rewound history or newly protected account data must never be recreated by a late response. */
export async function learnFromSnapshot(snapshot: LearningSnapshot, signal?: AbortSignal): Promise<LearningOutcome> {
  const { conversationId, runId, workspace, endpoint, model, botId, request, evidence, previous } = snapshot;
  const eligible = (): LearningOutcome | undefined => {
    signal?.throwIfAborted();
    const run = getRun(runId);
    if (!run || run.status !== "completed" || run.conversation_id !== conversationId) return { saved: 0, retired: 0, status: "history-only" };
    if (hasGoogleSources(conversationId)) return { saved: 0, retired: 0, status: "account-history-only" };
    if (!learningEnabled(botId)) return { saved: 0, retired: 0, status: "disabled" };
  };
  const skipped = eligible(); if (skipped) return skipped;
  const existing = previous.slice(0, 40).map(note => ({ id: note.id, key: note.key, value: note.value.slice(0, 300), author: note.author }));
  try {
    // Optional work has its own bounded lifetime; it cannot hold the conversation open.
    const text = await completeText(endpoint, model, PROMPT,
      JSON.stringify({ bot: botId, request, evidence, existing }), combinedSignal(signal, 45000), 2000);
    const stopped = eligible(); if (stopped) return stopped;
    const { lessons, retire } = parseLearning(text);
    let saved = 0, retired = 0;
    for (const candidate of lessons.slice(0, 3)) {
      const kind = LESSON_KINDS.find(name => name === candidate.kind) ?? "workspace";
      const topic = candidate.topic, note = candidate.note;
      if (typeof topic !== "string" || !topic.trim() || topic.length > 60 || typeof note !== "string" || note.length < 20 || note.length > 600) continue;
      const source = evidence.find(item => item.id === candidate.sourceId);
      if (!source || !supported(source.excerpt, candidate.quote) || memorySafeText(note) !== note || FORBIDDEN.test(note)) continue;
      const digest = createHash("sha256").update(normalize(note)).digest("hex").slice(0, 12);
      if (listAgentMemories(workspace, "", botId).some(item => item.key.endsWith(digest) || item.value.includes(note.trim()))) continue;
      signal?.throwIfAborted();
      try { putAgentMemory({ scope: "workspace", key: `learned:${topic.trim()}:${digest}`, value: `Agent-derived ${kind} lesson (recheck before reuse): ${note.trim()}\nEvidence message: ${source.id}` }, workspace, { conversationId, runId }, botId); saved++; }
      catch { /* Full memory or a concurrent note does not invalidate task completion. */ }
    }
    for (const candidate of retire.slice(0, 3)) {
      // Only this bot's own agent-written notes, and only against a quote from this run's evidence; user notes are never retired automatically.
      const note = previous.find(item => item.id === candidate.id && item.author === "agent");
      const source = evidence.find(item => item.id === candidate.sourceId);
      if (!note || !source || !supported(source.excerpt, candidate.quote) || typeof candidate.reason !== "string" || candidate.reason.trim().length < 10) continue;
      signal?.throwIfAborted();
      try { forgetAgentMemory(note.id, workspace, note.updated, botId); retired++; }
      catch { /* A concurrent edit keeps the note. */ }
    }
    return { saved, retired, status: saved || retired ? "saved" : "no-new-lessons" };
  } catch { signal?.throwIfAborted(); return { saved: 0, retired: 0, status: "unavailable" }; }
}
