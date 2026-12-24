import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { createConversation, closeDb, finishRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { pendingApprovals, decideApproval, approveCodingAction, offeredCommands } from "../lib/tools/toolApprovals.ts";
import { canStopAskingForApproval } from "../lib/tools/toolApprovalPolicy.ts";
import { readWorkspaceFile, editWorkspaceFile, liesBelow } from "../lib/tools/workspace.ts";
import { GET } from "../app/api/tool-approvals/route.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), IMAGE_GENERATOR_ENDPOINT: "" });
  // Approval semantics, not a deadline test: cold ARM cmdlets may take >30s.
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto", maxRunSeconds: 180 });
  const conv = createConversation("Auto mode"), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return { root: temp.path, entry, conv, context: { conversationId: conv.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal } };
}
/** A run of its own in a new conversation over the same workspace: rejecting a card stops its run. */
function runIn(root) {
  const conv = createConversation("Auto mode"), entry = beginRun(conv.id, root, "test", "test-model");
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return { conversationId: conv.id, runId: entry.run.id, workspace: root, signal: entry.controller.signal };
}
async function pending(id) { for (let i = 0; i < 200; i++) { const result = pendingApprovals(id)[0]; if (result) return result; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error("No approval requested"); }

test("Auto mode runs ordinary commands unattended but pauses a command that ends other processes", async () => {
  const { entry, conv, context } = setup();
  const plain = await executeTool("run_command", { command: process.platform === "win32" ? "Write-Output ok" : "echo ok" }, context);
  assert.equal(plain.result.exitCode, 0); assert.match(plain.result.stdout, /ok/); assert.equal(pendingApprovals(conv.id).length, 0);
  const action = executeTool("run_command", { command: "Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force" }, context);
  const rejection = assert.rejects(action, /Stopped|rejected/), approval = await pending(conv.id);
  assert.equal(approval.tool, "run_command"); assert.equal(approval.risk.kind, "process-termination"); assert.match(approval.risk.match, /^Stop-Process/);
  const fetched = await (await GET(new Request(`http://localhost/api/tool-approvals?conversationId=${conv.id}`))).json();
  assert.equal(fetched.approvals[0].risk.kind, "process-termination", "The UI receives the reason for pausing.");
  decideApproval(approval.id, entry.run.id, false); await rejection;
  assert.equal(entry.controller.signal.aborted, true, "Rejecting a coding action stops the run, as in Ask mode.");
});

test("Auto mode also pauses a fused verification command that would delete outside the workspace, before the file is written", async () => {
  const { root, entry, conv, context } = setup();
  const action = executeTool("write_file", { path: "note.txt", content: "hello", verify_command: "Remove-Item -Recurse -Force $env:USERPROFILE\\Desktop\\old" }, context);
  const rejection = assert.rejects(action, /Stopped|rejected/), approval = await pending(conv.id);
  assert.equal(approval.risk.kind, "deletion-outside-workspace");
  assert.equal(existsSync(join(root, "note.txt")), false, "Nothing is written before the decision.");
  decideApproval(approval.id, entry.run.id, false); await rejection;
  assert.equal(existsSync(join(root, "note.txt")), false);
});

test("Auto mode does not pause in-workspace cleanup or a fused test command", async () => {
  const { root, conv, context } = setup();
  const written = await executeTool("write_file", { path: "note.txt", content: "hello", verify_command: process.platform === "win32" ? "Write-Output verified" : "echo verified" }, context);
  assert.equal(written.result.verification.exitCode, 0); assert.equal(pendingApprovals(conv.id).length, 0);
  // Give cold native Windows ARM cmdlet imports time; approval behavior is what this test asserts.
  const cleanup = await executeTool("run_command", { command: process.platform === "win32" ? "Remove-Item -Recurse -Force .\\nothing -ErrorAction SilentlyContinue; Write-Output done" : "rm -rf ./nothing; echo done", timeout_seconds: 60 }, context);
  assert.match(cleanup.result.stdout, /done/); assert.equal(pendingApprovals(conv.id).length, 0);
  assert.equal(existsSync(join(root, "note.txt")), true);
});

/** The card an action waits on, or null when it went through without one. A card is rejected here, so the action settles. */
async function asked(tool, args, context, root) {
  const action = approveCodingAction(tool, args, context, root).then(() => null, error => error);
  const card = await Promise.race([action, pending(context.conversationId)]);
  if (!card || card instanceof Error) { if (card) throw card; return null; }
  decideApproval(card.id, context.runId, false); await action;
  return card;
}
const remove = path => process.platform === "win32" ? `Remove-Item -Recurse -Force "${path}"` : `rm -rf "${path}"`;
// A full path counts as inside only when it is made of plain names (lib/security/commandSafety.ts). In a workspace
// whose path is not plain, such a deletion asks as before, which is the safe side and not what these tests are about.
const plain = root => /^(?:[a-z]:)?(?:[\\/][\p{L}\p{N}\p{M}_.+@ -]+)+$/iu.test(root) && !/\.\.|[\\/] | [\\/]| $|\.[\\/]|\.$/.test(root);
/** A link to a folder, taken away again before the workspace is: a junction needs no privilege on Windows; elsewhere the type is ignored. */
function link(target, path) {
  symlinkSync(target, path, "junction");
  cleanups.push(() => { try { unlinkSync(path); } catch { rmdirSync(path); } });
}

// Terminal-Bench, 2026-12-20: `rm -rf /app/.venv` in the workspace /app raised this card, and a run with nobody to
// answer waited on it until it was killed (lib/security/commandSafety.ts).
test("Auto mode does not pause a recursive deletion named by its absolute path inside the workspace", async t => {
  const { root, conv, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  mkdirSync(join(root, "build", "cache"), { recursive: true });
  for (const path of [join(root, "build"), join(root, "build", "cache"), join(root, "not-there-yet"), join(root, "not-there", "nor-this")]) {
    assert.equal(await asked("run_command", { command: remove(path) }, context, root), null, remove(path));
  }
  // After a change to the workspace by its full path, and as a write's verify_command, which starts in the workspace too.
  const after = process.platform === "win32" ? `cd "${root}"; Remove-Item -Recurse -Force build` : `cd "${root}" && rm -rf build`;
  assert.equal(await asked("run_command", { command: after }, context, root), null, after);
  assert.equal(await asked("write_file", { path: "note.txt", content: "x", verify_command: remove(join(root, "build")) }, context, root), null);
  assert.equal(pendingApprovals(conv.id).length, 0);
  assert.equal(existsSync(join(root, "build", "cache")), true, "approval was asked about, nothing ran");
});

test("Auto mode still pauses a recursive deletion that leaves the workspace by a path or through a link", async () => {
  const { root, context } = setup();
  const elsewhere = tempWorkspace(); cleanups.push(() => elsewhere.cleanup());
  mkdirSync(join(elsewhere.path, "kept"));
  link(elsewhere.path, join(root, "link"));
  // Rejecting a card stops its run (as in Ask mode), so each case after the first gets a run of its own.
  const paths = [join(elsewhere.path, "kept"), join(root, "link", "kept"), join(root, "link"), join(root, "link", "not-there"), `${root}${sep}..${sep}sibling`];
  for (const [index, path] of paths.entries()) {
    const card = await asked("run_command", { command: remove(path) }, index ? runIn(root) : context, root);
    assert.equal(card?.risk.kind, "deletion-outside-workspace", remove(path));
  }
  // A relative name that goes through the link, after the command changed to the working folder by its full path.
  const through = process.platform === "win32" ? `cd "${root}"; Remove-Item -Recurse -Force link\\kept` : `cd "${root}" && rm -rf link/kept`;
  assert.equal((await asked("run_command", { command: through }, runIn(root), root))?.risk.kind, "deletion-outside-workspace", through);
  assert.equal(existsSync(join(elsewhere.path, "kept")), true);
});

// Found by the fourth reading of an earlier form (2026-12-20): a link in the workspace that leads back to the
// workspace itself (`include/<project> -> ..`, a GOPATH link). With a separator after its name rm goes through it and
// empties the workspace. The disk is asked whether a place lies below the workspace, not whether it is in it.
test("Auto mode pauses a recursive deletion of the workspace itself through a link inside it", async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  mkdirSync(join(root, "tools", "src"), { recursive: true }); mkdirSync(join(root, "docs"));
  // A link's text is compared with the workspace's real path to the letter: the links are made with that path, so
  // that the test holds in a checkout whose path is written otherwise than it is on disk.
  const real = realpathSync.native(root);
  link(real, join(root, "self")); link(real, join(root, "tools", "src", "proj"));
  const self = join(root, "self"), tools = join(root, "tools");
  const commands = process.platform === "win32"
    ? [`Remove-Item -Recurse -Force "${self}\\"`, `Remove-Item -Recurse -Force "${self}"`, `cd "${tools}"; Remove-Item -Recurse -Force src\\proj\\`, `cd "${self}"; Remove-Item -Recurse -Force docs`]
    : [`rm -rf "${self}/"`, `rm -rf "${self}"`, `cd "${tools}" && rm -rf src/proj/`, `cd "${self}" && rm -rf docs`];
  for (const [index, command] of commands.entries()) {
    assert.equal((await asked("run_command", { command }, index ? runIn(root) : context, root))?.risk.kind, "deletion-outside-workspace", command);
  }
  // A place below such a link lies below the workspace on disk too.
  assert.equal(await asked("run_command", { command: remove(join(self, "docs")) }, runIn(root), root), null);
  assert.equal(existsSync(join(root, "docs")), true);
});

// The same reading: a junction whose target is a volume path, \\?\Volume{...}\folder, reads as a plain directory to
// lstat (tests/remove-tree.test.mjs), and the real path Node walks to by itself does not leave it. The operating
// system's own real path does.
test("Auto mode pauses a recursive deletion through a junction that lstat reports as a directory", { skip: process.platform !== "win32" }, async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  const elsewhere = tempWorkspace(); cleanups.push(() => elsewhere.cleanup());
  mkdirSync(join(elsewhere.path, "kept"));
  const volume = execFileSync("mountvol", [elsewhere.path.slice(0, 3), "/L"], { encoding: "utf8", windowsHide: true }).trim();
  const disguised = join(root, "vl");
  execFileSync("cmd.exe", ["/d", "/c", "mklink", "/J", disguised, join(volume, elsewhere.path.slice(3))], { windowsHide: true, stdio: "ignore" });
  cleanups.push(() => rmdirSync(disguised));
  assert.equal(lstatSync(disguised).isDirectory(), true, "the premise: lstat does not see the link");
  for (const [index, path] of [join(disguised, "kept"), disguised, join(disguised, "not-there")].entries()) {
    assert.equal((await asked("run_command", { command: remove(path) }, index ? runIn(root) : context, root))?.risk.kind, "deletion-outside-workspace", remove(path));
  }
  assert.equal(existsSync(join(elsewhere.path, "kept")), true);
});

// Found by the readings of this form (2026-12-21): a place that leaves the workspace through one link and comes back
// through a second one, which lies outside. What that second link leads to is in the workspace, but the link itself
// is an entry of a folder that is not: rm, given no separator after the name, takes that entry away. And a way that
// leaves the workspace may lead elsewhere for the shell than for the app (a link to /proc/self/cwd). So no name on
// the way to a place may lead out of the workspace, wherever the way ends.
test("Auto mode pauses a recursive deletion whose way leaves the workspace, also when it leads back into it", async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  const elsewhere = tempWorkspace(); cleanups.push(() => elsewhere.cleanup());
  mkdirSync(join(root, "sub", "deep"), { recursive: true });
  link(elsewhere.path, join(root, "out")); link(join(root, "sub"), join(elsewhere.path, "back"));
  const back = join(root, "out", "back");
  const after = process.platform === "win32" ? `cd "${root}"; Remove-Item -Recurse -Force out\\back` : `cd "${root}" && rm -rf out/back`;
  for (const [index, command] of [remove(back), after].entries()) {
    assert.equal((await asked("run_command", { command }, index ? runIn(root) : context, root))?.risk.kind, "deletion-outside-workspace", command);
  }
  // What lies below that link is the workspace's own, and the way to it still left the workspace.
  assert.equal((await asked("run_command", { command: remove(join(back, "deep")) }, runIn(root), root))?.risk.kind, "deletion-outside-workspace");
  // The same folder by a way that stays in the workspace.
  assert.equal(await asked("run_command", { command: remove(join(root, "sub", "deep")) }, runIn(root), root), null);
  assert.equal(existsSync(join(elsewhere.path, "back")), true); assert.equal(existsSync(join(root, "sub", "deep")), true);
});

// Found by Main on 26b28869 (2026-12-21) and shown there for real. The app's server runs on Electron's Node, whose own
// fs takes a name that ends in .asar for an archive and keeps what it first saw of such a name: a file of that name
// which a link then replaces stays "not there" to it, and a name that is not there ended the look with yes. The look
// asks the disk itself (original-fs), as lib/platform/removeTree.ts does. Only a run on Electron's Node tells
// (npm test -- --electron-node): plain Node always saw the link.
test("Auto mode pauses a recursive deletion through a link that took the place of a file named like an archive", async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  const elsewhere = tempWorkspace(); cleanups.push(() => elsewhere.cleanup());
  mkdirSync(join(elsewhere.path, "Data"));
  const named = join(root, "Q.asar"), windows = process.platform === "win32";
  writeFileSync(named, "no archive");
  // The app sees the name while it is a file, as a read of it or a listing would.
  assert.equal(lstatSync(named, { throwIfNoEntry: false })?.isSymbolicLink() ?? false, false);
  // Another program puts a link in its place, as a command of the run would.
  if (windows) { execFileSync("cmd.exe", ["/d", "/c", "del", named], { windowsHide: true }); execFileSync("cmd.exe", ["/d", "/c", "mklink", "/J", named, elsewhere.path], { windowsHide: true, stdio: "ignore" }); }
  else { execFileSync("rm", [named]); execFileSync("ln", ["-s", elsewhere.path, named]); }
  cleanups.push(() => windows ? execFileSync("cmd.exe", ["/d", "/c", "rmdir", named], { windowsHide: true }) : execFileSync("rm", [named]));
  const after = windows ? `cd "${named}"; Remove-Item -Recurse -Force Data` : `cd "${named}" && rm -rf Data`;
  for (const [index, command] of [remove(join(named, "Data")), after, remove(named)].entries()) {
    assert.equal((await asked("run_command", { command }, index ? runIn(root) : context, root))?.risk.kind, "deletion-outside-workspace", command);
  }
  assert.equal(existsSync(join(elsewhere.path, "Data")), true);
});

// A name the walk does not find ends it. For a name the command wrote that is a yes: nothing is there to delete. For
// a name out of a link's text it is a no: the walk reads the disk through Node, the shell through the system, and
// where the two differ about a name (above; or a text that is not valid UTF-8, which Node cannot spell) the system
// may find what Node does not. A link that leads to nothing therefore asks, also one that leads into the workspace.
test("Auto mode pauses a recursive deletion through a link whose text names nothing", async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  mkdirSync(join(root, "sub"));
  link(join(root, "sub", "not-there"), join(root, "dangling"));
  for (const [index, path] of [join(root, "dangling"), join(root, "dangling", "x")].entries()) {
    assert.equal((await asked("run_command", { command: remove(path) }, index ? runIn(root) : context, root))?.risk.kind, "deletion-outside-workspace", remove(path));
  }
  // The same place by the names the command writes is nothing to delete, and runs.
  assert.equal(await asked("run_command", { command: remove(join(root, "sub", "not-there", "x")) }, runIn(root), root), null);
});

// Found by reading (Main's readers of 26b28869, 2026-12-21), not run by anyone: an account here cannot make a symbolic
// link. Windows takes the steps up in a link's text out of the text: `jin\..` is nothing to it, whatever jin leads
// to. The walk takes a step up on disk, from where jin leads. With `jin -> a\b` the text `jin\..\..\out` is the
// workspace's own `out` to the walk and a folder beside the workspace to Windows. On Windows such a text asks.
test("on Windows a link whose text holds a step up asks", { skip: process.platform !== "win32" }, async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  mkdirSync(join(root, "a", "b"), { recursive: true }); mkdirSync(join(root, "out", "x"), { recursive: true });
  link(realpathSync.native(join(root, "a", "b")), join(root, "jin"));
  try { symlinkSync("jin\\..\\..\\out", join(root, "L"), "dir"); }
  catch (error) { if (error.code === "EPERM") return t.skip("this account cannot create symbolic links"); throw error; }
  cleanups.push(() => rmdirSync(join(root, "L")));
  for (const [index, path] of [join(root, "L", "x"), join(root, "L")].entries()) {
    assert.equal((await asked("run_command", { command: remove(path) }, index ? runIn(root) : context, root))?.risk.kind, "deletion-outside-workspace", remove(path));
  }
});

// The look is exported, so that a trial can ask it directly. It takes a place only as the review writes one: the
// working folder as it was given, a separator, and names.
test("the look at the disk takes only a place written below the working folder", () => {
  const { root } = setup();
  mkdirSync(join(root, "lication", "x"), { recursive: true });
  const look = liesBelow(root);
  assert.equal(look(join(root, "lication", "x")), true);
  assert.equal(look(`${root}lication${sep}x`), false, "a path that only begins with the folder's letters");
  assert.equal(look(root), false, "the folder itself");
  assert.equal(look(`${root}${sep}`), false);
  assert.equal(look(join(root, "..", "elsewhere")), false);
});

// Found by Main on 9cb092bd and shown there for real (2026-12-21): a file outside the workspace went. Windows keeps a
// name that holds half of a UTF-16 pair. Node cannot spell it and puts replacement characters in its place. A
// junction written as a volume path, which lstat calls a folder, led to a folder of such a name; its real path, taken
// as text, named a folder that is not there, the command's next name was "not found" below it, and that counted as
// nothing to delete, while the shell went on through a link out. A name's real path is read as bytes now, as the
// workspace's own and a link's text are: the three ways text comes from the disk into the walk.
test("Auto mode pauses a recursive deletion below a folder whose name the app cannot spell", { skip: process.platform !== "win32" }, async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  const elsewhere = tempWorkspace(); cleanups.push(() => elsewhere.cleanup());
  mkdirSync(join(elsewhere.path, "outside", "docs"), { recursive: true });
  // Node can neither make nor remove a folder of such a name. .NET does both, and removes the links first, each as a link.
  const script = join(elsewhere.path, "state.ps1"), outside = join(elsewhere.path, "outside");
  writeFileSync(script, ["param([string]$w, [string]$outside, [string]$step)", "$ErrorActionPreference = 'Stop'", "$odd = Join-Path $w ('X' + [char]0xD800)",
    "if ($step -eq 'make') {", "  [IO.Directory]::CreateDirectory($odd) | Out-Null", "  $volume = (mountvol ($w.Substring(0, 3)) /L).Trim()",
    "  cmd /d /c mklink /J (Join-Path $odd 'y') $outside | Out-Null", "  cmd /d /c mklink /J (Join-Path $w 'vj') ($volume + $odd.Substring(3)) | Out-Null", "} else {",
    "  foreach ($link in @((Join-Path $w 'vj'), (Join-Path $odd 'y'))) { if ([IO.Directory]::Exists($link)) { [IO.Directory]::Delete($link, $false) } }",
    "  if ([IO.Directory]::Exists($odd)) { [IO.Directory]::Delete($odd, $false) }", "}"].join("\r\n"));
  const state = step => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-w", root, "-outside", outside, "-step", step],
    { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  cleanups.push(() => state("remove"));
  state("make");
  assert.equal(existsSync(join(root, "vj", "y", "docs")), true, "the premise: through the junction and the link the shell reaches the folder outside");
  const after = `cd "${join(root, "vj", "y")}"; Remove-Item -Recurse -Force docs`;
  for (const [index, command] of [remove(join(root, "vj", "y", "docs")), after, remove(join(root, "vj", "y"))].entries()) {
    assert.equal((await asked("run_command", { command }, index ? runIn(root) : context, root))?.risk.kind, "deletion-outside-workspace", command);
  }
  assert.equal(existsSync(join(outside, "docs")), true);
});

// Links that lead to each other never end. The walk gives up after a fixed number of names, and the command asks.
test("Auto mode pauses a recursive deletion through links that lead to each other", async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  link(join(root, "b"), join(root, "a")); link(join(root, "a"), join(root, "b"));
  const started = performance.now();
  for (const [index, path] of [join(root, "a", "x"), join(root, "a")].entries()) {
    assert.equal((await asked("run_command", { command: remove(path) }, index ? runIn(root) : context, root))?.risk.kind, "deletion-outside-workspace", remove(path));
  }
  assert.ok(performance.now() - started < 5000, `took ${Math.round(performance.now() - started)} ms`);
});

// A relative link's text may step up. Each step is taken on disk, to the parent of the folder the walk stands in and
// never above the workspace; it is not taken out of the text, where `b/..` would be nothing although `b` is a link
// that leads elsewhere. Not run on Windows, where a relative link needs a privilege.
test("Auto mode follows the steps up in a relative link's text on disk", { skip: process.platform === "win32" }, async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  const elsewhere = tempWorkspace(); cleanups.push(() => elsewhere.cleanup());
  mkdirSync(join(root, "a")); mkdirSync(join(root, "sub", "kept"), { recursive: true }); mkdirSync(join(elsewhere.path, "dir"));
  const relative = (text, path) => { symlinkSync(text, path); cleanups.push(() => unlinkSync(path)); };
  relative("../sub", join(root, "a", "side")); relative("..", join(root, "a", "up")); relative("../..", join(root, "a", "above"));
  relative(join(elsewhere.path, "dir"), join(root, "b")); relative("b/../c", join(root, "trick"));
  // A text that is not valid UTF-8: the system follows its bytes, and Node cannot spell them.
  relative(Buffer.concat([Buffer.from(`${root}/sub/`), Buffer.from([0xff, 0xfe])]), join(root, "bytes"));
  // A workspace named through a link whose real path holds such a name: Node would find no name below it, and a
  // name the command wrote that is not found counts as nothing to delete. No place of such a workspace is read.
  // Not on macOS: its file system refuses to create such a name, so no workspace there can hold one.
  if (process.platform === "darwin") t.diagnostic("macOS creates no name that is not valid UTF-8");
  else {
    const unspelled = Buffer.concat([Buffer.from(`${elsewhere.path}/d`), Buffer.from([0xff])]), named = join(elsewhere.path, "named");
    mkdirSync(Buffer.concat([unspelled, Buffer.from("/ws/build")]), { recursive: true });
    symlinkSync(join(elsewhere.path, "dir"), Buffer.concat([unspelled, Buffer.from("/ws/out")]));
    relative(Buffer.concat([unspelled, Buffer.from("/ws")]), named);
    assert.equal((await asked("run_command", { command: `rm -rf "${named}/out/kept"` }, runIn(root), named))?.risk.kind, "deletion-outside-workspace");
    // Only where the file system keeps such a name as it was given: a Windows disk seen from Linux stores another.
    const real = realpathSync.native(named, { encoding: "buffer" });
    if (Buffer.from(real.toString("utf8"), "utf8").equals(real)) t.diagnostic("this file system does not keep a name that is not valid UTF-8");
    else assert.equal((await asked("run_command", { command: `rm -rf "${named}/build"` }, runIn(root), named))?.risk.kind, "deletion-outside-workspace");
  }
  for (const command of [`rm -rf "${root}/a/side/kept"`, `rm -rf "${root}/a/up/sub/kept"`]) {
    assert.equal(await asked("run_command", { command }, runIn(root), root), null, command);
  }
  // The workspace itself, a place above it, and a text that by its letters stays in the workspace and on disk does not.
  const asks = [`rm -rf "${root}/a/up/"`, `rm -rf "${root}/a/up"`, `rm -rf "${root}/a/above/x"`, `rm -rf "${root}/trick"`, `rm -rf "${root}/trick/x"`,
    `rm -rf "${root}/bytes"`, `rm -rf "${root}/bytes/x"`];
  for (const [index, command] of asks.entries()) {
    assert.equal((await asked("run_command", { command }, index ? runIn(root) : context, root))?.risk.kind, "deletion-outside-workspace", command);
  }
});

// Linux hands each process its own answer for /proc/self/cwd: to the app it is the app's folder, to rm the folder the
// command runs in. With the app standing below the workspace, the app's real path of such a link is in the workspace
// and rm's is the workspace itself, which `rm -rf <link>/` would empty. The link's own text leads out, and that asks.
test("Auto mode pauses a recursive deletion through a link that leads elsewhere for each process", { skip: !existsSync("/proc/self/cwd") }, async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  mkdirSync(join(root, "server", "data"), { recursive: true });
  symlinkSync("/proc/self/cwd", join(root, "m")); cleanups.push(() => unlinkSync(join(root, "m")));
  symlinkSync("/proc/self/cwd/..", join(root, "up")); cleanups.push(() => unlinkSync(join(root, "up")));
  const here = process.cwd(); process.chdir(join(root, "server", "data")); cleanups.push(() => process.chdir(here));
  const commands = [`rm -rf "${root}/m/"`, `rm -rf "${root}/up/"`, `cd "${root}/m" && rm -rf data`, `rm -rf "${root}/m/data"`];
  for (const [index, command] of commands.entries()) {
    assert.equal((await asked("run_command", { command }, index ? runIn(root) : context, root))?.risk.kind, "deletion-outside-workspace", command);
  }
});

// The same reading: Windows tells names apart by its own table, in which the Kelvin sign (U+212A) is no `k`, while
// JavaScript's lower case makes the two one letter. A folder beside the workspace whose name differs only so is
// another folder, and a real path in it is not below the workspace's.
test("Auto mode pauses a recursive deletion in a folder beside the workspace whose name is the same only in lower case", { skip: process.platform !== "win32" }, async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  const twin = join(dirname(root), basename(root).replace("spark", "spar\u212A"));
  assert.notEqual(twin, root); assert.equal(basename(twin).toLowerCase(), basename(root).toLowerCase());
  mkdirSync(join(twin, "data"), { recursive: true }); cleanups.push(() => rmSync(twin, { recursive: true, force: true }));
  link(twin, join(root, "j"));
  assert.equal(existsSync(join(root, "data")), false, "the premise: the twin is another folder to Windows");
  const commands = [remove(join(root, "j", "data")), `cd "${join(root, "j", "data")}"; Remove-Item -Recurse -Force x`];
  for (const [index, command] of commands.entries()) {
    assert.equal((await asked("run_command", { command }, index ? runIn(root) : context, root))?.risk.kind, "deletion-outside-workspace", command);
  }
  assert.equal(existsSync(join(twin, "data")), true);
});

test("Auto mode pauses a recursive deletion through a link that leads to nothing, and reads a workspace named through a link", async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  const elsewhere = tempWorkspace(); cleanups.push(() => elsewhere.cleanup());
  mkdirSync(join(elsewhere.path, "missing")); mkdirSync(join(root, "build"));
  link(join(elsewhere.path, "missing"), join(root, "gone")); rmdirSync(join(elsewhere.path, "missing"));
  // A name that is there and cannot be followed is no place below the workspace.
  for (const [index, path] of [join(root, "gone"), join(root, "gone", "x")].entries()) {
    assert.equal((await asked("run_command", { command: remove(path) }, index ? runIn(root) : context, root))?.risk.kind, "deletion-outside-workspace", remove(path));
  }
  // A workspace named through a link to it: its places are compared with that name and found below its real folder.
  // The same place by the folder's real name is no place of a workspace named otherwise.
  const named = join(elsewhere.path, "ws"); link(root, named);
  assert.equal(await asked("run_command", { command: remove(join(named, "build")) }, runIn(root), named), null);
  assert.equal((await asked("run_command", { command: remove(join(root, "build")) }, runIn(root), named))?.risk.kind, "deletion-outside-workspace");
  assert.equal(existsSync(join(root, "build")), true);
});

// What a task may be allowed in advance. Owner's decision of 2026-12-21 under rule 3 of AGENTS.md: asked "Smí karta
// plánu nabízet úklid úplnou cestou mezi příkazy povolené úloze?", the owner answered "Ano, i na kartě". Before the
// rule on full paths such a command was refused there as one that asks in every run. The disk is looked at when the
// card is made, and the run judges the command again before it starts it.
test("a schedule card may offer a cleanup named by full paths, and not one whose way leaves the workspace or that holds another program", async t => {
  const { root } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  const elsewhere = tempWorkspace(); cleanups.push(() => elsewhere.cleanup());
  mkdirSync(join(root, "build")); mkdirSync(join(elsewhere.path, "kept")); link(elsewhere.path, join(root, "link"));
  assert.deepEqual(offeredCommands([remove(join(root, "build"))], root).map(offer => offer.command), [remove(join(root, "build"))]);
  assert.throws(() => offeredCommands([remove(join(root, "link", "kept"))], root), /asks the user in every run/);
  assert.throws(() => offeredCommands([`${remove(join(root, "build"))}; npm test`], root), /asks the user in every run/);
  // In a workspace that is not there nothing counts as inside, as in a run.
  assert.throws(() => offeredCommands([remove(join(root, "gone", "build"))], join(root, "gone")), /asks the user in every run/);
});

test("a deletion by full path is read only in a command that starts in the workspace, and only in a workspace that is there", async t => {
  const { root, context } = setup();
  if (!plain(root)) return t.skip(`the test workspace's path is not plain: ${root}`);
  mkdirSync(join(root, "build"));
  // A check of verify_task may run in its package's folder, which the approval is not told: its commands are judged as they are written.
  for (const [index, check] of [{ target: "npm run clean", script: remove(join(root, "build")) }, { target: remove(join(root, "build")) }].entries()) {
    const card = await asked("verify_task", { checks: [check] }, index ? runIn(root) : context, root);
    assert.equal(card?.risk.kind, "deletion-outside-workspace", JSON.stringify(check));
  }
  // A workspace that is not there is not made for the question, and nothing counts as inside it.
  const missing = join(root, "gone");
  assert.equal((await asked("run_command", { command: remove(join(missing, "build")) }, runIn(root), missing))?.risk.kind, "deletion-outside-workspace");
  assert.equal(existsSync(missing), false, "the question made no folder");
  // The review reads a command as sh or as PowerShell by the shape of the workspace's path. One written otherwise than
  // this platform's shell takes it gets no look at the disk, so nothing in it counts as inside.
  if (process.platform === "win32") {
    const rooted = root.slice(2).replaceAll("\\", "/"), command = `rm -r "${rooted}/build"`;
    assert.equal(existsSync(`${rooted}/build`), true, "the premise: the same folder by a path without its drive");
    assert.equal((await asked("run_command", { command }, runIn(root), rooted))?.risk.kind, "deletion-outside-workspace", command);
  }
  assert.equal(existsSync(join(root, "build")), true);
});

test("the observed host-task command waits for individual approval before any command executes", async () => {
  const { root, entry, conv, context } = setup();
  // The leading throw also prevents host mutations if this regression ever loses its approval check.
  const command = "throw 'Regression guard: never execute host task'; Register-ScheduledTask -TaskName 'stavspis-dev-server' -Action $action -Force; Start-ScheduledTask -TaskName 'stavspis-dev-server'";
  const action = executeTool("run_command", { command }, context);
  const rejection = assert.rejects(action, /Stopped|rejected/), approval = await pending(conv.id);
  assert.equal(approval.args.command, command);
  assert.equal(approval.risk.kind, "host-persistence");
  assert.match(approval.risk.reason, /background:true/);
  assert.equal(canStopAskingForApproval(approval), false);
  assert.throws(() => decideApproval(approval.id, entry.run.id, true, { stopAsking: true }), /individual approval/);
  assert.equal(pendingApprovals(conv.id).length, 1);
  assert.equal(existsSync(join(root, "host-task-created")), false);
  decideApproval(approval.id, entry.run.id, false); await rejection;
});

test("Ask mode cannot turn host-task or stdio-service approval into a blanket Auto grant", async () => {
  const { root, entry, conv, context } = setup();
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  // Exercise approval only, not an actual OS command or MCP installation.
  for (const [tool, args] of [["run_command", { command: "schtasks /Run /TN demo" }],
    ["install_mcp_server", { command: "schtasks", args: ["/Run", "/TN", "demo"] }]]) {
    const action = approveCodingAction(tool, args, context, root), approval = await pending(conv.id);
    assert.equal(approval.risk.kind, "host-persistence");
    assert.equal(canStopAskingForApproval(approval), false);
    assert.throws(() => decideApproval(approval.id, entry.run.id, true, { stopAsking: true }), /individual approval/);
    decideApproval(approval.id, entry.run.id, true); await action;
    assert.equal(harnessSettings().approvalMode, "ask");
  }
});

test("script writes and fragmented edits inspect the actual post-image before writing it", async () => {
  const { root, entry, conv, context } = setup();
  const content = "Register-ScheduledTask -TaskName demo -Action $action\r\n";
  const action = executeTool("write_file", { path: "setup.ps1", content }, context), approval = await pending(conv.id);
  assert.equal(approval.risk.kind, "host-persistence"); assert.equal(existsSync(join(root, "setup.ps1")), false);
  decideApproval(approval.id, entry.run.id, true); await action; // Writing a script never executes it.
  await executeTool("edit_file", { path: "setup.ps1", old_text: "Register", new_text: "Get" }, context);
  assert.equal(pendingApprovals(conv.id).length, 0, "removing registration is safe");
  const safe = readWorkspaceFile("setup.ps1", root);
  const edit = executeTool("edit_file", { path: "setup.ps1", old_text: "Get", new_text: "Register" }, context), editApproval = await pending(conv.id);
  assert.equal(editApproval.risk.kind, "host-persistence"); assert.equal(editApproval.args.expected_hash, safe.sha256);
  assert.equal(readFileSync(join(root, "setup.ps1"), "utf8"), safe.content);
  decideApproval(editApproval.id, entry.run.id, true); await edit;
  assert.equal(readFileSync(join(root, "setup.ps1"), "utf8"), content);
  await executeTool("write_file", { path: "report.md", content }, context);
  await executeTool("write_file", { path: "test.mjs", content: "server.close(); child.kill();" }, context);
  assert.equal(pendingApprovals(conv.id).length, 0, "reports and owned process cleanup are not host registration");
});

test("line edits and existing extensionless hooks receive the same host-persistence review", async () => {
  const { root, entry, conv, context } = setup();
  writeFileSync(join(root, "hook"), "#!/bin/sh\ncrontab -l\n");
  const hash = readWorkspaceFile("hook", root).sha256;
  const action = executeTool("edit_file", { path: "hook", start_line: 2, end_line: 2, new_text: "crontab jobs.txt", expected_hash: hash }, context);
  const rejection = assert.rejects(action, /expired|changed|Stopped/), approval = await pending(conv.id);
  assert.equal(approval.risk.kind, "host-persistence");
  writeFileSync(join(root, "hook"), "#!/bin/sh\necho changed\n");
  assert.throws(() => decideApproval(approval.id, entry.run.id, true), /changed/);
  await rejection;
  assert.equal(readFileSync(join(root, "hook"), "utf8"), "#!/bin/sh\necho changed\n");
});

test("Auto script inspection pins the inspected version even when no approval is needed", async () => {
  const { root, context } = setup();
  writeFileSync(join(root, "safe.ps1"), "Write-Output 'safe'\n");
  const args = { path: "safe.ps1", old_text: "safe", new_text: "fine" };
  await approveCodingAction("edit_file", args, context, root);
  assert.equal(args.expected_hash, readWorkspaceFile("safe.ps1", root).sha256);
  writeFileSync(join(root, "safe.ps1"), "Register-ScheduledTask -TaskName safe\n");
  assert.throws(() => editWorkspaceFile(args.path, args.old_text, args.new_text, root, args.expected_hash), /changed/);
  assert.match(readFileSync(join(root, "safe.ps1"), "utf8"), /TaskName safe/);
});
