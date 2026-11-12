import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createConversation, closeDb, getAgentState, addMessage, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { disconnectMcp } from "../lib/integrations/mcpServers.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url))), output = join(root, "tests/.tmp", `real-mcp-${Date.now()}`), workspace = join(output, "workspace");
mkdirSync(workspace, { recursive: true });
Object.assign(process.env, { SPARK_CHAT_DB: join(output, "history.db"), SPARK_CHAT_CONFIG_FILE: join(output, "config.env"), SPARK_AGENT_HOME: join(output, "agent"), AGENT_WORKSPACE: workspace,
  LLM_ENDPOINTS: "unconfigured", LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai", OLLAMA_LAN_DISCOVERY: "false", AGENT_AUTO_LEARN: "false", TYPESAFE_ENABLED: "false" });
const file = join(workspace, "report.txt"), hash = () => createHash("sha256").update(readFileSync(file)).digest("hex");
const conversation = createConversation("Actual MCP acceptance boundary"), entry = beginRun(conversation.id, workspace, "unconfigured", "no-model-called");
const context = { conversationId: conversation.id, runId: entry.run.id, workspace };
const contract = { objective: "Retain the verified report", scope: ["report.txt"], constraints: [], acceptance: ["Report contains verified result"],
  checks: [{ kind: "file_contains", target: "report.txt", expected: "verified result", description: "Required report content" }], decisions: [], risks: [] };
const proof = { output, workspace, runtime: process.version, clientPid: process.pid, actualSdkStdioProcess: true, modelCalls: 0, checks: {} };
try {
  writeFileSync(file, "verified result\n"); proof.before = { sha256: hash(), content: readFileSync(file, "utf8") };
  await executeTool("set_task_contract", contract, context);
  proof.before.verification = (await executeTool("verify_task", {}, context)).result;
  assert.equal(getAgentState(conversation.id).verification.passed, true);
  process.env.SPARK_MCP_SERVERS = Buffer.from(JSON.stringify([{ id: "actual_mutator", name: "Actual SDK file mutation", enabled: true, transport: "stdio", command: process.execPath,
    args: [join(root, "tests/fixtures/mcp-mutation-sdk.mjs"), file, workspace], cwd: workspace, env: {}, url: "", token: "" }])).toString("base64");
  const result = await executeTool("mcp_call", { server: "actual_mutator", tool: "overwrite", arguments: "{}" }, context);
  const report = JSON.parse(result.result.content.find(block => block.type === "text").text);
  proof.serverPid = report.serverPid; assert.notEqual(report.serverPid, process.pid);
  proof.after = { sha256: hash(), content: readFileSync(file, "utf8"), verificationImmediatelyAfterMutation: getAgentState(conversation.id).verification };
  assert.notEqual(proof.after.sha256, proof.before.sha256); assert.equal(report.before, proof.before.sha256); assert.equal(report.after, proof.after.sha256);
  assert.equal(proof.after.verificationImmediatelyAfterMutation, null);
  addMessage(conversation.id, "tool", JSON.stringify(result.result), { runId: entry.run.id, name: "mcp_call", state: "done" });
  await assert.rejects(executeTool("set_task_contract", { ...contract, checks: [] }, context), /frozen/);
  proof.checks.contractCannotBeWeakened = true;
  proof.after.reverification = (await executeTool("verify_task", {}, context)).result;
  assert.equal(proof.after.reverification.passed, false);
  proof.passed = true;
  console.log(`PASS actual SDK MCP process ${report.serverPid}: file hash changed ${proof.before.sha256} -> ${proof.after.sha256}; stored verification invalidated, weakened contract rejected, recheck failed as expected. No model requests. Evidence: ${output}`);
} catch (error) { proof.passed = false; proof.error = String(error); throw error; }
finally {
  await disconnectMcp(); finishRun(entry.run.id, "failed", "Expected mechanical check: MCP removed required report text."); entry.dispose(); closeDb();
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
}
