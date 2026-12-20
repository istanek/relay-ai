import type { ConnectionSettings, HarnessSettings, SettingsBase, SettingsStep } from "../types";

/**
 * Which Settings sections hold unsaved edits, for the marks beside their names. Settings is one draft saved by one
 * button across Connections, Image generator, Search, Answer checks and Agent, and an API key or a limit typed into one of
 * them vanished when Settings closed under it - Escape in a field, ×, or a click on a chat (audit 2026-10-21; the
 * Tailscale form was the first report). Settings now asks before closing over unsaved edits; these say where they are.
 *
 * A field belongs to the section that shows it. Everything not named for another section is Agent's (settings) or
 * Search's (connections), which is where the rest of each object is edited. Search's fields come back as "services",
 * the id of Answer checks: the two were one section before the redesign, and app/AgentSettings.tsx tells them apart.
 */
const IMAGE_FIELDS = ["imageEndpoint", "imageModel", "imageAlwaysUse", "imageSize", "imagePath"];
const CONNECTION_FIELDS = ["endpoints", "ollamaDiscovery", "defaultModel"];
const JEV_FIELDS = ["typeSafeEnabled", "typeSafeModel", "jevStartChecks", "jevAssistance", "jevAnswerReview", "jevService", "jevLocalUrl"];

export function unsavedSections(saved: { settings: HarnessSettings; connections: ConnectionSettings } | null,
  draft: { settings: HarnessSettings | null; connections: ConnectionSettings | null },
  pending: { typeSafeKey?: boolean; remoteForm?: boolean } = {}): Set<string> {
  const sections = new Set<string>();
  if (pending.typeSafeKey) sections.add("services");
  if (pending.remoteForm) sections.add("connections");
  if (!saved || !draft.settings || !draft.connections) return sections;
  const differs = (before: object, after: object, key: string) =>
    JSON.stringify((before as Record<string, unknown>)[key]) !== JSON.stringify((after as Record<string, unknown>)[key]);
  for (const key of new Set([...Object.keys(saved.settings), ...Object.keys(draft.settings)])) {
    if (differs(saved.settings, draft.settings, key)) sections.add(JEV_FIELDS.includes(key) ? "services" : "agent");
  }
  for (const key of new Set([...Object.keys(saved.connections), ...Object.keys(draft.connections)])) {
    if (differs(saved.connections, draft.connections, key)) sections.add(IMAGE_FIELDS.includes(key) ? "images" : CONNECTION_FIELDS.includes(key) ? "connections" : "services");
  }
  return sections;
}

/** A text field over a value the server can change by itself, with the value the server last reported for it. */
export type FollowedField = { text: string; saved: string };

/**
 * The server reported the saved value again, as it does for the llama-server path after the app installed or updated
 * the engine. A field the user has not typed in follows it: one that is empty, or that still shows the value reported
 * before. What they typed stays, and differs from the saved value: that, and only that, is the field's unsaved draft.
 *
 * The value reported before travels with the field. Kept in a ref beside it, it was already overwritten with the new
 * value when React ran the queued update, so the field never followed and Save wrote the old path back.
 */
export function followSaved(field: FollowedField, saved: string): FollowedField {
  return { text: !field.text || field.text === field.saved ? saved : field.text, saved };
}

/**
 * A value in a section of Settings that reads what is saved again each time it is shown. The section stays mounted
 * behind the others, to keep what was typed into it, and what is saved can change meanwhile. `shown` is what the
 * section shows and `saved` what the read before found: a value nobody changed takes what this read found, and a
 * changed one stays as it is, the section's unsaved draft against what was found. A field the user emptied is a
 * changed one here, where followSaved fills it again: emptying a field can be the change that is about to be saved.
 */
export function followRead<T>(shown: T, saved: T, found: T): T {
  return JSON.stringify(shown) === JSON.stringify(saved) ? found : shown;
}

/** Three-way merge preserves independent footer/window changes; overlapping edits require an explicit review. */
export function mergeSettingsDraft<T>(base: T, draft: T, current: T): { value: T; conflicts: string[] } {
  const conflicts: string[] = [];
  const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const object = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === "object" && !Array.isArray(v));
  const merge = (before: unknown, local: unknown, remote: unknown, path: string): unknown => {
    if (equal(local, before)) return remote;
    if (equal(remote, before) || equal(local, remote)) return local;
    if (object(before) && object(local) && object(remote)) return Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(local), ...Object.keys(remote)])].map(key => [key, merge(before[key], local[key], remote[key], path ? `${path}.${key}` : key)]).filter(([, value]) => value !== undefined));
    if ([before, local, remote].every(value => Array.isArray(value) && value.every(item => object(item) && typeof item.id === "string"))) {
      const [b, l, r] = [before, local, remote].map(value => new Map((value as { id: string }[]).map(item => [item.id, item])));
      return [...new Set([...l.keys(), ...r.keys(), ...b.keys()])].map(id => merge(b.get(id), l.get(id), r.get(id), `${path}.${id}`)).filter(value => value !== undefined);
    }
    conflicts.push(path); return local;
  };
  return { value: merge(base, draft, current, "") as T, conflicts };
}

/**
 * The saved state the editor's draft is based on, after a section of Settings saved by itself. The step is that save
 * (lib/storage/settingsRevision.ts settingsStep): when it starts at the editor's base, nothing else changed in
 * between and the base moves to where the step ends; otherwise the base stays, and the editor's own Save finds the
 * other change and refuses, as it must.
 */
export function advanceSettingsBase(base: SettingsBase, step: SettingsStep): SettingsBase {
  return step.before.revision === base.revision && step.before.credentialRevision === base.credentialRevision ? step.after : base;
}

const stepListeners = new Set<(step: SettingsStep) => void>();
const isBase = (value: unknown): value is SettingsBase =>
  Boolean(value) && typeof (value as SettingsBase).revision === "string" && typeof (value as SettingsBase).credentialRevision === "string";
/** A section's save answered: its step, when the answer carries one, goes to the open editor (none is open outside Settings). */
export function reportSettingsStep(answer: unknown): void {
  const step = (answer as { settingsStep?: SettingsStep } | null)?.settingsStep;
  if (step && isBase(step.before) && isBase(step.after)) for (const listener of stepListeners) listener(step);
}
/** The editor listens while it is open; the returned function stops it. */
export function onSettingsStep(listener: (step: SettingsStep) => void): () => void {
  stepListeners.add(listener);
  return () => { stepListeners.delete(listener); };
}
