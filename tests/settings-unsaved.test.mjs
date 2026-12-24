import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { followSaved, unsavedSections } from "../lib/client/settingsDraft.ts";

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
  for (const opener of ["const newConversation = useCallback(() => {", "const selectBot = (id: string) => {", "const openPage = (page: typeof mainPage) => {", "const openReview = useCallback((target: ReviewTarget) => {"]) {
    const at = page.indexOf(opener);
    assert.ok(at > 0, opener);
    assert.match(page.slice(at, at + 200), /if \(!canLeaveEditor\(\) \|\| !canLeaveSettings\(\)\) return;/, opener);
  }
  assert.match(page, /leaveAsked=\{settingsLeaveAsked\} onDirtyChange=\{onSettingsDirty\}/);
  assert.doesNotMatch(page, /setAgentSettingsOpen\(false\); void openConversation\(id\);/, "nothing closes Settings before the guard runs");
});

/**
 * Local models > Advanced: after the app installed or updated the engine, the llama-server path field kept the old
 * path, counted as an unsaved change by itself, and Save settings wrote the old path back, or was refused for a path
 * that never existed and then held every other save (review of the redesign, 2026-12-19).
 */
test("the runtime path field follows a path the server changed, and only a typed path is a draft", () => {
  const draft = field => field.text !== field.saved;
  const standard = "C:\\Relay\\runtimes\\llama.cpp\\llama-server.exe", build = "C:\\Relay\\runtimes\\llama.cpp\\b13465-cuda\\llama-server.exe";
  const newer = "C:\\Relay\\runtimes\\llama.cpp\\b13500-cuda\\llama-server.exe", own = "D:\\llama\\llama-server.exe";

  const read = followSaved({ text: "", saved: "" }, standard);
  assert.deepEqual(read, { text: standard, saved: standard }, "the first read fills the empty field");
  const installed = followSaved(read, build);
  assert.deepEqual(installed, { text: build, saved: build }, "the engine was installed: the field shows the new path");
  assert.equal(draft(installed), false, "and a path the user did not type is no unsaved change");
  // The poll reports the same path many times, then the update's path: each report starts from the one before it.
  const updated = [build, build, newer, newer].reduce(followSaved, installed);
  assert.deepEqual(updated, { text: newer, saved: newer });

  const typed = { ...updated, text: own };
  assert.deepEqual(followSaved(typed, newer), { text: own, saved: newer }, "a path the user typed stays through a poll");
  const afterInstall = followSaved(typed, build);
  assert.deepEqual(afterInstall, { text: own, saved: build }, "and through an install that changes the saved one");
  assert.equal(draft(afterInstall), true, "it is the draft Save settings writes");
  assert.deepEqual(followSaved({ ...updated, text: "" }, newer), { text: newer, saved: newer }, "a cleared field shows the saved path again");

  // app/ModelLibrary.tsx has no component harness here, so these pin its wiring at the source.
  const library = readFileSync(new URL("../app/ModelLibrary.tsx", import.meta.url), "utf8");
  assert.match(library, /setRuntimePath\(field => followSaved\(field, data\.settings\.llamaExecutable\)\)/, "every read of the library goes through the rule");
  assert.match(library, /useSectionDraft\("local", "Local runtime path", Boolean\(!managedVllm && settings && exe !== runtimePath\.saved\),/);
});
