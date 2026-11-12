import test from "node:test";
import assert from "node:assert/strict";
import { tools } from "../lib/tools/tools.ts";
import { TOOL_EXECUTION_POLICIES, toolExecutionPolicy } from "../lib/tools/toolExecutionPolicy.ts";

test("every built-in tool declares server-owned execution effects and retry scope", () => {
  assert.deepEqual(Object.keys(TOOL_EXECUTION_POLICIES).sort(), tools.map(tool => tool.function.name).sort());
  assert.ok(Object.isFrozen(TOOL_EXECUTION_POLICIES));
  for (const policy of Object.values(TOOL_EXECUTION_POLICIES)) assert.ok(Object.isFrozen(policy));
});

test("only the inner fetch_page GET may retry; writes, commands, MCP and verification never inherit automatic replay", () => {
  assert.deepEqual(Object.entries(TOOL_EXECUTION_POLICIES).filter(([, p]) => p.retryScope !== "none").map(([name]) => name), ["fetch_page"]);
  assert.equal(toolExecutionPolicy("fetch_page").effect, "mixed", "browser scripts are not read-only");
  for (const name of ["write_file", "edit_file", "run_command", "mcp_call", "generate_image"]) {
    assert.equal(toolExecutionPolicy(name).tracksWorkspaceOperation, true, name);
    assert.equal(toolExecutionPolicy(name).invalidatesVerification, true, name);
  }
  assert.equal(toolExecutionPolicy("verify_task").tracksWorkspaceOperation, true);
  assert.equal(toolExecutionPolicy("control_shared_window").invalidatesVerification, true);
  for (const name of ["new_tool", "__proto__", "constructor"]) assert.deepEqual(toolExecutionPolicy(name), {
    effect: "unknown", tracksWorkspaceOperation: true, invalidatesVerification: true, retryScope: "none", failureSettlement: "adapter",
  });
});
