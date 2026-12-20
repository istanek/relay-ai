import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { rewriteChains } from "../lib/security/powershellChains.ts";
import { runWorkspaceCommand } from "../lib/tools/workspace.ts";
import { tempWorkspace } from "./helpers.mjs";

/*
 * Models write bash-style `cd app && npm install`; Windows PowerShell 5.1 rejects it and every attempt cost a
 * failed round. The rewrite gives chains PowerShell 7's meaning and leaves everything it is unsure about alone.
 */

test("scripts without a top-level chain are returned unchanged, including operators inside strings, comments and blocks", () => {
  for (const script of [
    "npm run build",
    "Write-Output \"a && b\"; Write-Output 'x || y'",
    "Get-ChildItem | Where-Object Name -like '*.ts'",
    "cmd /c \"echo a && echo b\"",
    "Write-Output ok # later: npm test && npm run lint",
    "<# a && b #> Write-Output ok",
    "if ($true) { Write-Output a && Write-Output b }",
    "Write-Output \"$(Get-Date) && more\" && Write-Output b",
    "@'\na && b\n'@ | Out-Host",
    "Write-Output 'unterminated && x",
    "Write-Output ok &&\nWrite-Output next",
    "Get-Process 2>&1 | Out-Null",
  ]) assert.equal(rewriteChains(script), script, script);
});

test("a top-level chain becomes 5.1 statements that run left to right on success or failure", () => {
  const rewritten = rewriteChains("cd app && npm install || Write-Output failed");
  assert.doesNotMatch(rewritten, /&&|\|\|/);
  assert.match(rewritten, /^cd app\n\$__sparkChainOk = \$\?\nif \(\$__sparkChainOk\) \{\nnpm install\n/);
  assert.match(rewritten, /if \(-not \$__sparkChainOk\) \{\nWrite-Output failed\n/);
  assert.match(rewritten, /if \(-not \$__sparkChainOk\) \{ exit 1 \}$/, "a failing chain at the end still fails the command");
  const middle = rewriteChains("a && b; Write-Output done");
  assert.match(middle, /; Write-Output done$/);
  assert.doesNotMatch(middle, /exit 1/, "only the script's last statement decides the exit code");
  assert.equal(rewriteChains("Write-Output one && Write-Output two # comment").split("\n").some(line => line === "Write-Output two # comment"), true, "a trailing comment stays on its own line");
  assert.equal(rewriteChains("a && && b"), "a && && b", "an empty segment is left for PowerShell to report");
});

// Found by an independent reading on 2026-12-20. A script that ended with a quote was returned unchanged, chain and
// all, and PowerShell 5.1 refused it ("The token '&&' is not a valid statement separator"). The scanner asked whether
// the character after a closing quote was another quote; at the script's end there is none, which it read as an empty
// text, and every text includes the empty one. So the last quote was taken for a doubled one and the string for open.
test("a chain whose script ends with a quote is rewritten like any other", () => {
  for (const script of ["npm run build && echo \"done\"", "cd sub && Remove-Item -Recurse 'out dir'", "a || Write-Output \u201cdone\u201d",
    "cd \"C:\\Users\\me\\Spark Workspace\\web\" && Remove-Item -Recurse -Force \"C:\\Users\\me\\Spark Workspace\\web\\dist\""]) {
    const rewritten = rewriteChains(script);
    assert.doesNotMatch(rewritten, /&&|\|\|/, script);
    // The same statements as when a space follows the last quote, which was always rewritten.
    assert.equal(rewritten.replace(/\s+/g, " ").trim(), rewriteChains(`${script} `).replace(/\s+/g, " ").trim(), script);
  }
  // A doubled quote is one quote of the string's text, at the script's end too; a string left open is left alone.
  assert.doesNotMatch(rewriteChains("Write-Output 'it''s' && Write-Output 'x'''"), /&&/);
  assert.doesNotMatch(rewriteChains("Write-Output \"a\"\"b\" && Write-Output \"x\"\"\""), /&&/);
  for (const script of ["a && Write-Output 'open", "a && Write-Output \"open", "a && Write-Output 'x''"]) assert.equal(rewriteChains(script), script, script);
});

test("in Windows PowerShell 5.1 the rewritten chains behave like PowerShell 7's && and ||", { skip: process.platform !== "win32" }, async () => {
  const temp = tempWorkspace();
  try {
    mkdirSync(join(temp.path, "sub"));
    const run = command => runWorkspaceCommand(command, 60000, temp.path);
    const into = await run("cd sub && (Get-Location).Path");
    assert.equal(into.exitCode, 0, into.stderr); assert.match(into.stdout, /sub\s*$/);
    assert.equal(into.command, "cd sub && (Get-Location).Path", "the result reports the command as written");
    const stopped = await run("cmd /c exit 3 && Write-Output reached");
    assert.doesNotMatch(stopped.stdout, /reached/); assert.equal(stopped.exitCode, 1);
    const rescued = await run("cmd /c exit 3 || Write-Output rescued");
    assert.match(rescued.stdout, /rescued/); assert.equal(rescued.exitCode, 0);
    const mixed = await run("cmd /c exit 0 && cmd /c exit 4 || Write-Output second-failed && Write-Output continued");
    assert.match(mixed.stdout, /second-failed[\s\S]*continued/); assert.equal(mixed.exitCode, 0);
    // A chain that ends the script with a quote: left unchanged until 2026-12-20, and PowerShell 5.1 refused it.
    const quoted = await run("cd sub && Write-Output \"in sub\"");
    assert.equal(quoted.exitCode, 0, quoted.stderr); assert.match(quoted.stdout, /in sub/);
    const literal = await run("Write-Output \"a && b\"");
    assert.match(literal.stdout, /a && b/); assert.equal(literal.exitCode, 0);
    const commented = await run("Write-Output one && Write-Output two # trailing note");
    assert.match(commented.stdout, /one[\s\S]*two/); assert.equal(commented.exitCode, 0);
  } finally { temp.cleanup(); }
});
