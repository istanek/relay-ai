export type GoogleService = "gmail" | "drive" | "calendar";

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

export const GOOGLE_SERVICE_SCOPES: Record<GoogleService, readonly string[]> = {
  gmail: ["https://www.googleapis.com/auth/gmail.readonly"],
  drive: ["https://www.googleapis.com/auth/drive.readonly"],
  calendar: ["https://www.googleapis.com/auth/calendar.calendarlist.readonly", "https://www.googleapis.com/auth/calendar.events.readonly"],
};
