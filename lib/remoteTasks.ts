import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { addMessage, createConversation, db, getRun, listMessages, listRuns } from "./db";
import { taskTransaction } from "./taskSchema";
import { beginRun, stopRun } from "./runs";
import { executeRun, runAnswer } from "./execution";
import { remoteControlConfig, resolveRemoteProfile } from "./remoteControlSettings";
import { pinRemotePolicy, remotePolicyStore, withRemoteModelPolicy } from "./remoteModelPolicy";
import { pendingApprovals } from "./toolApprovals";
import { localModelChanging } from "./localModels";
import { resolveEndpoint } from "./provider";
import { maskKnownSecrets } from "./secretValues";
import { log } from "./log";

type RemoteJob = { id: string; digest: string; project_id: string; profile_id: string; conversation_id: string | null; run_id: string | null; created: number };
const shared = globalThis as typeof globalThis & { relayRemoteWork?: Set<Promise<unknown>> };
const work = shared.relayRemoteWork ??= new Set<Promise<unknown>>();
function store() {
  remotePolicyStore().exec(`CREATE TABLE IF NOT EXISTS remote_jobs (
    id TEXT PRIMARY KEY, digest TEXT NOT NULL, project_id TEXT NOT NULL, profile_id TEXT NOT NULL,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
    run_id TEXT REFERENCES runs(id) ON DELETE SET NULL, created INTEGER NOT NULL)`);
  return db();
}
export function remoteCatalog() {
  const config = remoteControlConfig();
  return { projects: config.projects.map(({ id, name, profiles }) => ({ id, name, profiles })),
    profiles: config.profiles.map(p => ({ id: p.id, name: p.name, localOnly: p.localOnly, endpoint: p.endpoint, model: p.model, bots: p.bots })),
    limits: { activeTasks: 1, automaticCloudFallback: false, approvals: "Review in Relay on the host. The connector cannot approve tools." } };
}
function job(id: string): RemoteJob {
  const row = store().prepare("SELECT * FROM remote_jobs WHERE id=?").get(id) as RemoteJob | undefined;
  if (!row) throw new Error("No such remote task.");
  // Removing a project revokes remote access to its earlier results too.
  if (!remoteControlConfig().projects.some(p => p.id === row.project_id)) throw new Error("This project is no longer available remotely.");
  return row;
}
export function remoteTaskStatus(id: string, includeResult = false) {
  const row = job(id);
  // Keep a minimal request-ID tombstone after deletion, so a delayed retry
  // cannot recreate deleted work. No prompt or answer is retained here.
  if (!row.conversation_id || !row.run_id) return { taskId: id, projectId: row.project_id, profileId: row.profile_id, status: "deleted" };
  const run = listRuns(row.conversation_id).at(-1) ?? getRun(row.run_id);
  if (!run) throw new Error("The task run is no longer available.");
  const approvals = pendingApprovals(row.conversation_id).length;
  return { taskId: id, projectId: row.project_id, profileId: row.profile_id, conversationId: row.conversation_id,
    runId: run.id, status: run.status, awaitingApproval: approvals > 0, pendingApprovals: approvals,
    endpoint: run.endpoint, model: run.model, started: run.started, ended: run.ended,
    ...(includeResult && run.status !== "running" ? { answer: maskKnownSecrets(runAnswer(listMessages(row.conversation_id), run.id)).slice(0, 64000),
      error: maskKnownSecrets(run.error).slice(0, 2000) } : {}) };
}
export function submitRemoteTask(input: { requestId: string; projectId: string; profileId: string; prompt: string }) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(input.requestId) || !input.prompt.trim() || input.prompt.length > 24000) throw new Error("Supply a stable request ID and a prompt of 1–24000 characters.");
  const config = remoteControlConfig();
  if (!config.enabled) throw new Error("Remote control is disabled.");
  const digest = createHash("sha256").update(JSON.stringify([input.projectId, input.profileId, input.prompt])).digest("hex");
  const prior = store().prepare("SELECT * FROM remote_jobs WHERE id=?").get(input.requestId) as RemoteJob | undefined;
  if (prior) {
    if (prior.digest !== digest) throw new Error("That request ID already belongs to different task content.");
    return { ...remoteTaskStatus(input.requestId), duplicate: true };
  }
  const project = config.projects.find(p => p.id === input.projectId), profile = config.profiles.find(p => p.id === input.profileId);
  if (!project || !profile || !project.profiles.includes(profile.id)) throw new Error("Choose a model profile approved for this project.");
  if (realpathSync(project.workspace) !== project.workspace) throw new Error("The approved project folder changed. Review it in Relay settings.");
  const policy = resolveRemoteProfile(profile);
  for (const target of [policy.primary, ...Object.values(policy.bots)]) if (localModelChanging(resolveEndpoint(target.endpoint).baseUrl)) throw new Error("A selected local model is loading. Retry this request after it is ready.");
  let entry!: ReturnType<typeof beginRun>;
  try { withRemoteModelPolicy(policy, () => taskTransaction(store(), () => {
    if (store().prepare("SELECT 1 FROM remote_jobs j JOIN runs r ON j.conversation_id=r.conversation_id WHERE r.status='running' LIMIT 1").get()) throw new Error("Another remote task is running. Wait or stop it before submitting another.");
    const conversation = createConversation(input.prompt.slice(0, 70), project.botId);
    pinRemotePolicy(conversation.id, policy);
    entry = beginRun(conversation.id, project.workspace, policy.primary.endpoint, policy.primary.model, undefined, { botId: project.botId });
    addMessage(conversation.id, "user", input.prompt, { runId: entry.run.id });
    store().prepare("INSERT INTO remote_jobs VALUES (?,?,?,?,?,?,?)").run(input.requestId, digest, project.id, profile.id, conversation.id, entry.run.id, Date.now());
  })); } catch (error) {
    // A transaction rollback must also release its in-memory controller/timer.
    entry?.dispose(); throw error;
  }
  // Execution belongs to the app, never to the lifetime of the MCP request/socket.
  const running = withRemoteModelPolicy(policy, () => executeRun(entry)).catch(() => {
    log("warn", "remote.execution_failed", { runId: entry.run.id });
  });
  work.add(running); void running.finally(() => work.delete(running));
  return { ...remoteTaskStatus(input.requestId), duplicate: false };
}
export function stopRemoteTask(id: string) {
  const row = job(id), current = row.conversation_id ? listRuns(row.conversation_id).at(-1) : null;
  if (current?.status === "running") stopRun(current.id);
  return remoteTaskStatus(id);
}
export async function settleRemoteTasks() { await Promise.allSettled([...work]); }
