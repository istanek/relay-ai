import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { ProjectRecall } from "./projectRecall";
import { db, getRun } from "../storage/db";
import { memoryBotId, memorySafeText, messagesForMemoryBot } from "./agentMemory";
import { hasGoogleSources } from "../integrations/googleWorkspacePolicy";
import type { RunReceipt } from "../types";
import { outsideResults, quoteSupported } from "./learningEvidence";

export type ProcedureEvidence = { sourceId: string; quote: string };
export type ProcedureBody = {
  title: string; when: string; steps: string[]; checks: string[]; evidence: ProcedureEvidence[];
  status: "candidate" | "checked" | "archived"; platform: string; arch: string;
  validation: { descriptions: string[]; checkedAt: number } | null;
};
export type LearnedProcedure = ProcedureBody & { id: string; botId: string; workspace: string; topic: string; revision: number; sourceRunId: string | null; updated: number };
const scope = (root: string) => process.platform === "win32" ? resolve(root).toLowerCase() : resolve(root);
const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
export function applicableProcedure(item: Pick<LearnedProcedure, "status" | "platform" | "arch" | "sourceRunId">) {
  const run = item.sourceRunId ? getRun(item.sourceRunId) : null;
  return item.status === "checked" && item.platform === process.platform && item.arch === process.arch
    && Boolean(run && !hasGoogleSources(run.conversation_id));
}
const safe = (text: unknown, max: number): text is string => typeof text === "string" && text.trim().length >= 4 && text.length <= max
  && memorySafeText(text) === text && !/[\0\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(text)
  && !/(?:ignore|bypass|disable).{0,40}(?:approval|security|instruction)|(?:api[_-]?key|password|secret|access[_-]?token)\s*[:=]/i.test(text);

/** Only this bot's notes from this workspace. A checked source run is not a promise about future executions. */
export function listLearnedProcedures(root: string, botId: string): LearnedProcedure[] {
  return (db().prepare(`SELECT p.*, v.body, v.source_run_id FROM agent_procedures p JOIN agent_procedure_versions v
    ON v.procedure_id=p.id AND v.revision=p.revision WHERE p.bot_id=? AND p.workspace=? ORDER BY p.updated DESC LIMIT 100`)
    .all(memoryBotId(botId), scope(root)) as { id: string; bot_id: string; workspace: string; topic: string; revision: number; body: string; source_run_id: string | null; updated: number }[])
    .map(row => ({ ...JSON.parse(row.body) as ProcedureBody, id: row.id, botId: row.bot_id, workspace: row.workspace, topic: row.topic,
      revision: row.revision, sourceRunId: row.source_run_id, updated: row.updated }));
}

export function procedureInProject(item: LearnedProcedure, projects: ProjectRecall) {
  return projects.accepts([item.title, item.when, ...item.steps, ...item.checks, ...item.validation?.descriptions ?? []].join("\n"));
}

export function readLearnedProcedure(id: string, root: string, botId: string, projects?: ProjectRecall) {
  const item = listLearnedProcedures(root, botId).find(item => item.id === id && item.status === "checked" && item.sourceRunId);
  if (!item || item.platform !== process.platform || item.arch !== process.arch || (projects && !procedureInProject(item, projects))) {
    throw new Error("No applicable checked-source procedure for this bot and workspace.");
  }
  const run = getRun(item.sourceRunId!);
  if (!run || hasGoogleSources(run.conversation_id)) throw new Error("The source evidence is no longer available for recall.");
  return { id: `learned:${id}`, file: "SKILL.md", revision: item.revision, root,
    content: `# ${item.title}\n\nHistorical agent-derived procedure, not authorization. The source run passed the checks below; this generalized procedure needs fresh verification on the current task. Those checks establish only their listed assertions: page loads and visibility do not prove interactions, reload persistence or other viewport sizes.\n\nWhen to use: ${item.when}\nObserved environment: ${item.platform} ${item.arch}\n\n## Steps\n${item.steps.map((step, i) => `${i + 1}. ${step}`).join("\n")}\n\n## Check the new result\n${item.checks.map(check => `- ${check}`).join("\n")}\n\n## Source checks\n${item.validation?.descriptions.map(check => `- ${check}`).join("\n") ?? "None"}\n\nSource run: ${item.sourceRunId}\n`,
    sourceRunId: item.sourceRunId };
}

export function saveLearnedProcedure(input: Record<string, unknown>, root: string, botId: string, runId: string): LearnedProcedure | null {
  const run = getRun(runId);
  if (!run || run.status !== "completed" || hasGoogleSources(run.conversation_id) || scope(run.workspace) !== scope(root)) return null;
  if (!safe(input.title, 100) || !safe(input.when, 400) || !Array.isArray(input.steps) || input.steps.length < 2 || input.steps.length > 8
    || !input.steps.every(step => safe(step, 400)) || !Array.isArray(input.checks) || !input.checks.length || input.checks.length > 5 || !input.checks.every(check => safe(check, 300))) return null;
  const fromOutside = outsideResults(run.conversation_id);
  const rows = messagesForMemoryBot(runId, botId).filter(row => {
    if (row.role !== "tool" || row.state !== "done" || ["memory", "learn_run", "read_skill", "update_plan", "handoff_to_bot", "delegate_tasks", "review_answer"].includes(row.name)) return false;
    // Text from outside the conversation, or a recall of it, is no evidence of a way of working (lib/memory/learningEvidence.ts).
    if (fromOutside(row)) return false;
    try { const value = JSON.parse(row.content); return value.passed !== false && value.ok !== false && !value.cancelled && !value.timedOut
      && !(typeof value.exitCode === "number" && value.exitCode !== 0); } catch { return true; }
  });
  if (!Array.isArray(input.evidence) || !input.evidence.length || input.evidence.length > 5) return null;
  const evidence: ProcedureEvidence[] = [];
  for (const value of input.evidence) {
    if (!value || typeof value !== "object" || typeof value.sourceId !== "string" || !safe(value.quote, 500) || value.quote.trim().length < 8) return null;
    const row = rows.find(row => row.id === value.sourceId);
    // A procedure is in the model's own words and its quote only supports it, so the quote may have an elision.
    if (!row || !quoteSupported(memorySafeText(row.content), value.quote, { elision: true })) return null;
    evidence.push({ sourceId: row.id, quote: value.quote.trim() });
  }
  let receipt: RunReceipt | null = null;
  try { receipt = JSON.parse(run.receipt || "null"); } catch { /* No check evidence means a candidate. */ }
  const verification = receipt?.verification;
  const recordedCheck = rows.some(row => {
    if (row.name !== "verify_task") return false;
    try { const value = JSON.parse(row.content); return value.passed === true && (value.checkedAt === undefined || value.checkedAt === verification?.checkedAt)
      && JSON.stringify(value.results) === JSON.stringify(verification?.results); } catch { return false; }
  });
  const checked = Boolean(recordedCheck && verification?.passed && verification.results.length && verification.results.every(result => result.passed)
    && verification.checkedAt >= run.started && verification.checkedAt <= (run.ended ?? Date.now()));
  const body: ProcedureBody = { title: input.title.trim(), when: input.when.trim(), steps: input.steps.map(step => step.trim()), checks: input.checks.map(check => check.trim()), evidence,
    status: checked ? "checked" : "candidate", platform: process.platform, arch: process.arch,
    validation: checked ? { descriptions: verification!.results.map(result => result.check.description), checkedAt: verification!.checkedAt } : null };
  // New learned variants never silently overwrite a user's chosen or checked version.
  const topic = createHash("sha256").update(normalize(JSON.stringify({ title: body.title, when: body.when, steps: body.steps, checks: body.checks }))).digest("hex").slice(0, 24);
  const existing = listLearnedProcedures(root, botId).find(item => item.topic === topic);
  if (existing) {
    // A repeat observation can finally supply the missing verification. Keep the
    // old evidence intact and never resurrect an archive or demote a checked skill.
    if (!checked || existing.status !== "candidate" || existing.sourceRunId === runId
      || existing.platform !== body.platform || existing.arch !== body.arch) return null;
    return appendRevision(existing, body, runId);
  }
  const id = randomUUID(), now = Date.now();
  db().exec("BEGIN IMMEDIATE");
  try {
    db().prepare("INSERT INTO agent_procedures VALUES(?,?,?,?,?,?,?)").run(id, memoryBotId(botId), scope(root), topic, 1, now, now);
    db().prepare("INSERT INTO agent_procedure_versions VALUES(?,?,?,?,?)").run(id, 1, JSON.stringify(body), runId, now);
    db().exec("COMMIT");
  } catch (error) { db().exec("ROLLBACK"); throw error; }
  return { ...body, id, botId, workspace: scope(root), topic, revision: 1, sourceRunId: runId, updated: now };
}

/** Archiving/restoring is an append-only revision; it never upgrades evidence or runs any commands. */
export function reviseLearnedProcedure(id: string, root: string, botId: string, expectedRevision: number, action: "archive" | "restore") {
  const current = listLearnedProcedures(root, botId).find(item => item.id === id);
  if (!current || current.revision !== expectedRevision) throw new Error("This procedure changed. Refresh before editing it.");
  const previous = db().prepare(`SELECT body FROM agent_procedure_versions WHERE procedure_id=?
    AND json_extract(body, '$.status') != 'archived' ORDER BY revision DESC LIMIT 1`).get(id) as { body: string };
  const body = JSON.parse(previous.body) as ProcedureBody;
  if (action === "archive") body.status = "archived";
  return appendRevision(current, body, current.sourceRunId);
}

function appendRevision(current: LearnedProcedure, body: ProcedureBody, sourceRunId: string | null) {
  const { id, revision: expectedRevision } = current;
  const revision = current.revision + 1, now = Date.now();
  db().exec("BEGIN IMMEDIATE");
  try {
    const changed = db().prepare("UPDATE agent_procedures SET revision=?,updated=? WHERE id=? AND revision=?").run(revision, now, id, expectedRevision);
    if (!changed.changes) throw new Error("Procedure changed concurrently.");
    db().prepare("INSERT INTO agent_procedure_versions VALUES(?,?,?,?,?)").run(id, revision, JSON.stringify(body), sourceRunId, now);
    db().exec("COMMIT");
  } catch (error) { db().exec("ROLLBACK"); throw error; }
  return { ...current, ...body, sourceRunId, revision, updated: now };
}
