// Opt-in integration check: official downloads + native executables, isolated from the app.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace } from "../tests/helpers.mjs";
import { ensureDevelopmentRuntime } from "../lib/tools/developmentRuntime.ts";
import { runWorkspaceCommand } from "../lib/tools/workspace.ts";
import { closeDb } from "../lib/storage/db.ts";
import { installSkill } from "../lib/tools/skillInstall.ts";
const temp = tempWorkspace(), root = join(temp.path, "project"); mkdirSync(root);
Object.assign(process.env, { SPARK_CHAT_DB: ":memory:", SPARK_AGENT_HOME: join(temp.path, "agent"), PATH: [join(process.env.SystemRoot, "System32"), join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0")].join(";") });
try {
  for (const runtime of ["python", "node"]) {
    const result = await ensureDevelopmentRuntime(runtime, root); assert.equal(result.ready, true); console.log(`${runtime}: official native package installed and verified`);
    const check = await runWorkspaceCommand(runtime === "python" ? 'python -c "import sys; print(sys.prefix)"; python -m pip --version' : "node --version; npm.cmd --version", 120000, root);
    assert.equal(check.exitCode, 0, check.stderr); if (runtime === "python") assert.ok(check.stdout.includes(".venv")); console.log(check.stdout.trim());
    const reused = await ensureDevelopmentRuntime(runtime, root); assert.equal(reused.executable, result.executable);
  }
  writeFileSync(join(root, ".venv", "keep.txt"), "preserved"); await ensureDevelopmentRuntime("python", root); assert.equal(readFileSync(join(root, ".venv", "keep.txt"), "utf8"), "preserved");
  const broken = join(temp.path, "broken"); mkdirSync(join(broken, ".venv"), { recursive: true }); writeFileSync(join(broken, ".venv", "keep.txt"), "keep");
  await assert.rejects(ensureDevelopmentRuntime("python", broken), /incomplete/); assert.equal(readFileSync(join(broken, ".venv", "keep.txt"), "utf8"), "keep");
  console.log("PASS: native installation, pip/npm, workspace PATH, reuse and existing-environment preservation.");
  const imported = await installSkill("https://github.com/mattpocock/skills", "grill-me", root);
  assert.equal(imported.skill.name, "grill-me"); assert.ok(imported.skill.path.startsWith(join(temp.path, "agent", "skills"))); console.log(`PASS: npx skills import registered ${imported.skill.name}; enabled=${imported.skill.enabled}; compatibility=${imported.skill.compatibility.status}`);
} finally { await globalThis.__sparkChatStopDevelopment?.(); closeDb(); temp.cleanup(); }
