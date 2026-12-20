// A restart the app makes itself begins with the environment the app was launched with, not with what this process
// wrote into its own since: config.env's values, the server's port, the profile's paths, the decrypted keys.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { restoreEnvironment, withEnvironment } from "../electron/launch-environment.js";

// What the user launched the app with, and what the process holds by the time a start has failed.
const launched = () => Object.freeze({ Path: "C:\\Windows", HOME: "C:\\Users\\tester", HTTPS_PROXY: "http://proxy.invalid:8080", FIXTURE_OWN_TOKEN: "user-token" });
const running = () => ({
  Path: "C:\\Windows;C:\\app\\bin", HOME: "C:\\Users\\tester", FIXTURE_OWN_TOKEN: "user-token",
  LLM_FIXTURE_KEY: "saved-encrypted:LLM_FIXTURE_KEY", TYPESAFE_API_KEY: "app-decrypted-key", PORT: "39123", HOSTNAME: "127.0.0.1",
  SPARK_CHAT_CONFIG_FILE: "C:\\profile\\config.env", SPARK_CHAT_DB: "C:\\profile\\spark-chat.db", NODE_ENV: "production",
});

test("the recorded environment is put back exactly: added names go, changed and removed ones return", () => {
  const env = running(), recorded = launched();
  restoreEnvironment(env, recorded);
  assert.deepEqual(env, { ...recorded });
  assert.deepEqual(Object.keys(env).sort(), Object.keys(recorded).sort(), "no marker, key, port or profile path is left for the next process");
  // A name recorded without a value was not set at the launch.
  const sparse = { KEPT: "changed", UNSET: "set since" };
  restoreEnvironment(sparse, { KEPT: "as launched", UNSET: undefined });
  assert.deepEqual(sparse, { KEPT: "as launched" });
});

test("what is started sees only the recorded environment, and the process gets its own back", () => {
  const env = running(), recorded = launched(), seen = [];
  assert.equal(withEnvironment(env, recorded, () => { seen.push({ ...env }); return "started"; }), "started");
  assert.deepEqual(seen, [{ ...recorded }], "the relauncher is started inside the call, so this is what the next process inherits");
  assert.deepEqual(env, running(), "the server still running here keeps its database, log and config paths until the process ends");
  // A start that throws still gives the environment back.
  assert.throws(() => withEnvironment(env, recorded, () => { throw new Error("no relauncher"); }), /no relauncher/);
  assert.deepEqual(env, running());
});

test("the process's real environment is put back too, where Windows reads Path and PATH as one name", () => {
  const before = { ...process.env }, marker = `launch-environment-${process.pid}`;
  try {
    process.env.Fixture_Launched_Name = "as launched";
    const recorded = Object.freeze({ ...process.env });
    process.env.FIXTURE_ADDED_SINCE = marker;
    process.env.PORT = "39123";
    // The same variable under another spelling on Windows, another variable elsewhere: the recorded spelling and value return.
    delete process.env.Fixture_Launched_Name;
    process.env.FIXTURE_LAUNCHED_NAME = "changed since";
    const inside = withEnvironment(process.env, recorded, () => ({ ...process.env }));
    assert.deepEqual(inside, { ...recorded });
    assert.ok(Object.hasOwn(inside, "Fixture_Launched_Name") && !Object.hasOwn(inside, "FIXTURE_LAUNCHED_NAME"));
    assert.equal(process.env.FIXTURE_ADDED_SINCE, marker);
    assert.equal(process.env.PORT, "39123");
    assert.equal(process.env.FIXTURE_LAUNCHED_NAME, "changed since");
    restoreEnvironment(process.env, recorded);
    assert.deepEqual({ ...process.env }, { ...recorded });
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
    Object.assign(process.env, before);
  }
});

test("Try again in the start-failure window is the app's only restart, and it starts from the launch environment", () => {
  // The window itself needs Electron, so this reads the source, as desktop-reopen.test.mjs does for the Dock.
  const main = readFileSync(new URL("../electron/main.js", import.meta.url), "utf8");
  assert.equal(main.match(/\.relaunch\(/g)?.length, 1, "one place restarts the app");
  assert.match(main, /withEnvironment\(process\.env, globalThis\.__sparkChatLaunchEnvironment, \(\) => app\.relaunch\(\)\);\s*app\.quit\(\);/);
  assert.match(main, /^globalThis\.__sparkChatLaunchEnvironment = Object\.freeze\(\{ \.\.\.process\.env \}\);$/m, "recorded before config.env is loaded");
});
