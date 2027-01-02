import { createHash, randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { extname } from "node:path";
import { knownSecretValues } from "../security/secretValues";
import type { GoogleAccount } from "./googleWorkspaceTypes";

type Output = { path: string; sha256: string | null; bytes: number | null; temporary?: boolean };
const folderMime = "application/vnd.google-apps.folder";
const types = new Map([
  [".txt", "text/plain"], [".md", "text/markdown"], [".csv", "text/csv"], [".html", "text/html"], [".json", "application/json"],
  [".svg", "image/svg+xml"], [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".webp", "image/webp"],
  [".gif", "image/gif"], [".pdf", "application/pdf"], [".zip", "application/zip"], [".mp4", "video/mp4"],
  [".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  [".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
]);
const sha = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(id);
export const driveRecordKey = (subject: string, id: string) => "google.drive.created." + sha(subject) + "." + id;
type Receipt = { id: string; name: string; mimeType: string; version: string };
export const docMime = "application/vnd.google-apps.document";
export type DriveChange = {
  accountId: string; subject: string; name: string; mimeType: string; bytes?: Buffer; target?: Receipt; parent?: Receipt;
  service: "driveWrite" | "driveEdit"; extended?: Receipt;
  preview: Record<string, unknown>;
};

async function artifact(path: string, files: Output[], resolve: (path: string) => string) {
  const file = files.find(item => item.path === path && !item.temporary);
  if (!file?.sha256 || !file.bytes || file.bytes > 5_000_000) throw new Error("Choose a generated output of this run up to 5 MB.");
  const handle = await open(resolve(file.path), "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== file.bytes) throw new Error("The generated file changed.");
    const bytes = Buffer.alloc(file.bytes);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== bytes.length || sha(bytes) !== file.sha256) throw new Error("The generated file changed.");
    return bytes;
  } finally { await handle.close(); }
}

// Snapshot the upload before consent. A later change on disk cannot substitute different bytes.
export async function planDriveChange(args: Record<string, unknown>, account: GoogleAccount, read: (key: string) => string | null,
  files: Output[], resolve: (path: string) => string, extended?: Receipt): Promise<DriveChange> {
  const { action, file_id, parent_id, content, path } = args;
  const folder = action === "create_folder", update = action === "update_file";
  const document = action === "create_doc";
  if (!folder && !update && !document && action !== "create_file") throw new Error("Unknown Drive action.");
  if (document && typeof content !== "string") throw new Error("Supply text content to create a Google Doc.");
  if (update ? args.name !== undefined || parent_id !== undefined : file_id !== undefined) {
    throw new Error("Create with name and optional parent_id. Update with file_id alone, without moving or renaming.");
  }
  if (folder ? content !== undefined || path !== undefined : (content === undefined) === (path === undefined)) {
    throw new Error("For a file supply exactly one of content or path. Omit both for a folder.");
  }
  function created(id: unknown, wantFolder: boolean): Receipt {
    if (extended && extended.id === id && (extended.mimeType === folderMime) === wantFolder) return extended;
    const saved = validId(id) && read(driveRecordKey(account.subject, id));
    const record = saved && JSON.parse(saved);
    if (!record || record.id !== id || (record.mimeType === folderMime) !== wantFolder) {
      throw new Error("Only files and folders created by Relay for this account can be used here.");
    }
    return record;
  }
  const target = update ? created(file_id, false) : undefined;
  const parent = parent_id === undefined ? undefined : created(parent_id, true);
  const name = target ? target.name : args.name;
  if (typeof name !== "string" || !name.trim() || name.length > 255 || /[\u0000-\u001f\\/]/.test(name)) throw new Error("Provide a simple Drive name.");
  const bytes = folder ? undefined : typeof path === "string" ? await artifact(path, files, resolve) : Buffer.from(String(content), "utf8");
  if (knownSecretValues().some(secret => bytes?.includes(secret) || name.includes(secret))) throw new Error("Remove credentials before uploading.");
  const mimeType = document ? docMime : target?.mimeType ??
    (folder ? folderMime : types.get(extname(name).toLowerCase()) ?? (path ? "application/octet-stream" : "text/plain"));
  if (target?.mimeType.startsWith("application/vnd.google-apps.")) throw new Error("Use append_doc for native Google Docs. Do not replace native files.");
  if (!document && content !== undefined && !mimeType.startsWith("text/") && !["application/json", "image/svg+xml"].includes(mimeType)) {
    throw new Error("For binary files, use a generated output path.");
  }
  const preview = { account: account.email, action, name, mimeType, ...(target ? { replace_file_id: target.id, version: target.version } :
    { destination: parent ? parent.name + " (" + parent.id + ")" : "My Drive" }),
    ...(bytes && { size_bytes: bytes.length, ...(path ? { path, sha256: sha(bytes) } : { content }) }) };
  return { accountId: account.id, subject: account.subject, name, mimeType, bytes, target, parent, preview, extended,
    service: extended ? "driveEdit" : "driveWrite" };
}

const fields = "id,name,mimeType,version,ownedByMe,trashed,shared,parents,modifiedTime,starred";
export const driveMetadataUrl = (id: string) => "https://www.googleapis.com/drive/v3/files/" + id + "?fields=" + fields;

/** Fixed endpoints, no model-controlled request options. A replacement changes only file bytes. */
export function driveUpload(change: DriveChange) {
  const { name, mimeType, target, parent, bytes } = change;
  const metadata = JSON.stringify({ name, mimeType, ...(parent && { parents: [parent.id] }) });
  const api = "https://www.googleapis.com/upload/drive/v3/files";
  if (target && validId(target.id) && bytes) {
    return { url: api + "/" + target.id + "?uploadType=media&fields=" + fields, method: "PATCH", mime: mimeType, body: new Uint8Array(bytes) };
  }
  if (!bytes) return { url: "https://www.googleapis.com/drive/v3/files?fields=" + fields, method: "POST", mime: "application/json", body: metadata };
  const boundary = randomBytes(24).toString("hex");
  const prefix = "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + metadata
    + "\r\n--" + boundary + "\r\nContent-Type: " + (mimeType === docMime ? "text/plain" : mimeType) + "\r\n\r\n";
  const body = new Uint8Array(Buffer.concat([Buffer.from(prefix), bytes, Buffer.from("\r\n--" + boundary + "--\r\n")]));
  return { url: api + "?uploadType=multipart&fields=" + fields, method: "POST", mime: "multipart/related; boundary=" + boundary, body };
}

export function driveReceipt(file: Record<string, unknown>, change: DriveChange, previous?: Receipt): Receipt {
  if (!validId(file?.id) || file.ownedByMe !== true || file.trashed !== false || file.shared !== false || typeof file.version !== "string"
    || file.name !== (previous ?? change).name || file.mimeType !== (previous ?? change).mimeType
    || (previous ? file.id !== previous.id || file.version !== previous.version : change.target && file.id !== change.target.id)) {
    throw new Error("The Drive item is shared, changed or could not be verified. Check it in Drive.");
  }
  return { id: file.id, name: file.name, mimeType: file.mimeType, version: file.version };
}

export async function ownedDriveFile(id: unknown, get: (url: string) => Promise<Record<string, unknown>>) {
  if (!validId(id)) throw new Error("Choose a valid Drive file ID.");
  const file = await get(driveMetadataUrl(id));
  if (file.id !== id || file.ownedByMe !== true || file.trashed !== false || file.shared !== false || typeof file.name !== "string"
    || typeof file.version !== "string" || typeof file.mimeType !== "string" || !/^[\w.+-]+\/[\w.+-]+$/.test(file.mimeType)) {
    throw new Error("Choose a private file or folder you own outside the trash.");
  }
  return { id, name: file.name, mimeType: file.mimeType, version: file.version,
    parents: file.parents, modifiedTime: file.modifiedTime, starred: file.starred };
}
