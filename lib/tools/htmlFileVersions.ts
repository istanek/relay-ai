import { createHash, randomUUID } from "node:crypto";
import { linkSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { displayPath, MAX_READ_BYTES, resolveInside, WorkspaceHashConflict } from "./workspace";
import type { MessageRow } from "../storage/db";
import { splitHandle } from "../prompt/observations";

/** Only this attempt's actual refused edit can identify a later full-file
 * creation as its recovery. A filename or assistant prose alone proves nothing. */
export function htmlEditRecovery(path: string, expectedHash: unknown, root: string, rows: MessageRow[], runId?: string) {
  if (!runId || expectedHash !== "" || !/^\.html?$/i.test(extname(path))) return null;
  const target = displayPath(resolveInside(path, root), root);
  const key = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  for (const row of [...rows].reverse()) {
    if (row.run_id !== runId || row.role !== "tool" || row.name !== "edit_file" || row.state !== "error") continue;
    let value;
    try { value = JSON.parse(splitHandle(row.content).content); } catch { continue; }
    if (value?.code !== "html_version_required" || value.versionCreated !== false || value.originalPreserved !== true
      || typeof value.originalPath !== "string" || typeof value.suggestedPath !== "string" || !/^[a-f0-9]{64}$/i.test(value.actualHash ?? "")) continue;
    const suggested = displayPath(resolveInside(value.suggestedPath, root), root);
    if (key(suggested) !== key(target)) continue;
    const originalPath = displayPath(resolveInside(value.originalPath, root), root);
    if (!/^\.html?$/i.test(extname(originalPath)) || key(dirname(originalPath)) !== key(dirname(target)) || key(originalPath) === key(target)) continue;
    return { originalPath, actualHash: value.actualHash as string, sourceMessageId: row.id };
  }
  return null;
}

export function assertHtmlRecoveryCurrent(recovery: { originalPath: string; actualHash: string }, root: string) {
  const original = resolveInside(recovery.originalPath, root);
  if (!lstatSync(original).isFile() || createHash("sha256").update(readFileSync(original, "utf8")).digest("hex") !== recovery.actualHash) {
    throw new Error("The original HTML changed again after the refused edit. No new version was created. Read it again and obtain a fresh edit-conflict recovery before writing its suggested version.");
  }
}

/** A complete HTML replacement can be saved beside a changed original. A patch
 * cannot: its old line numbers/text no longer identify a safe replacement. */
export function htmlVersionConflict(error: unknown, root: string) {
  if (!(error instanceof WorkspaceHashConflict) || !error.actualHash || !/^\.html?$/i.test(extname(error.path))) return null;
  const original = resolveInside(error.path, root);
  if (!lstatSync(original).isFile()) return null;
  return { originalPath: displayPath(original, root), actualHash: error.actualHash, suggestedPath: nextHtmlVersion(error.path, root) };
}

export function nextHtmlVersion(path: string, root: string): string {
  const original = resolveInside(path, root), extension = extname(original), stem = basename(original, extension);
  const numbered = /^(.*)-v([1-9][0-9]*)$/.exec(stem), base = numbered?.[1] || stem;
  const first = numbered ? Number(numbered[2]) + 1 : 2;
  if (!Number.isSafeInteger(first) || first > 10000) throw new Error("The HTML version number is too large; choose another new filename.");
  for (let version = first; version < first + 1000; version++) {
    const target = join(dirname(original), `${base}-v${version}${extension}`);
    try { lstatSync(target); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return displayPath(resolveInside(target, root), root);
    }
  }
  throw new Error("No free HTML version filename was found; choose another new filename.");
}

/** Link a complete temporary file into an absent directory entry. Unlike a
 * check followed by rename, this cannot replace a racing writer's new version. */
export function createHtmlVersion(path: string, content: string, root: string) {
  if (Buffer.byteLength(content) > MAX_READ_BYTES) throw new Error("A single file write is limited to 2 MiB.");
  const target = resolveInside(path, root), temp = join(dirname(target), `.spark-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, content, { encoding: "utf8", flag: "wx" });
    linkSync(temp, target);
  } finally { try { unlinkSync(temp); } catch { /* Never remove the destination or another writer's file. */ } }
  const sha256 = createHash("sha256").update(content).digest("hex");
  if (createHash("sha256").update(readFileSync(target)).digest("hex") !== sha256) throw new Error("The new version changed immediately after writing. Read it again.");
  return { path: displayPath(target, root), bytes: Buffer.byteLength(content), replaced: false, sha256, verified: true };
}
