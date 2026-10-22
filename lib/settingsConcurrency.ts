import { createHash } from "node:crypto";
export class SettingsConflict extends Error {
  readonly status: number;
  constructor(missing = false) { super(missing ? "Reload settings before saving; this request has no saved revision." : "Settings changed since this editor was opened. Your draft is preserved. Reload the saved values and review your changes before saving."); this.name = "SettingsConflict"; this.status = missing ? 428 : 409; }
}
export const settingsDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function requireSettingsRevision(expected: unknown, actual: string) {
  if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected)) throw new SettingsConflict(true);
  if (expected !== actual) throw new SettingsConflict();
}
