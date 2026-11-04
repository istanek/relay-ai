import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acceptanceCommandSyntax, assertAcceptanceCommandSyntax } from "../lib/acceptanceCommandSyntax.ts";
import { executeTool } from "../lib/tools.ts";
import { closeDb, createConversation, getAgentState, getRun, finishRun, saveContract, setSetting } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { taskContext, markTaskAction } from "../lib/taskCoordinator.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { verifyTask } from "../lib/verification.ts";
import { runWorkspaceCommand } from "../lib/workspace.ts";

const windowsOnly = { skip: process.platform !== "win32" }, cleanups = [], launchEnvironment = globalThis.__sparkChatLaunchEnvironment;
afterEach(async () => { globalThis.__sparkChatLaunchEnvironment = launchEnvironment; for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); closeDb(); });
const check = command => ({ kind: "command", target: command, description: "Original acceptance condition" });
const malformed = String.raw`powershell -Command "(Select-String -Path vydaje.html -Pattern '(script[^>]+src=|link[^>]+href=)\"?https?://' -AllMatches).Matches.Count"`;
const nestedShoppingCheck = String.raw`powershell -Command "if (Select-String -Path nakupy-test.html -Pattern 'src=\"http|href=\"http' -Quiet) { exit 1 } else { exit 0 }"`;
const nullablePipeline = "Get-Content index.html -Raw | Select-String -Pattern '00FF9D|FF2E88' -Quiet";

test("real PowerShell piped Select-String no-match is empty while an explicit Boolean preserves absence semantics", windowsOnly, async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  writeFileSync(join(temp.path, "index.html"), '<!doctype html><html><body>Quiet cream design</body></html>');
  // Native Windows ARM CI can spend 23–27s importing PowerShell cmdlets.
  // This verifies output semantics, not a ten-second startup deadline.
  const run = command => runWorkspaceCommand(command, 60000, temp.path);
  const original = await run(nullablePipeline);
  assert.equal(original.exitCode, 0); assert.equal(original.stdout.trim(), "");
  assert.equal((await run(`[bool](${nullablePipeline})`)).stdout.trim(), "False");
  assert.equal((await run(`Write-Output ([bool](${nullablePipeline}))`)).stdout.trim(), "False");
  const absenceExit = `if (${nullablePipeline}) { exit 1 } else { exit 0 }`;
  assert.equal((await run(absenceExit)).exitCode, 0);
  writeFileSync(join(temp.path, "index.html"), '<!doctype html><html><body>00FF9D</body></html>');
  assert.equal((await run(`[bool](${nullablePipeline})`)).stdout.trim(), "True");
  assert.equal((await run(absenceExit)).exitCode, 1, "The corrected criterion must reject the unwanted old palette.");
});

test("nullable Boolean guard only rejects the proven literal pipeline, preserving casts, wrappers and other output", windowsOnly, async () => {
  const expected = target => ({ ...check(target), expected: "False" });
  const invalid = [nullablePipeline, nullablePipeline.replace('-Quiet', '-Quiet:$true'),
    nullablePipeline.replace('Get-Content', 'Microsoft.PowerShell.Management\\Get-Content').replace('Select-String', 'Microsoft.PowerShell.Utility\\Select-String')].map(expected);
  const issues = await acceptanceCommandSyntax(invalid);
  assert.equal(issues.length, invalid.length);
  assert.ok(issues.every(issue => issue.code === "NullableSelectStringBoolean"));
  const valid = [
    `[bool](${nullablePipeline})`, `Write-Output ([bool](${nullablePipeline}))`,
    `if (${nullablePipeline}) { exit 1 } else { exit 0 }`,
    nullablePipeline.replace('-Quiet', '-Quiet:$false'),
    "Select-String -Path index.html -Pattern 'old' -Quiet",
    nullablePipeline + " -InputObject 'different input'", nullablePipeline + " -InputO 'different input'",
    nullablePipeline + "; Write-Output False", `begin { Write-Output False } end { ${nullablePipeline} }`,
    "Get-Content $(Write-Host False; 'index.html') -Raw | Select-String -Pattern 'old' -Quiet",
    nullablePipeline + ' 2>&1', nullablePipeline + ' -Verbose',
  ].map(expected);
  assert.deepEqual(await acceptanceCommandSyntax([...valid, check(nullablePipeline), { ...check(nullablePipeline), expected: "True" }]), []);
  await assert.rejects(assertAcceptanceCommandSyntax(invalid), error => {
    assert.match(error.message, /NullableSelectStringBoolean/); assert.match(error.message, /Merely removing expected would weaken/);
    assert.doesNotMatch(error.message, /Check quoting|backslash to escape/); return true;
  });
});

test("impossible Boolean contract is refused before freezing, while corrected and legacy criteria stay exact", windowsOnly, async () => {
  useProvider("http://127.0.0.1:1/v1");
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  writeFileSync(join(temp.path, "index.html"), '<!doctype html><html><body>Quiet cream design</body></html>');
  const conversation = createConversation("Nullable acceptance fixture"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "failed"); entry.dispose(); });
  const context = { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path };
  const contract = { objective: "Remove old neon colors", scope: ["index.html"], acceptance: ["Old palette absent"], constraints: [], decisions: [], risks: [],
    checks: [{ ...check(nullablePipeline), expected: "False" }], coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: "artifact", checkIndexes: [0] }] };
  await assert.rejects(executeTool("set_task_contract", contract, context), /NullableSelectStringBoolean.*not saved/);
  assert.equal(getAgentState(conversation.id).contract, null); assert.equal(taskContext(entry.run.id).actionsStarted, false);
  assert.equal(taskContext(entry.run.id).contractVersion, 0);
  const corrected = { ...contract, checks: [{ ...contract.checks[0], target: `[bool](${nullablePipeline})` }] };
  await executeTool("set_task_contract", corrected, context);
  assert.equal((await verifyTask(conversation.id, temp.path, undefined, undefined, entry.run.id)).passed, true);
  markTaskAction(entry.run.id);
  await assert.rejects(executeTool("set_task_contract", contract, context), /frozen/);
  assert.equal(getAgentState(conversation.id).contract.checks[0].target, corrected.checks[0].target);
  const { coverageVersion: _version, coverage: _coverage, ...legacyContract } = contract;
  const legacy = createConversation("Legacy nullable check"); saveContract(legacy.id, { ...legacyContract, runId: "old-run", proposedBy: "agent" });
  const saved = structuredClone(getAgentState(legacy.id).contract), verification = await verifyTask(legacy.id, temp.path);
  assert.equal(verification.passed, false); assert.equal(verification.results[0].evidence.invalidAcceptanceCommand.code, "NullableSelectStringBoolean");
  assert.deepEqual(getAgentState(legacy.id).contract, saved, "Never rewrite the original frozen criterion or pretend it passed.");
});

test("parser repair guidance preserves bracket expressions and distinguishes nested shell errors", windowsOnly, async () => {
  const broken = check("Write-Output ([)");
  const issues = await acceptanceCommandSyntax([broken]);
  assert.ok(issues.some(issue => issue.code === "MissingTypename"));
  await assert.rejects(assertAcceptanceCommandSyntax([broken]), error => {
    assert.match(error.message, /PowerShell does not use backslash to escape quotes/);
    assert.match(error.message, /Brackets are valid inside a correctly quoted string/);
    assert.match(error.message, /Preserve the original acceptance condition/);
    assert.doesNotMatch(error.message, /instead of nesting powershell/);
    return true;
  });
  assert.deepEqual(await acceptanceCommandSyntax([check("Write-Output '[abc]'"), check("'https://example.test' -match '^https?://[^/]+$'")]), []);
  await assert.rejects(assertAcceptanceCommandSyntax([check('powershell -Command "exit 0"')]), /instead of nesting powershell -Command/);
});

test("PowerShell preflight catches the reported nested-quote command before any check executes", windowsOnly, async () => {
  const issues = await acceptanceCommandSyntax([{ kind: "file_exists", target: "vydaje.html", description: "Future output" }, check(malformed)]);
  assert.ok(issues.some(issue => issue.checkIndex === 1 && issue.code === "TerminatorExpectedAtEndOfString"));
  assert.ok(issues.every(issue => issue.line >= 1 && issue.column >= 1));
});

test("preflight rejects the reported shopping-app check whose corrupted nested quotes still form a valid outer AST", windowsOnly, async () => {
  const checks = [
    nestedShoppingCheck,
    'powershell -NoProfile -c "exit 0"',
    "powershell.exe -enc VwByAGkAdABlAC0ATwB1AHQAcAB1AHQAIAAnAG8AawAnAA==",
    "pwsh -CommandWithArgs 'exit 0'",
    "powershell 'Write-Output ready'",
    "& 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' -co 'exit 0'",
  ].map(check);
  const issues = await acceptanceCommandSyntax(checks);
  for (let i = 0; i < checks.length; i++) assert.ok(issues.some(issue => issue.checkIndex === i && issue.code === "NestedPowerShellCommand"), checks[i].target);
  assert.match(issues[0].message, /Omit expected.*exit code 0/);
  assert.deepEqual(await acceptanceCommandSyntax([
    check("if (Select-String -Path nakupy-test.html -Pattern 'src=\"http|href=\"http' -Quiet) { exit 1 } else { exit 0 }"),
    check("powershell -NoProfile -File .\\future-test.ps1"),
    check("powershell '-File' .\\future-test.ps1 -Command 'argument for the script'"),
  ]), []);
});

test("verification rejects legacy nested checks before execution and preserves the exact frozen target and expected text", windowsOnly, async () => {
  useProvider("http://127.0.0.1:1/v1");
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const conversation = createConversation("Legacy nested checker fixture");
  const sentinel = join(temp.path, "must-not-exist.txt").replaceAll("'", "''");
  const contract = { objective: "Check a page", scope: [], acceptance: [], constraints: [], decisions: [], risks: [], proposedBy: "agent", runId: "old-run",
    checks: [{ ...check(nestedShoppingCheck), expected: "exit 0" }, check(`powershell -Command "Set-Content -LiteralPath '${sentinel}' -Value unexpected"`)] };
  saveContract(conversation.id, contract);
  const verification = await verifyTask(conversation.id, temp.path);
  assert.equal(verification.passed, false);
  assert.ok(verification.results.every(result => !result.passed && result.evidence.invalidAcceptanceCommand?.code === "NestedPowerShellCommand"));
  assert.equal(existsSync(sentinel), false);
  assert.deepEqual(getAgentState(conversation.id).contract, contract, "Never reinterpret or silently fix a saved check.");
});

test("an empty command expected value means exit-code-only; nonempty stdout requirements remain assertions", windowsOnly, async () => {
  useProvider("http://127.0.0.1:1/v1");
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const conversation = createConversation("Optional stdout fixture");
  const context = { conversationId: conversation.id, workspace: temp.path };
  const contract = { objective: "Check exit status", scope: [], acceptance: ["The command exits successfully"], constraints: [], decisions: [], risks: [], checks: [{ ...check("exit 0"), expected: "" }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: "behavior", checkIndexes: [0] }] };
  await executeTool("set_task_contract", contract, context);
  assert.equal(Object.hasOwn(getAgentState(conversation.id).contract.checks[0], "expected"), false);
  assert.equal((await verifyTask(conversation.id, temp.path)).passed, true);
  await executeTool("set_task_contract", { ...contract, checks: [{ ...check("exit 0"), expected: "exit 0" }] }, context);
  assert.equal((await verifyTask(conversation.id, temp.path)).passed, false, "Exit zero does not satisfy an explicit stdout substring.");
  assert.equal(getAgentState(conversation.id).contract.checks[0].expected, "exit 0");
  await assert.rejects(executeTool("set_task_contract", { ...contract, checks: [{ kind: "file_contains", target: "page.html", description: "Content", expected: "" }] }, context), /file_contains requires expected/);
});

test("syntax preflight never runs substitutions, candidate writes, scripts or missing-file checks", windowsOnly, async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const sentinel = join(temp.path, "must-not-exist.txt"), literal = sentinel.replaceAll("'", "''");
  const candidates = [
    `Set-Content -LiteralPath '${literal}' -Value 'not executed'`,
    `Write-Output "$(Set-Content -LiteralPath '${literal}' -Value 'not expanded')"`,
    `(Select-String -LiteralPath 'not-created-yet.html' -Pattern 'localStorage').Matches.Count`,
    "node not-created-yet.cjs",
    "node check.cjs && node second-check.cjs",
  ];
  assert.deepEqual(await acceptanceCommandSyntax(candidates.map(check)), []);
  assert.equal(existsSync(sentinel), false, "ParseInput must not evaluate the supplied commands or string substitutions.");
});

test("invalid contract command is rejected before persistence, and corrected syntax remains editable only before first action", windowsOnly, async () => {
  useProvider("http://127.0.0.1:1/v1");
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const conversation = createConversation("Invalid command fixture");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "failed"); entry.dispose(); });
  const context = { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path };
  const contract = { objective: "Create an offline page", scope: ["vydaje.html"], constraints: [], acceptance: ["No external scripts"], decisions: [], risks: [],
    checks: [{ kind: "file_exists", target: "vydaje.html", description: "The future page exists" }, { ...check(malformed), expected: "0" }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: "artifact", checkIndexes: [1] }] };
  await assert.rejects(executeTool("set_task_contract", contract, context), /Invalid acceptance command.*check 2.*not saved/);
  assert.equal(getAgentState(conversation.id).contract, null);
  assert.equal(taskContext(entry.run.id).contractVersion, 0);
  assert.equal(taskContext(entry.run.id).actionsStarted, false);
  const corrected = { ...contract, checks: [contract.checks[0], { ...check("(Select-String -Path vydaje.html -Pattern '(script[^>]+src=|link[^>]+href=)\"?https?://' -AllMatches).Matches.Count"), expected: "0" }] };
  await executeTool("set_task_contract", corrected, context);
  assert.equal(getAgentState(conversation.id).contract.checks[1].target, corrected.checks[1].target);
  assert.equal(existsSync(join(temp.path, "vydaje.html")), false, "The preflight needs no output files and creates none.");
  markTaskAction(entry.run.id);
  await assert.rejects(executeTool("set_task_contract", { ...corrected, checks: [] }, context), /frozen/);
  assert.equal(getAgentState(conversation.id).contract.checks.length, 2);
  assert.equal(taskContext(entry.run.id).contractVersion, 1);
});

test("preflight rejects unknown bare commands, including prose, before freezing a contract", windowsOnly, async () => {
  useProvider("http://127.0.0.1:1/v1");
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  // The user's PATH can contain wrappers bearing the same name as the reported placeholder.
  // Resolve only this test's fake native runtime (metadata only), never the personal PATH.
  writeFileSync(join(temp.path, "node.exe"), "fixture: never execute");
  globalThis.__sparkChatLaunchEnvironment = Object.freeze({ ...Object.fromEntries(Object.entries(launchEnvironment).filter(([name]) => name.toUpperCase() !== "PATH")), PATH: temp.path });
  const conversation = createConversation("Executable acceptance fixture");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "failed"); entry.dispose(); });
  const contract = { objective: "Create an offline page", scope: ["ukoly.html"], constraints: [], acceptance: ["Browser interactions work"], decisions: [], risks: [],
    checks: [{ kind: "file_exists", target: "ukoly.html", description: "Future output" }, check("browser-based manual verification steps")],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: "behavior", checkIndexes: [1] }] };
  const context = { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path };
  await assert.rejects(executeTool("set_task_contract", contract, context), /check 2.*CommandNotFound.*not saved/);
  assert.equal(getAgentState(conversation.id).contract, null);
  assert.equal(taskContext(entry.run.id).actionsStarted, false);
  const issues = await acceptanceCommandSyntax([check("harness-unknown-check-92857 xyz")]);
  assert.equal(issues[0].code, "CommandNotFound", "This must cover unavailable commands, not only an English placeholder phrase.");
  await executeTool("set_task_contract", { ...contract, checks: [contract.checks[0], check("node scripts/future-browser-test.cjs")] }, context);
  assert.equal(taskContext(entry.run.id).contractVersion, 1);
});

test("preflight allows future explicit paths, declared functions and aliases, and unresolved dynamic invocations without executing them", windowsOnly, async () => {
  const commands = [
    ".\\scripts\\future-test.ps1", "& './future-check.ps1'", "node scripts/future-test.cjs", "npm.cmd test",
    "function Test-FutureApp { return $true }; Test-FutureApp",
    "Set-Alias -Name futurecheck -Value Write-Output; futurecheck ready",
    "$checkCommand = 'harness-never-invoke-92857'; & $checkCommand",
  ];
  assert.deepEqual(await acceptanceCommandSyntax(commands.map(check)), []);
});

test("preflight sees managed runtime PATH entries but neither executes scripts nor autoloads a candidate module", windowsOnly, async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const sentinel = join(temp.path, "must-not-exist.txt"), native = join(temp.path, "node.exe");
  writeFileSync(native, "fixture: metadata only, never execute");
  writeFileSync(join(temp.path, "spark-test-native-92857.cmd"), `@echo unexpected>${sentinel}`);
  setSetting("development.node", native);
  const modulePath = join(temp.path, "modules"), module = join(modulePath, "SparkCandidateModule");
  mkdirSync(module, { recursive: true });
  writeFileSync(join(module, "SparkCandidateModule.psm1"), `Set-Content -LiteralPath '${sentinel.replaceAll("'", "''")}' -Value unexpected\nfunction Test-SparkCandidateModule92857 {}`);
  const old = process.env.PSModulePath;
  process.env.PSModulePath = modulePath;
  try {
    assert.deepEqual(await acceptanceCommandSyntax([check("spark-test-native-92857.cmd")], undefined, temp.path), []);
    const issues = await acceptanceCommandSyntax([check("Test-SparkCandidateModule92857")], undefined, temp.path);
    assert.equal(issues[0].code, "CommandNotFound");
    assert.equal(existsSync(sentinel), false);
  } finally { if (old === undefined) delete process.env.PSModulePath; else process.env.PSModulePath = old; }
});
