import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { auditRelease, privateReleasePath, secretNeedles } from "../scripts/release-audit.mjs";
import { tempWorkspace } from "./helpers.mjs";

test("release audit rejects traced private data, nested credentials and secret values", () => {
  for (const path of [".env.local", ".next/standalone/.env.local", "data/spark-chat.db", "x/config.env", "user.sqlite-wal", "private.pfx", "SOUL.md", "HANDOFF.md"]) assert.equal(privateReleasePath(path), true, path);
  assert.equal(privateReleasePath(".next/standalone/.next-release/server/app/page.js"), false);
  const temp = tempWorkspace();
  try {
    const app = join(temp.path, "package"); mkdirSync(app);
    writeFileSync(join(temp.path, ".env.local"), "LLM_API_KEY=release-fixture-secret-0123456789\n");
    writeFileSync(join(app, "server.js"), "const accidentallyEmbedded = 'release-fixture-secret-0123456789';");
    assert.throws(() => auditRelease(app, secretNeedles(temp.path)), /Credential found/);
    writeFileSync(join(app, "server.js"), "console.log('clean fixture');");
    const files = auditRelease(app); assert.equal(files.length, 1); assert.match(files[0].sha256, /^[a-f0-9]{64}$/);
    writeFileSync(join(app, "server.js"), "-----BEGIN PRIVATE KEY-----\n" + "A".repeat(96) + "\n-----END PRIVATE KEY-----");
    assert.throws(() => auditRelease(app), /Private key/);
    writeFileSync(join(app, "server.js"), "console.log('clean fixture');");
    mkdirSync(join(app, "nested")); writeFileSync(join(app, "nested", "config.env"), "fixture");
    assert.throws(() => auditRelease(app), /Private\/development/);
  } finally { temp.cleanup(); }
});

test("fresh installations use a user-owned workspace and preserve explicit choices", async () => {
  process.env.SPARK_CHAT_DB = ":memory:";
  const previous = process.env.AGENT_WORKSPACE;
  const { workspaceRoot, WORKSPACE_SETTING } = await import("../lib/tools/workspace.ts");
  const { setSetting } = await import("../lib/storage/db.ts");
  try {
    delete process.env.AGENT_WORKSPACE;
    assert.equal(workspaceRoot(), join(homedir(), "Spark Workspace"));
    const existing = join(homedir(), "Existing Project"); process.env.AGENT_WORKSPACE = existing;
    assert.equal(workspaceRoot(), existing);
    const saved = join(homedir(), "Selected Project"); setSetting(WORKSPACE_SETTING, saved);
    assert.equal(workspaceRoot(), saved);
  } finally { setSetting(WORKSPACE_SETTING, ""); if (previous === undefined) delete process.env.AGENT_WORKSPACE; else process.env.AGENT_WORKSPACE = previous; }
});
