import { z } from "zod";
import { googleProduct, type GoogleCleanup, type GoogleService } from "./googleWorkspaceTypes";

const limit = z.number().int().min(1).max(100);
const age = z.number().int().min(1).max(3650);
const schema = z.object({
  accountId: z.string().regex(/^[\w-]{1,160}$/),
  rules: z.object({
    gmail: z.object({ days: z.number().int().min(1).max(31), limit, match: z.enum(["newsletters", "promotions"]) }).strict().optional(),
    drive: z.object({ days: age, limit, folder: z.string().regex(/^[\w-]{8,256}$/) }).strict().optional(),
    calendar: z.object({ days: age, limit, prefix: z.string().trim().min(3).max(120).regex(/^[^\u0000-\u001f]+$/) }).strict().optional(),
  }).strict().refine(value => !!(value.gmail || value.drive || value.calendar)),
}).strict();

export function cleanupInput(input: unknown, accounts: { id: string; services: GoogleService[] }[]): GoogleCleanup | undefined {
  if (input === null || input === undefined) return;
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new Error("Complete the Google cleanup rules, including a valid time window and per-run limit.");
  const { accountId, rules } = parsed.data;
  const services = accounts.find(account => account.id === accountId)?.services;
  if (!services || Object.keys(rules).some(service => !services.includes(service as GoogleService)
    || !services.includes((service + "Delete") as GoogleService))) {
    throw new Error("Enable Read and Delete for this account and agent in Google Workspace before allowing cleanup.");
  }
  return parsed.data;
}

export function readCleanup(accountId: string, rules: string): GoogleCleanup | undefined {
  try {
    const parsed = schema.safeParse({ accountId, rules: JSON.parse(rules) });
    return parsed.success ? parsed.data : undefined;
  } catch { return; }
}

export function matchingLimit(config: GoogleCleanup, service: GoogleService, item: Item, started: number) {
  return matches(config, service, item, started) ? config.rules[googleProduct(service)]?.limit : undefined;
}

const day = 86400000;
type Item = Record<string, unknown>;

// Use only metadata from Google's response before approval. Neither tool arguments nor the task prompt prove a match.
function matches(config: GoogleCleanup, service: GoogleService, item: Item, started: number) {
  const { gmail, drive, calendar } = config.rules;
  if (service === "gmailDelete" && gmail) {
    const labels = item.labelIds, timestamp = Number(item.internalDate);
    if (!Array.isArray(labels) || !labels.length || !Number.isSafeInteger(timestamp)
      || timestamp < started - day * gmail.days || timestamp > started
      || labels.some(label => /^(?:TRASH|SPAM|DRAFT|SENT|STARRED|IMPORTANT)$/.test(label))) return false;
    if (gmail.match === "promotions") return labels.includes("CATEGORY_PROMOTIONS");
    const headers = (item.payload as Item)?.headers;
    return Array.isArray(headers) && headers.some(field => field?.name?.toLowerCase() === "list-unsubscribe" && !!field.value?.trim());
  }
  if (service === "driveDelete" && drive) {
    const modified = Date.parse(String(item.modifiedTime));
    return item.starred === false && Array.isArray(item.parents) && item.parents.length === 1 && item.parents[0] === drive.folder
      && typeof item.mimeType === "string" && !/google-apps\.(folder|shortcut)$/.test(item.mimeType)
      && modified > 0 && modified <= started - day * drive.days;
  }
  if (service === "calendarDelete" && calendar) {
    const end = item.end as Item | undefined;
    const finished = Date.parse(String(end?.dateTime ?? end?.date));
    return item.eventType === "default" && !item.recurrence && !item.recurringEventId && !item.attendeesOmitted
      && (!item.attendees || (Array.isArray(item.attendees) && !item.attendees.length))
      && typeof item.summary === "string" && item.summary.startsWith(calendar.prefix)
      && finished > 0 && finished <= started - day * calendar.days;
  }
  return false;
}
