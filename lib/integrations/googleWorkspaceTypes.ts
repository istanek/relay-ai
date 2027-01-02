export const GOOGLE_SERVICES = [
  "gmail", "gmailWrite", "gmailDelete", "drive", "driveWrite", "driveEdit", "driveDelete", "calendar", "calendarWrite", "calendarDelete",
] as const;
export type GoogleService = typeof GOOGLE_SERVICES[number];
export type GoogleProduct = "gmail" | "drive" | "calendar";
type Limit = { days: number; limit: number };
export type GoogleCleanupRules = {
  gmail?: Limit & { match: "newsletters" | "promotions" };
  drive?: Limit & { folder: string };
  calendar?: Limit & { prefix: string };
};
export type GoogleCleanup = { accountId: string; rules: GoogleCleanupRules };
export function googleProduct(service: GoogleService): GoogleProduct {
  return service.startsWith("gmail") ? "gmail" : service.startsWith("drive") ? "drive" : "calendar";
}
export const googleLabels = { gmail: "Gmail", drive: "Google Drive", calendar: "Google Calendar" };
export function googlePrerequisites(service: GoogleService): GoogleService[] {
  const product = googleProduct(service);
  return product === service ? [] : service === "driveEdit" ? ["drive", "driveWrite"] : [product];
}

export type GoogleGrant = { botId: string; services: GoogleService[] };

/** Public metadata only. OAuth credentials never enter renderer state. */
export type GoogleAccount = {
  id: string;
  subject: string;
  email: string;
  grantedScopes: string[];
  enabledServices: GoogleService[];
  grants: GoogleGrant[];
  calendarIds: string[];
  status: "connected" | "needs_reauth";
  connectedAt: number;
  updatedAt: number;
};

export type GoogleAuthorizationStatus = {
  id: string;
  status: "pending" | "exchanging" | "connected" | "cancelled" | "expired" | "error";
  error?: string;
};

export type GoogleWorkspaceSummary = {
  revision: string;
  configuration: { clientId: string; clientSecretConfigured: boolean; secureStorageAvailable: boolean };
  accounts: GoogleAccount[];
  authorization: GoogleAuthorizationStatus | null;
};

export type GoogleAccountAccess = { enabledServices: GoogleService[]; grants: GoogleGrant[]; calendarIds?: string[] };
export type GoogleAuthorizationRequest = { services: GoogleService[]; grants: GoogleGrant[]; accountId?: string };

const scope = (name: string) => "https://www.googleapis.com/auth/" + name;
const gmail = [scope("gmail.readonly")], drive = [scope("drive.readonly")];
const calendar = [scope("calendar.calendarlist.readonly"), scope("calendar.events.readonly")];
const driveWrite = [...drive, scope("drive.file")];
// Even when Google bundles operations in one scope, a Relay grant authorizes only the selected operation.
export const GOOGLE_SERVICE_SCOPES: Record<GoogleService, readonly string[]> = {
  gmail, gmailWrite: [...gmail, scope("gmail.compose")], gmailDelete: [...gmail, scope("gmail.modify")],
  drive, driveWrite, driveEdit: [...driveWrite, scope("drive")], driveDelete: [...drive, scope("drive")],
  calendar, calendarWrite: [...calendar, scope("calendar.events.owned")], calendarDelete: [...calendar, scope("calendar.events.owned")],
};
