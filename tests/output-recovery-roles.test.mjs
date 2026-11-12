import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, listMessages, saveContract, setSetting } from "../lib/storage/db.ts";
import { getBot } from "../lib/team/bots.ts";
import { codingChildren, pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from "../lib/team/codingOrchestrationState.ts";
import { runChat } from "../lib/agent/llm.ts";
import { OUTPUT_RECOVERY_HINT, PROSE_CONTINUATION_HINT } from "../lib/agent/outputBudget.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { readContract } from "../lib/harness/contract.ts";
import { recordTaskContract } from "../lib/team/taskCoordinator.ts";
import { releaseWorkspaceWriter } from "../lib/tools/toolOperations.ts";
import { asCodingWorker, asWorker } from "../lib/team/workerPolicy.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const cleanup = [], initial = { ...process.env };
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

for (const role of ["coordinator", "implementation", "consultation"]) for (const cutoff of ["reasoning", "prose"])
  test(`${role} output ${cutoff} cutoff preserves its actual capabilities and completes through permitted work`, async () => {
    const tmp = tempWorkspace(); cleanup.push(() => { closeDb(); tmp.cleanup(); });
    let ownRequests = 0, workerRequests = 0, dispatched = false, inspected = false, verified = false;
    const provider = await fakeProvider((body, response) => {
      if (body.model === "worker-model") return reply(response, ++workerRequests === 1
        ? { calls: [{ name: "write_file", args: { path: "result.txt", content: "repaired sample data" } }] }
        : { content: "Assigned file repaired; return to the coordinator for independent review." });
      ownRequests++;
      const tools = body.tools.map(tool => tool.function.name);
      assert.equal(tools.includes("dispatch_coding_worker"), role === "coordinator");
      assert.equal(tools.includes("edit_file"), role === "implementation");
      assert.equal(tools.includes("write_file"), role === "implementation");
      assert.equal(tools.includes("verify_task"), role !== "consultation");
      if (ownRequests === 1) return reply(response, {
        ...(cutoff === "prose" ? { content: "The relevant finding is" } : { thinking: "Considering the next permitted step." }), finish: "length",
      });
      const text = body.messages.filter(message => typeof message.content === "string").map(message => message.content).join("\n");
      if (cutoff === "reasoning") {
        assert.ok(text.includes(OUTPUT_RECOVERY_HINT), "Prepared recovery request retains role-conditional next-step guidance");
        assert.match(text, /coding coordinators delegate implementation; read-only workers return findings/);
        assert.match(text, /If file edits are permitted, create a small working file first/);
      }
      const recovery = body.messages.find(message => message.role === "tool" && message.name === "recover_output");
      assert.ok(recovery);
      const result = JSON.parse(recovery.content);
      assert.equal(result.noActionExecuted, true);
      assert.equal(result.instruction, cutoff === "prose" ? PROSE_CONTINUATION_HINT : OUTPUT_RECOVERY_HINT);
      if (cutoff === "prose") assert.match(result.instruction, /Only when your role permits file edits/);
      if (role === "coordinator") {
        if (!dispatched) { dispatched = true; return reply(response, { calls: [{ name: "dispatch_coding_worker", args: { title: "Repair assigned data", prompt: "Repair only result.txt to contain repaired sample data, preserving the original criterion." } }] }); }
        if (!inspected) { inspected = true; return reply(response, { calls: [{ name: "read_file", args: { path: "result.txt" } }] }); }
        if (!verified) { verified = true; return reply(response, { calls: [{ name: "verify_task", args: {} }] }); }
      } else if (ownRequests === 2) return reply(response, { calls: role === "implementation"
        ? [{ name: "write_file", args: { path: "result.txt", content: "repaired sample data" } }]
        : [{ name: "read_file", args: { path: "result.txt" } }] });
      reply(response, { content: role === "consultation"
        ? "result.txt contains broken sample data. I did not modify it or run acceptance checks."
        : role === "implementation" ? "Assigned data repaired; parent must independently review whole-task completion." : "Repaired file independently checked against the original criterion." });
    });
    cleanup.push(() => provider.close());
    useProvider(provider.url, { AGENT_WORKSPACE: tmp.path, SPARK_AGENT_HOME: join(tmp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env"),
      SPARK_MCP_SERVERS: "", LLM_CONTEXT_TOKENS: "65536", LLM_MAX_TOKENS: "4096", LLM_MAX_ROUNDS: "12", SPARK_TASK_MAX_ROUNDS: "80" });
    writeFileSync(join(tmp.path, "result.txt"), "broken sample data");
    const main = { ...getBot(), endpoint: "test", model: "main-model" }, worker = { ...getBot("coder"), endpoint: "test", model: "worker-model" };
    setSetting("bot_profiles", JSON.stringify([main, worker]));
    saveCodingOrchestrationConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1 });
    const begin = (conversation, options = {}) => {
      const entry = beginRun(conversation.id, tmp.path, "test", "main-model", undefined, options);
      cleanup.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
      return entry;
    };
    const parentChat = createConversation("Original repair"), parent = begin(parentChat);
    addMessage(parentChat.id, "user", "Repair result.txt and verify the original data criterion.", { runId: parent.run.id });
    const contract = { runId: parent.run.id, objective: "Repair result.txt", scope: ["result.txt"], constraints: [], decisions: [], risks: [],
      acceptance: ["Repaired sample data"], checks: [{ kind: "file_contains", target: "result.txt", expected: "repaired sample data", description: "Original data criterion" }],
      coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: "artifact", checkIndexes: [0] }] };
    recordTaskContract(parent.run.id, contract);
    let conversation = parentChat, entry = parent;
    if (role === "coordinator") pinCodingConfig(parent.run.id, prepareCodingConfig());
    else {
      conversation = createConversation(`${role} assignment`); entry = begin(conversation, { parentRunId: parent.run.id });
      if (role === "implementation") saveContract(conversation.id, contract);
      addMessage(conversation.id, "user", role === "implementation" ? "Repair result.txt only and return the result." : "Read result.txt and report the defect without modifying files or running checks.", { runId: entry.run.id });
    }
    const run = () => runChat(conversation.id, () => {}, { runId: entry.run.id, workspace: tmp.path, endpoint: "test", model: "main-model", bot: main, signal: entry.controller.signal });
    const outcome = await (role === "implementation" ? asCodingWorker(run) : role === "consultation" ? asWorker(run) : run());
    assert.equal(outcome.status, "completed", outcome.reason);
    assert.equal(ownRequests, role === "coordinator" ? 5 : 3);
    assert.equal(readFileSync(join(tmp.path, "result.txt"), "utf8"), role === "consultation" ? "broken sample data" : "repaired sample data");
    assert.deepEqual(getAgentState(parentChat.id).contract, readContract(contract), "Recovery cannot relax the original criterion");
    assert.equal(getAgentState(parentChat.id).verification?.passed ?? null, role === "coordinator" ? true : null);
    const tools = listMessages(conversation.id).filter(message => message.role === "tool");
    assert.equal(tools.filter(message => message.name === "recover_output").length, 1);
    assert.ok(!tools.some(message => message.state === "error"), "Recovery does not provoke forbidden-tool errors");
    if (role === "coordinator") {
      assert.equal(codingChildren(parent.run.id).length, 1);
      assert.ok(!tools.some(message => ["edit_file", "write_file", "run_command"].includes(message.name)));
    } else if (role === "consultation") assert.ok(!tools.some(message => ["edit_file", "write_file", "verify_task"].includes(message.name)));
    else assert.ok(tools.some(message => message.name === "verify_task" && message.state === "done"));
  });
