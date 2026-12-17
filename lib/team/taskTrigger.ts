import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { resolveInside } from "../tools/workspace";
import type { ScheduledTask, TriggerChange } from "./taskTypes";
import { checkPageTrigger, pageInput, triggerPage, type PageConfig } from "./pageTrigger";
import { checkMailTrigger, mailInput, triggerMail, type MailConfig } from "./mailTrigger";

/**
 * A condition on a scheduled task's occurrence: the task runs only when something changed, and its run is told what.
 * The scheduler's tick checks it without a model and without running any code (lib/team/scheduledTasks.ts tickTasks);
 * an occurrence where nothing changed is passed over, with no chat and no model request.
 *
 * Three kinds. **page**: a web page's text (lib/team/pageTrigger.ts). **mail**: new mail that matches a Gmail search
 * (lib/team/mailTrigger.ts). **folder**: the files of a folder in the task's
 * workspace, by size and time of change. It reads
 * names, sizes and times, never a file's content. The folder is inside the workspace or the task is refused
 * (resolveInside), links are not followed, and at most TRIGGER_FILES files to a depth of TRIGGER_DEPTH are looked at.
 *
 * What a check saw is the task's trigger_state. The baseline is taken when the condition is set, so files that were
 * there already start nothing. The state moves only when the occurrence is passed over or its run is claimed: a
 * change seen while the task could not start (the model not loaded, another scheduled run working) is still a change
 * at the next tick.
 *
 * Webhooks never: the HTTP perimeter admits the app's own session only.
 */
export const TRIGGER_FILES = 500, TRIGGER_DEPTH = 4;
/** Names a run is told for each of added, changed and removed; the rest are a count. */
export const TRIGGER_NAMES = 20;
const SKIP = new Set(["node_modules", ".git", ".next", "dist", "__pycache__", ".venv"]);

/** Each file by its path below the folder, with forward slashes: its size and its time of change in ms. */
export type FolderState = { files: Record<string, [number, number]>; limited: boolean; checked: number };
export type TriggerConfig = { path: string };

/**
 * The condition a task is saved with, from the editor's field: '' for none. The folder is named relative to the
 * workspace and must lie inside it; a task that runs once cannot have a condition, since passing its one occurrence
 * over would leave nothing.
 */
export function triggerInput(input: { folder?: unknown; page?: unknown; mail?: unknown }, workspace: string, recurring: boolean):
  { kind: "" | "folder" | "page" | "mail"; config: string } {
  const { folder } = input, blank = (value: unknown) => value === undefined || value === null || value === "";
  if (!blank(input.mail)) {
    if (!blank(folder) || !blank(input.page)) throw new Error("A task has one condition: a folder, a page or new mail, not two of them.");
    if (!recurring) throw new Error("A task that runs only when new mail arrived needs a repeating schedule.");
    return { kind: "mail", config: JSON.stringify({ query: mailInput(input.mail) } satisfies MailConfig) };
  }
  if (!blank(input.page)) {
    if (!blank(folder)) throw new Error("A task has one condition: a folder or a page, not both.");
    if (!recurring) throw new Error("A task that runs only when a page changed needs a repeating schedule.");
    return { kind: "page", config: JSON.stringify({ url: pageInput(input.page) } satisfies PageConfig) };
  }
  if (blank(folder)) return { kind: "", config: "" };
  if (typeof folder !== "string" || folder.length > 300) throw new Error("Name the folder to watch by its path in the workspace (up to 300 characters).");
  const path = folder.trim().replaceAll("\\", "/").replace(/^(\.\/)+/, "").replace(/\/+$/, "") || ".";
  if (!recurring) throw new Error("A task that runs only when a folder changed needs a repeating schedule.");
  resolveInside(path, workspace);
  return { kind: "folder", config: JSON.stringify({ path } satisfies TriggerConfig) };
}
/** The folder a task watches, or null: no condition, or settings that cannot be read (which never start a run). */
export function triggerFolder(task: Pick<ScheduledTask, "trigger_kind" | "trigger_config">): string | null {
  if (task.trigger_kind !== "folder") return null;
  try {
    const path = (JSON.parse(task.trigger_config) as Partial<TriggerConfig>).path;
    return typeof path === "string" && path ? path : null;
  } catch { return null; }
}

/** What is in the folder now. A folder that is not there, or cannot be read, has no files. */
export function folderState(workspace: string, path: string, now = Date.now()): FolderState {
  const files: FolderState["files"] = {};
  let count = 0, limited = false;
  const walk = (dir: string, below: string, left: number) => {
    let names: string[];
    try { names = readdirSync(dir).sort(); } catch { return; }
    for (const name of names) {
      if (limited) return;
      if (SKIP.has(name)) continue;
      const full = join(dir, name), key = below ? `${below}/${name}` : name;
      let info;
      try { info = lstatSync(full); } catch { continue; }
      // A link or a junction is not followed: the listing stays inside the workspace.
      if (info.isSymbolicLink()) continue;
      if (info.isFile()) {
        if (count >= TRIGGER_FILES) { limited = true; return; }
        files[key] = [info.size, Math.floor(info.mtimeMs)]; count++;
      } else if (info.isDirectory() && left > 1) walk(full, key, left - 1);
    }
  };
  try { walk(resolveInside(path, workspace), "", TRIGGER_DEPTH); } catch { /* Outside the workspace now, or gone: nothing to see. */ }
  return { files, limited, checked: now };
}
function parseState(stored: string): FolderState | null {
  try {
    const state = JSON.parse(stored) as Partial<FolderState>;
    if (!state || typeof state.files !== "object" || state.files === null) return null;
    return { files: state.files, limited: state.limited === true, checked: Number(state.checked) || 0 };
  } catch { return null; }
}
/** When the task's condition was last checked, for the Tasks panel; 0 before the first check. Either kind's state says. */
export function triggerChecked(task: Pick<ScheduledTask, "trigger_state">): number {
  try { return Number((JSON.parse(task.trigger_state) as { checked?: unknown }).checked) || 0; } catch { return 0; }
}

/** What differs between two listings, each list in name order. */
export function folderChange(before: FolderState, after: FolderState): { added: string[]; changed: string[]; removed: string[] } {
  const added: string[] = [], changed: string[] = [];
  for (const [name, [size, time]] of Object.entries(after.files)) {
    const old = before.files[name];
    if (!old) added.push(name);
    else if (old[0] !== size || old[1] !== time) changed.push(name);
  }
  return { added: added.sort(), changed: changed.sort(), removed: Object.keys(before.files).filter(name => !(name in after.files)).sort() };
}

/**
 * The tick's check of a task's condition. null: the task has none. "wait": a page is being read or Gmail is being
 * asked; ask again on a later tick. `change` is what the run would be told, absent when nothing changed; `unchanged` is what a run the user
 * starts by hand is told instead; `state` is what the task stores when the occurrence is passed over or claimed. A
 * task without a stored state (imported, or unreadable) takes this check as its baseline and starts nothing.
 * byHand: the user asked for a run, which does not wait for a page to be read.
 */
export type TriggerCheck = { state: string; change?: TriggerChange; unchanged: TriggerChange };
export function checkTrigger(task: ScheduledTask, now = Date.now(), byHand = false): TriggerCheck | "wait" | null {
  const url = triggerPage(task);
  if (url !== null) {
    const unchanged: TriggerChange = { kind: "page", url, changed: false };
    if (byHand) return { state: task.trigger_state, unchanged };
    const page = checkPageTrigger(task, url, now);
    return page === "wait" ? "wait" : { ...page, unchanged };
  }
  const query = triggerMail(task);
  if (query !== null) {
    const unchanged: TriggerChange = { kind: "mail", query, count: 0, more: false };
    if (byHand) return { state: task.trigger_state, unchanged };
    const mail = checkMailTrigger(task, query, now);
    return mail === "wait" ? "wait" : { ...mail, unchanged };
  }
  const path = triggerFolder(task);
  if (path === null) return null;
  const unchanged: TriggerChange = { kind: "folder", path, added: [], changed: [], removed: [], more: 0 };
  const after = folderState(task.workspace, path, now), state = JSON.stringify(after), before = parseState(task.trigger_state);
  if (!before) return { state, unchanged };
  const { added, changed, removed } = folderChange(before, after), total = added.length + changed.length + removed.length;
  if (!total) return { state, unchanged };
  const told = { added: added.slice(0, TRIGGER_NAMES), changed: changed.slice(0, TRIGGER_NAMES), removed: removed.slice(0, TRIGGER_NAMES) };
  return { state, unchanged, change: { kind: "folder", path, ...told, more: total - told.added.length - told.changed.length - told.removed.length } };
}
