import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { db } from "../storage/db";
import { memoryBotId, memorySafeText } from "./agentMemory";
import { hasGoogleSources } from "../integrations/googleWorkspacePolicy";
import type { AgentMemoryEntry } from "../types";

export type ProjectKnowledgeNote = {
  id: string; workspace: string; title: string; content: string; revision: number; created: number; updated: number;
  sourceBotId: string | null; sourceNoteId: string | null; sourceNoteUpdated: number | null; sourceConversationId: string | null;
};
type StoredNote = {
  id: string; workspace: string; title: string; content: string; revision: number; created: number; updated: number;
  source_bot_id: string | null; source_note_id: string | null; source_note_updated: number | null; source_conversation_id: string | null;
};
export class ProjectKnowledgeError extends Error {
  readonly code: "invalid" | "conflict" | "source-restricted";
  constructor(message: string, code: "invalid" | "conflict" | "source-restricted" = "invalid") {
    super(message); this.name = "ProjectKnowledgeError"; this.code = code;
  }
}
const invalid = (message: string): never => { throw new ProjectKnowledgeError(message); };
const conflict = (): never => { throw new ProjectKnowledgeError("This project note already exists or changed. Refresh before editing or sharing it.", "conflict"); };
const forbiddenSource = (): never => { throw new ProjectKnowledgeError("Only workspace notes without protected account content can be shared with this project.", "source-restricted"); };
const normalizeTitle = (value: string) => value.normalize("NFC").toLocaleLowerCase("en-US").replace(/\s+/g, " ").trim();
export const projectKnowledgeReference = (id: string, revision: number) => `project:${id}:${revision}`;

/** Existing symlink/junction aliases name the same project. Never creates folders or grants file access. */
export function projectKnowledgeWorkspace(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 2048 || !isAbsolute(value)
    || /[\0\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(value)) invalid("Choose an absolute workspace folder.");
  let root = resolve(value as string);
  try {
    if (!statSync(root).isDirectory()) invalid("Choose a workspace folder.");
    root = realpathSync(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      if (error instanceof ProjectKnowledgeError) throw error;
      invalid("The workspace folder cannot be resolved.");
    }
  }
  return process.platform === "win32" ? root.toLowerCase() : root;
}

function noteText(value: unknown, limit: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit
    || /[\0\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(value)) invalid(`Use plain text up to ${limit} characters.`);
  const text = (value as string).trim();
  if (memorySafeText(text) !== text || /(?:api[_-]?key|password|secret|access[_-]?token|refresh[_-]?token)\s*[:=]\s*\S{8,}/i.test(text)) {
    invalid("Store credentials in Connections, not project knowledge.");
  }
  return text;
}
const noteId = (value: unknown): string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value) ? value : invalid("Invalid project note ID.");
function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) invalid("Read the current note before changing it.");
  return Number(value);
}
const present = (row: StoredNote): ProjectKnowledgeNote => ({ id: row.id, workspace: row.workspace, title: memorySafeText(row.title), content: memorySafeText(row.content),
  revision: row.revision, created: row.created, updated: row.updated, sourceBotId: row.source_bot_id, sourceNoteId: row.source_note_id,
  sourceNoteUpdated: row.source_note_updated, sourceConversationId: row.source_conversation_id });
function allowed(row: StoredNote) { return !row.source_conversation_id || !hasGoogleSources(row.source_conversation_id); }

/** Explicitly shared notes only; personal bot memory is never implicitly promoted. */
export function listProjectKnowledge(workspace: string): ProjectKnowledgeNote[] {
  return (db().prepare("SELECT * FROM project_knowledge WHERE workspace=? ORDER BY updated DESC,id LIMIT 100")
    .all(projectKnowledgeWorkspace(workspace)) as StoredNote[]).filter(allowed).map(present);
}

function transaction<T>(operation: () => T): T {
  db().exec("BEGIN IMMEDIATE");
  try { const result = operation(); db().exec("COMMIT"); return result; }
  catch (error) { db().exec("ROLLBACK"); throw error; }
}
function insert(workspace: string, title: string, content: string, source?: AgentMemoryEntry): ProjectKnowledgeNote {
  if (db().prepare("SELECT id FROM project_knowledge WHERE workspace=? AND (title_key=? OR source_note_id=?)")
    .get(workspace, normalizeTitle(title), source?.id ?? null)) conflict();
  if (Number((db().prepare("SELECT count(*) AS n FROM project_knowledge WHERE workspace=?").get(workspace) as { n: number }).n) >= 100) {
    invalid("This project's knowledge is full (100 notes). Edit or remove older notes first.");
  }
  const id = randomUUID(), now = Date.now();
  db().prepare(`INSERT INTO project_knowledge(id,workspace,title,title_key,content,revision,created,updated,source_bot_id,source_note_id,source_note_updated,source_conversation_id)
    VALUES(?,?,?,?,?,1,?,?,?,?,?,?)`).run(id, workspace, title, normalizeTitle(title), content, now, now,
    source?.bot_id ?? null, source?.id ?? null, source?.updated ?? null, source?.source_conversation_id ?? null);
  return present(db().prepare("SELECT * FROM project_knowledge WHERE id=?").get(id) as StoredNote);
}

export function saveProjectKnowledge(workspace: string, input: { id?: unknown; expectedRevision?: unknown; title: unknown; content: unknown }): ProjectKnowledgeNote {
  const root = projectKnowledgeWorkspace(workspace), title = noteText(input.title, 100), content = noteText(input.content, 800);
  if (input.id === undefined) {
    if (input.expectedRevision !== undefined) invalid("A new project note does not have a revision.");
    return transaction(() => insert(root, title, content));
  }
  const id = noteId(input.id), expected = revision(input.expectedRevision);
  return transaction(() => {
    const existing = db().prepare("SELECT * FROM project_knowledge WHERE id=? AND workspace=?").get(id, root) as StoredNote | undefined;
    if (!existing || existing.revision !== expected) conflict();
    if (!allowed(existing!)) forbiddenSource();
    if (db().prepare("SELECT id FROM project_knowledge WHERE workspace=? AND title_key=? AND id<>?").get(root, normalizeTitle(title), id)) conflict();
    const changed = db().prepare("UPDATE project_knowledge SET title=?,title_key=?,content=?,revision=revision+1,updated=? WHERE id=? AND workspace=? AND revision=?")
      .run(title, normalizeTitle(title), content, Math.max(Date.now(), existing!.updated + 1), id, root, expected);
    if (!changed.changes) conflict();
    return present(db().prepare("SELECT * FROM project_knowledge WHERE id=?").get(id) as StoredNote);
  });
}

/** Source version and exact project must match the note the user reviewed. No automatic reshare or overwrite. */
export function shareProjectKnowledge(workspace: string, input: { botId: unknown; noteId: unknown; expectedUpdated: unknown }): ProjectKnowledgeNote {
  const root = projectKnowledgeWorkspace(workspace), id = noteId(input.noteId), expected = revision(input.expectedUpdated);
  if (typeof input.botId !== "string") invalid("Choose the source bot.");
  const botId = memoryBotId(input.botId as string);
  return transaction(() => {
    const note = db().prepare("SELECT * FROM agent_memories WHERE id=? AND bot_id=?").get(id, botId) as AgentMemoryEntry | undefined;
    if (!note || note.updated !== expected) conflict();
    if (note!.scope === "global" || projectKnowledgeWorkspace(note!.scope) !== root || (note!.source_conversation_id && hasGoogleSources(note!.source_conversation_id))) forbiddenSource();
    return insert(root, noteText(note!.key, 100), noteText(note!.value, 800), note);
  });
}

export function deleteProjectKnowledge(workspace: string, id: unknown, expectedRevision: unknown) {
  const root = projectKnowledgeWorkspace(workspace), key = noteId(id), expected = revision(expectedRevision);
  const result = db().prepare("DELETE FROM project_knowledge WHERE id=? AND workspace=? AND revision=?").run(key, root, expected);
  if (!result.changes) conflict();
  return { forgotten: key };
}
