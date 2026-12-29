import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { addMessage, closeDb, createConversation, db } from "../lib/storage/db.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { hybridConsultation, hybridSettings, hybridTarget } from "../lib/team/hybridAgents.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { POST } from "../app/api/agent-settings/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const hybrid = { enabled: true, endpoint: "guest", model: "reviewer", review: true };

function setup(local, remote) {
  const temp = tempWorkspace();
  cleanups.push(() => temp.cleanup());
  useProvider(local, { LLM_ENDPOINTS: "test,guest", LLM_GUEST_URL: remote, LLM_GUEST_TYPE: "openai", LLM_GUEST_LABEL: "Consultant",
    LLM_TEST_REASONING: "off", LLM_GUEST_REASONING: "high",
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"),
    AGENT_WORKSPACE: temp.path, LLM_MAX_ROUNDS: "14", SPARK_MCP_SERVERS: "" });
  return temp.path;
}

test("hybrid agents require explicit selection of a configured connection and can be turned off again", async () => {
  setup("http://127.0.0.1:1/v1", "http://127.0.0.1:2/v1");
  const save = async hybridAgents => POST(await withSettingsRevision(new Request("http://localhost/api/agent-settings", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...harnessSettings(), hybridAgents }),
  })));
  assert.equal(harnessSettings().hybridAgents.enabled, false);
  assert.equal(hybridSettings({ ...hybrid, enabled: "true" }).enabled, false);
  for (const invalid of [{ enabled: 1 }, { review: "no" }, { endpoint: "missing" }, { model: " " }]) {
    const response = await save({ ...hybrid, ...invalid });
    assert.equal(response.status, 400, await response.text());
    assert.equal(harnessSettings().hybridAgents.enabled, false);
  }
  const enabled = await save(hybrid);
  assert.equal(enabled.status, 200, await enabled.text());
  assert.deepEqual(harnessSettings().hybridAgents, hybrid);
  assert.equal((await save({ ...hybrid, enabled: false })).status, 200);
  assert.equal(harnessSettings().hybridAgents.enabled, false);
});

test("only deliberate read-only copies on an entirely local connection use the selected model", () => {
  const local = { id: "local", baseUrl: "http://127.0.0.1:3210/v1" }, guest = { id: "guest", baseUrl: "https://provider.test/v1" };
  assert.deepEqual(hybridTarget(hybrid, local, [guest]), { endpoint: guest, model: "reviewer" });
  assert.throws(() => hybridTarget(hybrid, local, []), /unavailable/);
  assert.equal(hybridTarget(hybrid, { ...local, extraUrls: [guest.baseUrl] }, [guest]), undefined);
  assert.equal(hybridTarget(hybrid, { ...guest, id: "remote" }, [guest]), undefined);
  assert.equal(hybridTarget({ ...hybrid, enabled: false }, local, [guest]), undefined);
  assert.equal(hybridConsultation({ bot_id: "owner" }, "owner"), true);
  for (const task of [{ bot_id: "other" }, { commands: true }, { outputs: ["file"] }, { delegate: true },
    { image_attachment_ids: ["a"] }, { image_paths: ["file.png"] }]) {
    assert.equal(hybridConsultation({ bot_id: "owner", ...task }, "owner"), false);
  }
});

for (const mode of ["off", "advice only", "both", "review unavailable", "disabled during work"]) {
  test("a local owner and a second provider handle consultation and independent review: " + mode, async () => {
    const advice = "Consult on the task without changing files.";
    const request = "Read color.txt. Create copy.txt containing that value. Compare the output with the source.";
    const comparison = { files: [{ path: "copy.txt", content: "Cyan" }] };
    const steps = [
      { name: "delegate_tasks", args: { tasks: [{ bot_id: "spark", title: "Advice", prompt: advice }] } },
      { name: "read_file", args: { path: "color.txt" } },
      { name: "set_task_contract", args: { objective: "Check the copy", requirements: [
        { kind: "source", requirement: "Inspect input", checks: [{ kind: "source_read", target: "color.txt", expected: "1" }] },
        { kind: "artifact", requirement: "Deliver copy.txt", checks: [{ kind: "file_contains", target: "copy.txt", expected: "Cyan" }] },
      ] } },
      { name: "write_file", args: { path: "copy.txt", content: "Cyan", expected_hash: "" } },
      { name: "verify_task", args: {} },
    ];
    const checks = [], consultations = [], owners = [];
    let index = 0;
    const provider = site => fakeProvider((body, response) => {
      if (!body.stream) {
        const check = body.messages[0]?.content.startsWith("Independently derive");
        if (check) checks.push({ site, body });
        const content = check && mode !== "review unavailable" ? JSON.stringify(comparison) : "Copy";
        return response.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 4, completion_tokens: 2 } }));
      }
      if (body.messages.some(m => m.role === "user" && m.content.includes(advice))) {
        consultations.push({ site, body });
        return reply(response, { content: "Private consultant reply." });
      }
      owners.push({ site, body });
      if (index === 4 && mode === "disabled during work") {
        saveHarnessSettings({ ...harnessSettings(), hybridAgents: { ...hybrid, enabled: false } });
      }
      return reply(response, index < steps.length ? { calls: [steps[index++]] } : { content: "Private owner answer." });
    });
    const local = await provider("local"), guest = await provider("guest");
    cleanups.push(() => local.close(), () => guest.close());
    const root = setup(local.url, guest.url);
    if (mode !== "off") saveHarnessSettings({ ...harnessSettings(), hybridAgents: { ...hybrid, review: mode !== "advice only" } });
    writeFileSync(join(root, "color.txt"), "Cyan");
    const chat = createConversation("Copy", "spark"), entry = beginRun(chat.id, root, "test", "test-model");
    addMessage(chat.id, "user", request, { runId: entry.run.id });
    const result = await executeRun(entry, () => {}, { maxRounds: 14 });
    assert.equal(result.run.status, mode === "review unavailable" ? "needs_review" : "completed", result.run.error);
    assert.ok(owners.every(item => item.site === "local"));
    assert.equal(JSON.stringify(owners[0].body.messages).includes("Hybrid agents enabled"), mode !== "off");
    assert.deepEqual(consultations.map(item => item.site), [mode === "off" ? "local" : "guest"]);
    assert.equal(consultations[0].body.tools.some(tool => tool.function.name === "write_file"), false);
    const remoteReview = mode === "both" || mode === "review unavailable";
    assert.deepEqual(checks.map(item => item.site), [remoteReview ? "guest" : "local"]);
    const [{ body }] = checks;
    assert.equal(body.tools, undefined);
    assert.equal(body.model, remoteReview ? "reviewer" : "test-model");
    // Independent verification follows the selected model's reasoning setting, including an explicit Off.
    assert.equal(body.chat_template_kwargs?.enable_thinking, remoteReview);
    assert.deepEqual(JSON.parse(body.messages[1].content), {
      requests: [request], outputs: ["copy.txt"], sources: [{path: "color.txt", text: "Cyan"}],
    });
    const usage = db().prepare("SELECT * FROM task_usage").all();
    assert.equal(new Set(usage.map(r => r.task_id)).size, 1);
    assert.equal(usage.find(row => row.purpose === "source_verification").endpoint, remoteReview ? "guest" : "test");
    if (mode === "off") assert.ok(usage.every(row => row.endpoint === "test"));
  });
}
