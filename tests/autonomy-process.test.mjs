import test from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { join } from "node:path";
import { once } from "node:events";
import { tempWorkspace, fakeProvider, reply, useProvider } from "./helpers.mjs";
import { closeDb } from "../lib/storage/db.ts";
import { createTask, scheduledTasks, taskHistory } from "../lib/team/scheduledTasks.ts";

function message(child, type) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`Owner fixture did not send ${type}.`)), 10000);
    const exit = code => finish(new Error(`Owner fixture exited early (${code}).`));
    const receive = data => { if (data.type === "failure") finish(new Error(data.message)); else if (data.type === type) finish(null, data); };
    const finish = (error, result) => {
      clearTimeout(timer); child.off("message", receive); child.off("exit", exit);
      if (error) reject(error); else resolve(result);
    };
    child.on("message", receive); child.once("exit", exit);
  });
}

test("two live schedulers never duplicate work and the survivor recovers a dead owner", async () => {
  const temp = tempWorkspace(), initial = { ...process.env }, children = [];
  let firstRequest;
  const received = new Promise(resolve => firstRequest = resolve);
  const provider = await fakeProvider((body, response) => {
    if (body.messages.some(item => item.role === "user" && item.content === "First occurrence")) {
      response.writeHead(200, { "content-type": "text/event-stream" }); response.write(": waiting for owner exit\n\n"); firstRequest();
    } else reply(response, { content: "Second occurrence complete." });
  });
  try {
    useProvider(provider.url, { SPARK_CHAT_DB: join(temp.path, "shared.db") });
    Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), AGENT_WORKSPACE: temp.path, SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
    const first = createTask({ name: "First", prompt: "First occurrence", endpoint: "test", model: "test-model", next_run: Date.now() - 5000, interval_minutes: 5 });
    const second = createTask({ name: "Second", prompt: "Second occurrence", endpoint: "test", model: "test-model", next_run: Date.now(), interval_minutes: 0 });
    for (let i = 0; i < 2; i++) {
      const child = fork(new URL("./fixtures/scheduler-owner.mjs", import.meta.url), [], {
        execArgv: ["--experimental-strip-types", "--import", "./tests/register.mjs"],
        stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
      });
      children.push(child); await message(child, "ready");
    }
    const started = message(children[0], "ticked"); children[0].send("tick"); await started; await Promise.race([received, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error("Owner did not reach the mock provider.")), 10000); timer.unref(); })]);
    const busy = message(children[1], "settled"); children[1].send("tick"); await busy;
    assert.equal(provider.requests.length, 1); assert.equal(taskHistory(first.id).length, 1); assert.equal(taskHistory(second.id).length, 0);
    const exited = once(children[0], "exit"); children[0].send("exit"); await exited;
    const recovered = message(children[1], "settled"); children[1].send("tick"); await recovered;
    const survivor = scheduledTasks().find(item => item.id === first.id);
    assert.equal(taskHistory(first.id)[0].status, "interrupted"); assert.equal(survivor.enabled, 1, "one dead occurrence does not pause a recurring schedule"); assert.equal(survivor.consecutive_failures, 1);
    assert.equal(taskHistory(second.id)[0].status, "completed"); assert.equal(provider.requests.length, 2);
    assert.equal(taskHistory(first.id).length, 1, "The possibly executed occurrence was not replayed");
  } finally {
    for (const child of children) if (child.exitCode === null) { const exited = once(child, "exit"); child.send("exit"); await exited; }
    await provider.close(); closeDb(); temp.cleanup();
    for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
  }
});
