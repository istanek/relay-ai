import type { Emit, CodeProgress, StreamEvent } from "../types";

/** Read only top-level string fields of incomplete tool JSON. Never execute it. */
export function partialStrings(raw: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let i = 0;
  const space = () => { while (/\s/.test(raw[i] || "!")) i++; };
  const string = () => {
    let text = ""; i++;
    while (i < raw.length) {
      const ch = raw[i++];
      if (ch === '"') return { text, complete: true };
      if (ch === "\\") {
        const escaped = raw[i++];
        if (escaped === "u") {
          const hex = raw.slice(i, i + 4); if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
          text += String.fromCharCode(parseInt(hex, 16)); i += 4;
        } else {
          const escapes: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
          if (!(escaped in escapes)) break; text += escapes[escaped];
        }
      } else if (ch < " ") break;
      else text += ch;
    }
    return { text, complete: false };
  };
  space(); if (raw[i++] !== "{") return fields;
  while (i < raw.length) {
    space(); if (raw[i] !== '"') break;
    const key = string(); if (!key.complete) break;
    space(); if (raw[i++] !== ":") break; space();
    if (raw[i] === '"') {
      const value = string();
      if (["path", "content", "new_text"].includes(key.text)) fields[key.text] = value.text;
      if (!value.complete) break;
    } else {
      // Other tool fields are scalar timeouts. Do not scan nested objects for keys.
      const scalar = /^[\d.eE+\-]+|^(?:true|false|null)/.exec(raw.slice(i));
      if (!scalar) break; i += scalar[0].length;
    }
    space(); if (raw[i++] !== ",") break;
  }
  return fields;
}

const shared = globalThis as typeof globalThis & { sparkCodeProgress?: Map<string, CodeProgress> };
const drafts = () => shared.sparkCodeProgress ??= new Map();
export const codeProgress = (runId: string) => drafts().get(runId) ?? null;
export function publishCodeProgress(value: CodeProgress, emit: Emit) {
  drafts().set(value.runId, value);
  // Only the most recent preview per run, with a bounded number of retained runs.
  while (drafts().size > 12) drafts().delete(drafts().keys().next().value!);
  emit({ type: "code_preview", preview: value });
}
export function codeProgressReporter(runId: string | undefined, root: string, turnId: string, emit: Emit) {
  let last = 0;
  return (index: number, name: string, raw: string, force = false) => {
    if (!runId || !["write_file", "edit_file"].includes(name)) return;
    if (!force && Date.now() - last < 120) return;
    const fields = partialStrings(raw), content = name === "edit_file" ? fields.new_text : fields.content;
    if (!fields.path || content === undefined) return;
    last = Date.now();
    publishCodeProgress({ id: `${turnId}_${index}`, runId, root, path: fields.path, content,
      phase: "generating", operation: name === "edit_file" ? "edit" : "write" }, emit);
  };
}
export function endCodeProgress(runId: string, emit: Emit) {
  const preview = codeProgress(runId);
  if (preview?.phase === "generating") publishCodeProgress({ ...preview, phase: "not-saved" }, emit);
}

/**
 * A child run's file draft, shown on the child's own step in its parent's chat: "Writing abyss-demo/index.html · 18 kB".
 * A local model writes a whole page in one call for a minute or two, and until then that step said nothing, so the
 * chat looked stuck (live ABYSS run, 2026-11-10: 113 s for one 25 kB write_file). At most one update a second; once the
 * draft is saved or dropped the step shows its usual detail again.
 */
export function childWriteProgress(emit: Emit | undefined, step: { id: string; label: string; icon?: string }, detail: string) {
  let last = 0;
  return (event: StreamEvent) => {
    if (!emit || event.type !== "code_preview") return;
    const writing = event.preview.phase === "generating";
    if (writing && Date.now() - last < 1000) return;
    last = writing ? Date.now() : 0;
    const bytes = Buffer.byteLength(event.preview.content);
    const size = bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} kB`;
    emit({ type: "stage", ...step, state: "active", detail: writing ? `Writing ${event.preview.path} · ${size}` : detail });
  };
}
