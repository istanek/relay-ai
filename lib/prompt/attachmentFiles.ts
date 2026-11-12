import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { agentHome } from "../memory/agentMemory";
import { resolveInside } from "../tools/workspace";
import { log } from "../platform/log";

/**
 * Chat attachments as workspace files. The upload route keeps each original, byte for byte, until its message is
 * sent (pending uploads); sending copies it to attachments/ at the root of the run's workspace, where view_image,
 * read_file, run_command and delegated image_paths can reach it, and the model is told that path. A removed
 * attachment is never sent, so it is never written; its pending original goes with the next sweep.
 */
export const ATTACHMENTS_FOLDER = "attachments";
const MAX_NAME_CHARS = 100, MAX_CANDIDATES = 999, MAX_SCANNED = 5000;
const PENDING_MAX_AGE_MS = 24 * 60 * 60 * 1000, SWEEP_EVERY_MS = 60 * 60 * 1000;
const UPLOAD_ID = /^[a-f0-9]{32}$/, PENDING_FILE = /^[a-f0-9]{32}\.(?:bin|json)$/;
/** An extension is a short dot-free, space-free tail; "v2.0 final" is not one. */
const EXTENSION = /^\.[^.\s]{1,16}$/u;
const MIME_EXTENSIONS: Record<string, string> = {
  "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/bmp": ".bmp",
  "application/pdf": ".pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "text/plain": ".txt", "text/markdown": ".md", "text/csv": ".csv", "application/json": ".json",
};
// Characters Windows refuses in a name, control characters, and the invisible direction and zero-width marks that
// can disguise an extension (gnp.exe shown as exe.png): zero-width space to right-to-left mark, the embeddings and
// overrides, the isolates and the byte order mark. Escaped, so the source shows what it filters.
const UNSAFE = /[<>:"/\\|?*\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
// Windows opens these as devices whatever follows the first dot (Windows 10), so "NUL.png" would swallow the bytes.
// \u00b9\u00b2\u00b3: the superscript digits Windows also accepts after COM and LPT.
const RESERVED = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$|clock\$)$/i;

const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const extensionOf = (name: string) => { const dot = name.lastIndexOf("."); return dot > 0 && EXTENSION.test(name.slice(dot)) ? name.slice(dot) : ""; };

/** A picture pasted from the clipboard arrives as Chromium's "image.png", or with no name at all. */
export function isGenericClipboardName(name: string): boolean {
  return /^(?:(?:image|blob)(?:\.(?:png|jpe?g|gif|webp|bmp))?)?$/i.test(name.trim());
}

/** screenshot-2026-09-29-2315.png, in this computer's local time. */
export function clipboardName(mime: string, when = new Date()): string {
  const two = (value: number) => String(value).padStart(2, "0");
  const stamp = `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}-${two(when.getHours())}${two(when.getMinutes())}`;
  return `screenshot-${stamp}${MIME_EXTENSIONS[mime] ?? ".png"}`;
}

/** The name an upload is shown and saved under: only a pasted picture without a real name gets a readable one. */
export function uploadName(name: string, mime: string, clipboard: boolean, when = new Date()): string {
  return clipboard && isGenericClipboardName(name) ? clipboardName(mime, when) : name;
}

/**
 * A file name that is safe in attachments/ on every system: the last path segment only, Windows-invalid characters
 * and reserved device names replaced, no leading or trailing dots and spaces, at most 100 characters with the
 * extension kept, and an extension from the type when the name has none (so view_image recognizes a picture).
 */
export function safeAttachmentName(name: string, mime = ""): string {
  const base = String(name ?? "").split(/[\\/]/).pop() ?? "";
  const clean = base.normalize("NFC").replace(UNSAFE, "_").trim().replace(/[. ]+$/, "");
  const dot = clean.lastIndexOf(".");
  let extension = dot >= 0 && EXTENSION.test(clean.slice(dot)) ? clean.slice(dot) : "";
  let stem = (extension ? clean.slice(0, dot) : clean).replace(/^[. ]+/, "").replace(/[. ]+$/, "");
  if (!extension) extension = MIME_EXTENSIONS[mime] ?? "";
  const characters = Array.from(stem);
  if (characters.length > MAX_NAME_CHARS - extension.length) stem = characters.slice(0, MAX_NAME_CHARS - extension.length).join("").replace(/[. ]+$/, "");
  if (!stem) stem = "attachment";
  const head = stem.split(".")[0];
  if (RESERVED.test(head.replace(/ +$/, ""))) stem = `${head}_${stem.slice(head.length)}`;
  return `${stem}${extension}`;
}

/** hero.png, hero-2.png, hero-3.png … */
export function candidateName(name: string, index: number): string {
  if (index <= 1) return name;
  const extension = extensionOf(name);
  return `${name.slice(0, name.length - extension.length)}-${index}${extension}`;
}

export type SavedAttachment = { path: string; reused: boolean };

/**
 * A file in attachments/ that already holds these bytes, whatever its name: the same screenshot pasted twice arrives
 * under two clipboard names. The name it would be saved under comes first, then the others in name order, so the same
 * file is chosen each time. Only plain files inside the workspace whose names this module could have written count,
 * so a path the model is told is always a safe one; the first MAX_SCANNED entries are looked at, and only those of the
 * same size are read.
 */
async function sameBytes(folder: string, workspace: string, name: string, size: number, sha256: string): Promise<string | undefined> {
  const entries = (await readdir(folder, { withFileTypes: true }).catch(() => [])).slice(0, MAX_SCANNED);
  const names = entries.filter(entry => entry.isFile() && safeAttachmentName(entry.name) === entry.name).map(entry => entry.name)
    .sort((a, b) => Number(b === name) - Number(a === name) || (a < b ? -1 : a > b ? 1 : 0));
  for (const candidate of names) {
    const path = `${ATTACHMENTS_FOLDER}/${candidate}`;
    let target: string;
    try { target = resolveInside(path, workspace); } catch { continue; }
    const info = await lstat(target).catch(() => null);
    if (info?.isFile() && info.size === size && digest(await readFile(target)) === sha256) return path;
  }
  return undefined;
}

/**
 * Writes `data` as attachments/<name> in `workspace` through the file tools' confinement (resolveInside: lexical and
 * real-path checks, so a junction or symlink cannot lead the write out of the workspace). A file that already holds
 * the same bytes is reused under its own name. A name held by a different file, a folder or a link is left alone and
 * the next suffix is tried. The file is created exclusively, so nothing that exists is ever overwritten, and a
 * half-written copy is removed.
 */
export async function saveAttachmentFile(workspace: string, name: string, data: Buffer, sha256 = digest(data)): Promise<SavedAttachment> {
  const folder = resolveInside(ATTACHMENTS_FOLDER, workspace);
  await mkdir(folder, { recursive: true });
  // Checked again now that it exists: a link there must still lead inside the workspace.
  resolveInside(ATTACHMENTS_FOLDER, workspace);
  if (!(await stat(folder)).isDirectory()) throw Object.assign(new Error("attachments is not a folder."), { code: "ENOTDIR" });
  const existing = await sameBytes(folder, workspace, name, data.length, sha256);
  if (existing) return { path: existing, reused: true };
  for (let index = 1; index <= MAX_CANDIDATES; index++) {
    const path = `${ATTACHMENTS_FOLDER}/${candidateName(name, index)}`;
    let target: string;
    // A name taken by a link that leads out of the workspace, or nowhere, is not ours to use.
    try { target = resolveInside(path, workspace); } catch { continue; }
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await lstat(target).catch(error => { if (codeOf(error) === "ENOENT") return null; throw error; });
      if (existing) {
        if (existing.isFile() && existing.size === data.length && digest(await readFile(target)) === sha256) return { path, reused: true };
        break;
      }
      try { await createExclusive(target, data); }
      // Another sender took the name between the look and the write: look again.
      catch (error) { if (codeOf(error) === "EEXIST") continue; throw error; }
      await verifySaved(target, workspace, sha256);
      return { path, reused: false };
    }
  }
  throw new Error(`attachments/ already holds ${MAX_CANDIDATES} different files named like ${name}.`);
}

async function createExclusive(target: string, data: Buffer) {
  const file = await open(target, "wx");
  let complete = false;
  try { await file.writeFile(data); await file.sync(); complete = true; }
  finally {
    await file.close().catch(() => {});
    // A partial copy (disk full, drive removed) must not stay behind looking like the attachment.
    if (!complete) await unlink(target).catch(() => {});
  }
}

/** The folder could be swapped for a link while the file is created: only a file inside the workspace counts. */
async function verifySaved(target: string, workspace: string, sha256: string) {
  const location = relative(await realpath(workspace), await realpath(target));
  if (!location || location === ".." || location.startsWith(`..${sep}`) || isAbsolute(location)) throw new Error("The attachments folder changed while the file was saved.");
  if (digest(await readFile(target)) !== sha256) throw new Error("The saved copy does not match the attachment.");
}

/** A short reason for the chat's note; the message still goes out with the attachment. */
export function saveFailure(error: unknown): string {
  const code = codeOf(error), message = error instanceof Error ? error.message : String(error);
  if (code === "ENOSPC") return "The disk is full.";
  if (code === "EROFS" || code === "EACCES" || code === "EPERM") return "The workspace folder is read-only or not accessible.";
  if (code === "EEXIST" || code === "ENOTDIR") return "The workspace has a file named attachments where the folder would go.";
  if (/outside the workspace|Cannot resolve/.test(message)) return "attachments/ in the workspace leads outside it.";
  return message.slice(0, 200);
}

// --- pending uploads ---------------------------------------------------------------------------------------------

export const isUploadId = (value: unknown): value is string => typeof value === "string" && UPLOAD_ID.test(value);

/** In the app's own profile, next to its other data, so an isolated profile keeps its uploads to itself. */
export function pendingUploadsDir(): string {
  return join(agentHome() ?? join(tmpdir(), `spark-chat-ephemeral-${process.pid}`), "tmp", "uploads");
}

type PendingMeta = { name: string; mime: string; bytes: number; sha256: string; created: number };

/** Keeps an upload's original until its message is sent; returns the id the composer sends back with it. */
export async function stashUpload(name: string, mime: string, data: Buffer, now = Date.now()): Promise<string> {
  const folder = pendingUploadsDir(), id = randomBytes(16).toString("hex");
  await mkdir(folder, { recursive: true });
  await sweepPendingUploads(now).catch(() => 0);
  const meta: PendingMeta = { name: name.slice(0, 1000), mime: mime.slice(0, 200), bytes: data.length, sha256: digest(data), created: now };
  try {
    await writeFile(join(folder, `${id}.bin`), data, { flag: "wx", mode: 0o600 });
    await writeFile(join(folder, `${id}.json`), JSON.stringify(meta), { flag: "wx", mode: 0o600 });
  } catch (error) { await discardPendingUploads([id]); throw error; }
  return id;
}

/** The original of a pending upload, or null when it is gone or no longer matches what was stored. */
export async function readPendingUpload(id: string): Promise<{ meta: PendingMeta; data: Buffer } | null> {
  if (!isUploadId(id)) return null;
  try {
    const folder = pendingUploadsDir(), meta = JSON.parse(await readFile(join(folder, `${id}.json`), "utf8")) as PendingMeta;
    const data = await readFile(join(folder, `${id}.bin`));
    if (typeof meta?.name !== "string" || typeof meta.mime !== "string" || data.length !== meta.bytes || digest(data) !== meta.sha256) return null;
    return { meta, data };
  } catch { return null; }
}

export async function discardPendingUploads(ids: Iterable<string>) {
  const folder = pendingUploadsDir();
  for (const id of new Set(ids)) if (isUploadId(id)) for (const file of [`${id}.bin`, `${id}.json`]) await unlink(join(folder, file)).catch(() => {});
}

/** Removes originals nobody sent within a day: attachments removed from a draft, drafts closed with the app. */
export async function sweepPendingUploads(now = Date.now(), maxAge = PENDING_MAX_AGE_MS): Promise<number> {
  const folder = pendingUploadsDir();
  let removed = 0;
  for (const name of await readdir(folder).catch(() => [] as string[])) {
    if (!PENDING_FILE.test(name)) continue;
    const info = await stat(join(folder, name)).catch(() => null);
    if (info && now - info.mtimeMs > maxAge && await unlink(join(folder, name)).then(() => true, () => false)) removed++;
  }
  return removed;
}

/**
 * Sweeps now and then every hour (instrumentation.ts calls it at app start), so an unsent original goes after a day even
 * when nothing else is uploaded. One timer per process, which does not keep the app alive. Resolves with this sweep's count.
 */
export function startPendingUploadSweep(): Promise<number> {
  const shared = globalThis as typeof globalThis & { sparkUploadSweep?: ReturnType<typeof setInterval> };
  const sweep = () => sweepPendingUploads().then(removed => { if (removed) log("info", "attachments.swept", { removed }); return removed; }, () => 0);
  if (!shared.sparkUploadSweep) { shared.sparkUploadSweep = setInterval(() => void sweep(), SWEEP_EVERY_MS); shared.sparkUploadSweep.unref?.(); }
  return sweep();
}

export type AttachmentFileResult = { path?: string; reused?: boolean; error?: string };
/** The chip's reason when an attachment came without a kept original (the upload could not keep it) while saving is on. */
export const ORIGINAL_NOT_KEPT = "The original file was not kept when it was attached. Attach it again to save it in the workspace.";

/**
 * Saves the original of each pending upload into the workspace, once per upload (a scanned PDF's pages share one).
 * Never throws: a failure is the upload's result, and the message is sent with its attachments as before.
 */
export async function saveUploads(workspace: string, uploads: Iterable<string>): Promise<Map<string, AttachmentFileResult>> {
  const results = new Map<string, AttachmentFileResult>();
  for (const id of new Set(uploads)) {
    const pending = await readPendingUpload(id);
    if (!pending) { results.set(id, { error: "The original file is no longer on this computer. Attach it again to save it in the workspace." }); continue; }
    try { results.set(id, await saveAttachmentFile(workspace, safeAttachmentName(pending.meta.name, pending.meta.mime), pending.data, pending.meta.sha256)); }
    catch (error) { results.set(id, { error: saveFailure(error) }); }
  }
  return results;
}
