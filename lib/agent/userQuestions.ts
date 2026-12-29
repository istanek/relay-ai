import { randomUUID } from "node:crypto";

export type UserQuestion = { id: string; conversationId: string; runId: string; question: string; options: string[] };
type Pending = { prompt: UserQuestion; resolve: (answer: string) => void };
const host = globalThis as typeof globalThis & { __relayQuestions?: Map<string, Pending> };
const pending = () => host.__relayQuestions ??= new Map<string, Pending>();

export function pendingQuestion(conversationId: string, runId: string) {
  const prompt = pending().get(runId)?.prompt;
  return prompt?.conversationId === conversationId ? prompt : undefined;
}

// A reply chooses a displayed option or supplies a different answer. It never grants permission to run an action.
export function answerQuestion(conversationId: string, runId: string, id: string, reply: unknown) {
  const entry = pending().get(runId);
  if (!entry || entry.prompt.id !== id || entry.prompt.conversationId !== conversationId) return false;
  const answer = typeof reply === "string" ? reply.trim()
    : typeof reply === "number" && Number.isInteger(reply) ? entry.prompt.options[reply] : undefined;
  if (!answer || answer.length > 2000) return false;
  pending().delete(runId);
  entry.resolve(answer);
  return true;
}

type Pause = () => { signal: AbortSignal; resume: () => void };
export async function askUser(conversationId: string, runId: string, args: Record<string, unknown>, pause: Pause, step?: AbortSignal) {
  const question = typeof args.question === "string" ? args.question.trim() : "";
  const options = Array.isArray(args.options) ? args.options.map(value => typeof value === "string" ? value.trim() : "") : [];
  if (!question || question.length > 500 || options.length < 2 || options.length > 5 ||
    options.some(value => !value || value.length > 100 || /[\r\n]/.test(value)) || new Set(options).size !== options.length) {
    throw new Error("Ask one short question with two to five distinct, single-line options.");
  }
  if (pending().has(runId)) throw new Error("A question is already waiting for an answer.");
  const prompt = { id: randomUUID(), conversationId, runId, question, options };
  const clock = pause();
  const signal = step ? AbortSignal.any([step, clock.signal]) : clock.signal;
  let abort: () => void;
  try {
    const answer = await new Promise<string>((resolve, reject) => {
      abort = () => {
        pending().delete(runId);
        reject(signal.reason);
      };
      signal.throwIfAborted();
      signal.addEventListener("abort", abort, { once: true });
      pending().set(runId, { prompt, resolve });
    });
    return { result: { question, answer }, detail: "Received your answer" };
  } finally {
    signal.removeEventListener("abort", abort!);
    if (pending().get(runId)?.prompt === prompt) pending().delete(runId);
    clock.resume();
  }
}
