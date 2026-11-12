import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { unsavedSections } from "../lib/client/settingsDraft.ts";

/**
 * An API key, an endpoint or a limit typed into Settings vanished when Settings closed under it: Escape in the field,
 * ×, or a chat clicked in the sidebar before "Save settings" (audit 2026-10-21; the Tailscale form was the first
 * report, and its fix covered switching sections only).
 */
const settings = { maxTaskRequests: 160, maxRounds: 0, maxRunSeconds: 900, contextTokens: 32768, maxOutputTokens: 16384, reducerEndpoint: "", reducerModel: "",
  typeSafeEnabled: false, typeSafeModel: "jev-1.13.0", approvalMode: "ask", saveAttachments: true, jevStartChecks: true, jevAssistance: true, jevAnswerReview: true };
const connections = { endpoints: [{ id: "local", label: "Local", baseUrl: "http://127.0.0.1:8080/v1", type: "openai", model: "", contextTokens: null, keyConfigured: false }],
  defaultModel: "", searchProvider: "duckduckgo", searxngUrl: "", braveKeyConfigured: false, xSearchEndpoint: "", xSearchModel: "", imageEndpoint: "" };
const saved = { settings, connections };

test("each unsaved edit is marked on the section that shows it", () => {
  assert.deepEqual([...unsavedSections(saved, { settings, connections })], []);
  const key = { ...connections, endpoints: [{ ...connections.endpoints[0], apiKey: "sk-typed-but-not-saved" }] };
  assert.deepEqual([...unsavedSections(saved, { settings, connections: key })], ["connections"]);
  assert.deepEqual([...unsavedSections(saved, { settings: { ...settings, maxRunSeconds: 1200 }, connections })], ["agent"]);
  assert.deepEqual([...unsavedSections(saved, { settings: { ...settings, approvalMode: "auto" }, connections })], ["agent"]);
  assert.deepEqual([...unsavedSections(saved, { settings: { ...settings, jevAnswerReview: false }, connections })], ["services"]);
  assert.deepEqual([...unsavedSections(saved, { settings, connections: { ...connections, searchProvider: "brave", braveApiKey: "typed" } })], ["services"]);
  assert.deepEqual([...unsavedSections(saved, { settings, connections: { ...connections, imageModel: "gpt-image-2" } })], ["images"]);
  assert.deepEqual([...unsavedSections(saved, { settings, connections }, { typeSafeKey: true, remoteForm: true })].sort(), ["connections", "services"]);
  assert.deepEqual([...unsavedSections(null, { settings: null, connections: null })], [], "nothing is marked before Settings has loaded");
});

test("Settings asks before closing over unsaved edits, and Escape in a field stays in the field", () => {
  // app/AgentSettings.tsx has no component harness here, so these pin its wiring at the source.
  const editor = readFileSync(new URL("../app/AgentSettings.tsx", import.meta.url), "utf8");
  assert.match(editor, /const requestClose = \(\) => \{ if \(dirty\) setLeaving\(true\); else onClose\(\); \};/);
  assert.match(editor, /\["INPUT", "SELECT", "TEXTAREA"\]\.includes\(\(event\.target as HTMLElement\)\.tagName\)\) return;\s*if \(leaving\) setLeaving\(false\); else requestClose\(\);/);
  assert.match(editor, /onClick=\{requestClose\} aria-label="Close settings"/, "× asks too");
  assert.equal([...editor.matchAll(/>Done<\/button>/g)].length, [...editor.matchAll(/onClick=\{requestClose\}>Done<\/button>/g)].length, "every Done asks too");
  assert.doesNotMatch(editor, /onKeyDown=\{event => \{ if \(event\.key === "Escape" && !saving\) onClose\(\); \}\}/);
  for (const action of ["Save settings", "Discard changes", "Keep editing"]) assert.ok(editor.includes(`>${action}</button>`) || editor.includes(`"${action}"`), action);
  assert.match(editor, /useEffect\(\(\) => \{ if \(leaveAsked !== leaveAskedAtOpen\.current\) setLeaving\(true\); \}, \[leaveAsked\]\);/);
});

test("a chat, a new chat, a bot, Tasks or a file does not close Settings over unsaved edits", () => {
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /const canLeaveSettings = useCallback\(\(\) => \{\s*if \(!settingsDirty\.current\) return true;\s*setSettingsLeaveAsked\(value => value \+ 1\); return false;/);
  assert.match(page, /async \(id: string, viewBotId\?: string, targetMessageId\?: string \| null\) => \{\s*if \(!canLeaveEditor\(\) \|\| !canLeaveSettings\(\)\) return false;\s*setAgentSettingsOpen\(false\);/);
  for (const opener of ["const newConversation = useCallback(() => {", "const selectBot = (id: string) => {", "const openBotTasks = (id?: string) => {", "const openReview = useCallback((target: ReviewTarget) => {"]) {
    const at = page.indexOf(opener);
    assert.ok(at > 0, opener);
    assert.match(page.slice(at, at + 200), /if \(!canLeaveEditor\(\) \|\| !canLeaveSettings\(\)\) return;/, opener);
  }
  assert.match(page, /leaveAsked=\{settingsLeaveAsked\} onDirtyChange=\{onSettingsDirty\}/);
  assert.doesNotMatch(page, /setAgentSettingsOpen\(false\); void openConversation\(id\);/, "nothing closes Settings before the guard runs");
});
