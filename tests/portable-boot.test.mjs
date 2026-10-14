import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lockPortableSession, preparePortableMode } from "../electron/portable-mode.js";
import { tempWorkspace } from "./helpers.mjs";

test("ordinary desktop launches retain their existing configuration", () => {
  const env = { SPARK_CHAT_PROFILE: "existing", LLM_API_KEY: "fixture", PATH: "existing-path" }, before = { ...env };
  assert.equal(preparePortableMode(env), null); assert.deepEqual(env, before);
});

test("portable close uses the backend lock without creating or persisting a profile", () => {
  const original = { key: "fixture-key", unlocked: true, vault: { encrypted: "fixture" },
    access: { commands: "ask", readFolders: ["fixture-folder"] } };
  const host = { __sparkPortableSession: original, __sparkPortableSecretValues: new Set(["fixture-key"]) };
  let calls = 0;
  host.__sparkLockPortableSession = () => {
    calls++;
    host.__sparkPortableSession = { ...original, key: "", unlocked: false,
      access: { commands: "disabled", readFolders: [] } };
  };
  lockPortableSession(host);
  assert.equal(calls, 1);
  assert.notEqual(host.__sparkPortableSession, original, "pending unlock references no longer match the replacement session");
  assert.equal(host.__sparkPortableSession.key, "");
  assert.equal(host.__sparkPortableSession.unlocked, false);
  assert.deepEqual(host.__sparkPortableSession.access, { commands: "disabled", readFolders: [] });
  assert.equal(host.__sparkPortableSession.vault, original.vault);
  assert.deepEqual([...host.__sparkPortableSecretValues], ["fixture-key"], "shutdown logs still redact known credentials");
});

test("early portable close revokes credentials and grants before the backend hook is installed", () => {
  const captured = { key: "fixture-key", unlocked: true, access: { commands: "ask", readFolders: ["fixture-folder"] } };
  const host = { __sparkPortableSession: captured };
  lockPortableSession(host);
  assert.equal(host.__sparkPortableSession, undefined);
  assert.equal(captured.key, "");
  assert.equal(captured.unlocked, false);
  assert.deepEqual(captured.access, { commands: "disabled", readFolders: [] });
  lockPortableSession(host);
  assert.deepEqual(host, {}, "closing without an initialized session has no side effects");
});

test("the packaged portable executable stays isolated when opened directly or with a stale launcher path", () => {
  const temp = tempWorkspace();
  try {
    const app = join(temp.path, "runtime", "resources", "app"); mkdirSync(app, { recursive: true });
    writeFileSync(join(app, "portable-mode.json"), JSON.stringify({ format: "spark-fixer-portable", version: 1 }));
    const env = { SPARK_CHAT_PROFILE: "normal-profile", LLM_API_KEY: "normal-key", SPARK_PORTABLE_ROOT: "missing-old-drive" };
    const mode = preparePortableMode(env, app);
    assert.equal(mode.root, realpathSync(temp.path));
    assert.equal(env.SPARK_CHAT_PROFILE, join(mode.root, "profile"));
    assert.equal(env.LLM_API_KEY, undefined); assert.equal(env.SPARK_PORTABLE_FIXER, "1");
  } finally { temp.cleanup(); }
});

test("portable boot isolates every app path before inheriting provider or tool credentials", () => {
  const temp = tempWorkspace();
  try {
    const root = realpathSync(temp.path);
    const env = { SPARK_PORTABLE_FIXER: "1", SPARK_PORTABLE_ROOT: root, SPARK_CHAT_PROFILE: "other-user-profile",
      SPARK_CHAT_DB: "private-history.db", SPARK_CHAT_CONFIG_FILE: "private-config.env", SPARK_BUILD_DIR: "outside-build",
      SPARK_CHAT_DEV_URL: "http://localhost:3000", SPARK_HTTP_TOKEN: "old-session", SPARK_MCP_SERVERS: "old-servers",
      LLM_API_KEY: "inherited-fixture", LLM_ENDPOINTS: "host-models", OPENAI_API_KEY: "inherited-fixture", Anthropic_Api_Key: "fixture",
      HF_TOKEN: "fixture", GOOGLE_ACCESS_TOKEN: "fixture", TYPESAFE_API_KEY: "fixture", NODE_OPTIONS: "--require host-code.js",
      PATH: "system-tools", SystemRoot: "C:\\Windows", JAVA_HOME: "host-jdk" };
    const result = preparePortableMode(env);
    assert.equal(result.profile, join(root, "profile")); assert.equal(result.workspace, join(root, "workspace"));
    assert.equal(env.SPARK_CHAT_DB, join(root, "profile", "spark-chat.db"));
    assert.equal(env.SPARK_CHAT_CONFIG_FILE, join(root, "profile", "config.env"));
    assert.equal(env.SPARK_AGENT_HOME, join(root, "profile", "agent"));
    assert.equal(env.SPARK_LOG_DIR, join(root, "profile", "logs"));
    assert.equal(env.AGENT_WORKSPACE, join(root, "workspace"));
    for (const key of ["SPARK_BUILD_DIR", "SPARK_CHAT_DEV_URL", "SPARK_HTTP_TOKEN", "LLM_ENDPOINTS", "LLM_API_KEY", "OPENAI_API_KEY", "Anthropic_Api_Key", "HF_TOKEN", "GOOGLE_ACCESS_TOKEN", "TYPESAFE_API_KEY", "NODE_OPTIONS"]) assert.equal(env[key], undefined, key);
    assert.equal(env.PATH, "system-tools"); assert.equal(env.SystemRoot, "C:\\Windows"); assert.equal(env.JAVA_HOME, "host-jdk");
    assert.equal(env.TYPESAFE_ENABLED, "false"); assert.equal(env.SPARK_MCP_HIDDEN, "*");
    assert.equal(env.SPARK_MCP_SERVERS, ""); assert.equal(env.AGENT_AUTO_LEARN, "false"); assert.equal(env.OLLAMA_LAN_DISCOVERY, "false");
    assert.ok(existsSync(result.profile)); assert.ok(existsSync(result.browser));
    assert.ok(!existsSync(env.SPARK_CHAT_CONFIG_FILE), "Boot never reads or creates a copied key store/configuration");
  } finally { temp.cleanup(); }
});

test("portable boot fails closed for missing roots and redirected profile folders", () => {
  for (const root of [undefined, "relative", "\\\\host\\share"]) assert.throws(() => preparePortableMode({ SPARK_PORTABLE_FIXER: "1", SPARK_PORTABLE_ROOT: root }), /absolute local folder/);
  const temp = tempWorkspace();
  try {
    const root = join(temp.path, "portable"), elsewhere = join(temp.path, "other-profile");
    mkdirSync(root); mkdirSync(elsewhere); writeFileSync(join(elsewhere, "keep.txt"), "unchanged");
    symlinkSync(elsewhere, join(root, "profile"), process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => preparePortableMode({ SPARK_PORTABLE_FIXER: "1", SPARK_PORTABLE_ROOT: root }), /cannot be redirected/);
    assert.ok(!existsSync(join(elsewhere, "browser")));
  } finally { temp.cleanup(); }
});
