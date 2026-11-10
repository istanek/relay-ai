import { AsyncLocalStorage } from "node:async_hooks";
import { db } from "./db";

export type RemoteModelTarget = { endpoint: string; model: string; origin: string };
export type RemoteModelPolicy = { localOnly: boolean; primary: RemoteModelTarget; bots: Record<string, RemoteModelTarget> };
const shared = globalThis as typeof globalThis & { relayRemoteModels?: AsyncLocalStorage<RemoteModelPolicy> };
const context = shared.relayRemoteModels ??= new AsyncLocalStorage<RemoteModelPolicy>();
export const remoteModelPolicy = () => context.getStore();
export function remotePolicyStore() {
  const handle = db();
  handle.exec(`CREATE TABLE IF NOT EXISTS remote_task_policies (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE, policy TEXT NOT NULL)`);
  return handle;
}
export function pinRemotePolicy(conversationId: string, policy: RemoteModelPolicy) {
  remotePolicyStore().prepare("INSERT INTO remote_task_policies VALUES (?,?)").run(conversationId, JSON.stringify(policy));
}
export function withRemoteModelPolicy<T>(policy: RemoteModelPolicy, work: () => T): T { return context.run(policy, work); }
/** Continue after restart must retain the same policy. Children inherit their parent's context. */
export function withRemoteConversationPolicy<T>(conversationId: string, work: () => T): T {
  if (context.getStore()) return work();
  const handle = db();
  if (!handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='remote_task_policies'").get()) return work();
  const row = handle.prepare("SELECT policy FROM remote_task_policies WHERE conversation_id=?").get(conversationId) as { policy: string } | undefined;
  return row ? context.run(JSON.parse(row.policy), work) : work();
}
export function remoteBotModel<T extends { id: string; endpoint: string; model: string }>(bot: T): T {
  const policy = context.getStore();
  if (!policy) return bot;
  const target = Object.hasOwn(policy.bots, bot.id) ? policy.bots[bot.id] : policy.primary;
  return { ...bot, endpoint: target.endpoint, model: target.model };
}
/** Before admission and before fetch, including auxiliary provider calls and redirects. */
export function assertRemoteModelRequest(endpoint: string, model: string, input: string | URL) {
  const policy = context.getStore();
  if (!policy) return;
  const url = new URL(input);
  if (url.username || url.password || ![policy.primary, ...Object.values(policy.bots)].some(target => target.endpoint === endpoint && target.model === model && target.origin === url.origin)) {
    throw new Error("This model request is outside the task's approved remote model profile. Choose another profile for a new task.");
  }
}
