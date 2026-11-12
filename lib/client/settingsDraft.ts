import type { ConnectionSettings, HarnessSettings } from "../types";

/**
 * Which Settings sections hold unsaved edits, for the marks beside their names. Settings is one draft saved by one
 * button across Connections, Image generator, Jev/X/search and Agent, and an API key or a limit typed into one of
 * them vanished when Settings closed under it - Escape in a field, ×, or a click on a chat (audit 2026-10-21; the
 * Tailscale form was the first report). Settings now asks before closing over unsaved edits; these say where they are.
 *
 * A field belongs to the section that shows it. Everything not named for another section is Agent's (settings) or
 * Jev, X & search's (connections), which is where the rest of each object is edited.
 */
const IMAGE_FIELDS = ["imageEndpoint", "imageModel", "imageAlwaysUse", "imageSize", "imagePath"];
const CONNECTION_FIELDS = ["endpoints", "ollamaDiscovery", "defaultModel"];
const JEV_FIELDS = ["typeSafeEnabled", "typeSafeModel", "jevStartChecks", "jevAssistance", "jevAnswerReview"];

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
