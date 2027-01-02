import { knownSecretValues } from "../security/secretValues";
import { docMime, driveMetadataUrl, ownedDriveFile } from "./googleDriveWrite";
import { googleProduct, type GoogleAccount, type GoogleService } from "./googleWorkspaceTypes";

type Input = Record<string, unknown>;
export type ChangeService = Exclude<GoogleService, "gmail" | "drive" | "calendar">;
export type GoogleChange = {
  accountId: string; subject: string; service: ChangeService; preview: Input;
  url: string; method: "POST" | "PATCH" | "DELETE"; body?: string; etag?: string;
  check?: { url: string; snapshot: string }; expectedId?: string; evidence?: Input;
};
type Operation = Pick<GoogleChange, "url" | "method" | "body" | "etag" | "expectedId">;
export type GetMetadata = (url: string) => Promise<Input>;
const gmail = "https://gmail.googleapis.com/gmail/v1/users/me/";
const calendar = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const id = (value: unknown) => {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,256}$/.test(value)) throw new Error("Provide one valid Google item ID.");
  return value;
};
const string = (value: unknown, length = 1000) => {
  if (typeof value !== "string" || !value.trim() || value.length > length || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
    throw new Error("Provide non-empty text within the allowed length.");
  }
  return value;
};
function only(args: Input, ...fields: string[]) {
  if (Object.keys(args).some(key => key !== "account_id" && key !== "action" && !fields.includes(key))) {
    throw new Error("Unexpected field for this Google action. Specify only its required values.");
  }
}
function plan(account: GoogleAccount, service: ChangeService, preview: Input, operation: Operation): GoogleChange {
  const serialized = JSON.stringify(preview);
  if (knownSecretValues().some(secret => serialized.includes(secret))) throw new Error("Remove credentials before making this change.");
  return { accountId: account.id, subject: account.subject, service, preview: { account: account.email, ...preview }, ...operation };
}

export function googleChangeService(name: string, action: unknown): ChangeService | undefined {
  if (name === "gmail_write") return action === "trash" ? "gmailDelete" : "gmailWrite";
  if (name === "calendar_write") return action === "delete" ? "calendarDelete" : "calendarWrite";
  if (name === "drive_write") {
    if (action === "trash") return "driveDelete";
    if (action === "rename" || action === "append_doc" || action === "replace_text") return "driveEdit";
    return "driveWrite";
  }
}
export function offersChange(name: string, services: GoogleService[]) {
  const service = googleChangeService(name, "");
  if (!service) return false;
  const product = googleProduct(service);
  return services.includes(product) && services.some(item => item !== product && googleProduct(item) === product);
}

// One explicit recipient. No arbitrary MIME headers, Bcc, remote content or conversation-selected sender.
function message(args: Input) {
  only(args, "to", "subject", "body");
  const to = string(args.to, 254), subject = string(args.subject, 300), body = string(args.body, 24000);
  if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(to) || /[\r\n]/.test(to + subject)) {
    throw new Error("Enter a single email address and a single-line subject.");
  }
  const parts: string[] = [];
  for (const point of subject) {
    if (!parts.length || Buffer.byteLength(parts.at(-1)! + point) > 42) parts.push("");
    parts[parts.length - 1] += point;
  }
  const encoded = parts.map(part => "=?UTF-8?B?" + Buffer.from(part).toString("base64") + "?=").join("\r\n ");
  const payload = Buffer.from(body.replace(/\r\n?|\n/g, "\r\n")).toString("base64").match(/.{1,76}/g)!.join("\r\n");
  const mime = ["To: " + to, "Subject: " + encoded, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64", "", payload].join("\r\n");
  return { to, subject, body, raw: Buffer.from(mime).toString("base64url") };
}

export async function planMail(args: Input, account: GoogleAccount, get: GetMetadata) {
  const { action } = args;
  if (action === "draft" || action === "send") {
    const { to, subject, body, raw } = message(args);
    const send = action === "send";
    return plan(account, "gmailWrite", { action: send ? "Send email now" : "Create Gmail draft", to, subject, body },
      { url: gmail + (send ? "messages/send" : "drafts"), method: "POST", body: JSON.stringify(send ? { raw } : { message: { raw } }) });
  }
  if (action !== "trash") throw new Error("Unknown Gmail action.");
  only(args, "message_id");
  const messageId = id(args.message_id);
  const target = gmail + "messages/" + messageId;
  const url = target + "?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=List-Unsubscribe"
    + "&fields=id,labelIds,payload(headers),historyId,internalDate";
  const item = await get(url);
  if (item.id !== messageId || !Array.isArray(item.labelIds) || item.labelIds.includes("TRASH") || item.labelIds.includes("DRAFT")) {
    throw new Error("Choose an existing message outside Trash and Drafts.");
  }
  const headers = (item.payload as { headers?: { name: string; value: string }[] })?.headers;
  const header = (name: string) => headers?.find(entry => entry.name.toLowerCase() === name)?.value ?? "(none)";
  const preview = { action: "Move one Gmail message to Trash", from: header("from"), subject: header("subject"), message_id: messageId };
  const change = plan(account, "gmailDelete", preview, { url: target + "/trash", method: "POST", expectedId: messageId });
  change.check = { url, snapshot: JSON.stringify(item) };
  change.evidence = item;
  return change;
}

function time(value: unknown) {
  const text = string(value, 40);
  if (/^\d{4}-\d\d-\d\d$/.test(text) && Number.isFinite(Date.parse(text)) && new Date(text).toISOString().startsWith(text)) return { date: text };
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(text) || !Number.isFinite(Date.parse(text))) {
    throw new Error("Use RFC3339 timestamps with UTC offset, or dates for all-day events.");
  }
  return { dateTime: text };
}

export async function planEvent(args: Input, account: GoogleAccount, get: GetMetadata) {
  const { action } = args;
  if (action !== "create" && action !== "update" && action !== "delete") throw new Error("Unknown Calendar action.");
  if (!account.calendarIds.includes("primary")) throw new Error("The primary calendar is not enabled.");
  const deletion = action === "delete", create = action === "create";
  only(args, ...create ? [] : ["event_id"], ...deletion ? [] : ["title", "location", "description", "start", "end"]);
  const data: Input = {};
  if (create || args.title !== undefined) data.summary = string(args.title, 500);
  if (args.location !== undefined) data.location = string(args.location);
  if (args.description !== undefined) data.description = string(args.description, 8000);
  if (create || args.start !== undefined || args.end !== undefined) {
    const start = time(args.start), end = time(args.end);
    if (Boolean(start.date) !== Boolean(end.date) || Date.parse(String(args.start)) >= Date.parse(String(args.end))) {
      throw new Error("Choose a later end of the same kind. An all-day end date is exclusive.");
    }
    Object.assign(data, { start, end });
  }
  if (!deletion && !Object.keys(data).length) throw new Error("Choose event changes.");
  const eventId = create ? undefined : id(args.event_id);
  const target = eventId ? calendar + "/" + eventId : calendar;
  const preview: Input = { action: action + " primary calendar event" };
  let etag: string | undefined;
  let evidence: Input | undefined;
  if (eventId) {
    const item = await get(target + "?fields=id,etag,summary,start,end,status,organizer(self),recurrence,recurringEventId,"
      + "attendees(email,self),attendeesOmitted,eventType");
    evidence = item;
    if (item.id !== eventId || item.status === "cancelled" || item.recurrence || (item.organizer as Input)?.self !== true
      || (item.eventType && item.eventType !== "default") || typeof item.etag !== "string" || !/^"[\w-]+"$/.test(item.etag)) {
      throw new Error("Select a single active event you organize. Whole recurring series cannot be changed here.");
    }
    etag = item.etag;
    preview.event_id = eventId;
    preview.current = { title: item.summary, start: item.start, end: item.end };
    if (Array.isArray(item.attendees) && item.attendees.length) preview.notify_guests = item.attendees.map(person => person.email);
  }
  if (!deletion) preview.changes = data;
  const change = plan(account, deletion ? "calendarDelete" : "calendarWrite", preview, {
    url: target + "?sendUpdates=all", method: deletion ? "DELETE" : create ? "POST" : "PATCH",
    body: deletion ? undefined : JSON.stringify(data), etag, expectedId: eventId,
  });
  if (deletion) change.evidence = evidence;
  return change;
}

export async function planDriveAction(args: Input, account: GoogleAccount, get: GetMetadata) {
  const { action } = args;
  const trash = action === "trash", rename = action === "rename";
  only(args, "file_id", ...(trash ? [] : rename ? ["name"] : action === "replace_text" ? ["find", "content"] : ["content"]));
  const file = await ownedDriveFile(args.file_id, get);
  const url = driveMetadataUrl(file.id);
  const preview: Input = { action, file_id: file.id, name: file.name, version: file.version };
  let operation: Operation;
  if (trash || rename) {
    if (trash) preview.action = file.mimeType.endsWith(".folder") ? "Move Drive folder and its contents to Trash" : "Move Drive item to Trash";
    if (rename) preview.new_name = string(args.name, 255);
    operation = { url, method: "PATCH", expectedId: file.id, body: JSON.stringify(trash ? { trashed: true } : { name: preview.new_name }) };
  } else {
    if (file.mimeType !== docMime) throw new Error("Choose a native Google Doc. For uploaded files use update_file.");
    preview.content = string(args.content, 200000);
    const request = action === "append_doc" ? { insertText: { endOfSegmentLocation: {}, text: preview.content } }
      : { replaceAllText: { containsText: { text: string(args.find, 2000), matchCase: true }, replaceText: preview.content } };
    if (action === "replace_text") {
      preview.action = "Replace all exact matches in Google Docs";
      preview.find = args.find;
    }
    operation = { url: "https://docs.googleapis.com/v1/documents/" + file.id + ":batchUpdate", method: "POST",
      expectedId: file.id, body: JSON.stringify({ requests: [request] }) };
  }
  const change = plan(account, trash ? "driveDelete" : "driveEdit", preview, operation);
  change.check = { url, snapshot: JSON.stringify(file) };
  if (trash) change.evidence = file;
  return change;
}

export async function recheckTarget(change: GoogleChange, get: GetMetadata) {
  if (!change.check) return;
  const latest = googleProduct(change.service) === "drive" ? await ownedDriveFile(change.expectedId, get) : await get(change.check.url);
  if (JSON.stringify(latest) !== change.check.snapshot) throw new Error("The selected item changed. Review it again before confirming.");
}

export function googleReceipt(change: GoogleChange, data: Input) {
  const product = googleProduct(change.service);
  const resultId = product === "drive" && change.method === "POST" ? data.documentId : data.id;
  if (change.method === "DELETE") return { id: change.expectedId, action: change.preview.action };
  if (change.expectedId && change.expectedId !== resultId) throw new Error("Unexpected Google item.");
  if (change.service === "driveDelete" && data.trashed !== true) throw new Error("Trash status not confirmed.");
  const replies = data.replies as { replaceAllText?: { occurrencesChanged?: number } }[] | undefined;
  return { id: id(resultId), action: change.preview.action,
    ...(change.preview.find ? { replacements: replies?.[0]?.replaceAllText?.occurrencesChanged ?? 0 } : {}) };
}
