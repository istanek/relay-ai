import type { ConnectionSettings, HarnessSettings } from "./types";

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
