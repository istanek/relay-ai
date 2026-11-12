import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb } from "../lib/storage/db.ts";
import { minimumLocalWindow, reservedInputTokens } from "../lib/models/localWindowMinimum.ts";
import { availableTools } from "../lib/tools/tools.ts";
import { tempWorkspace } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  return temp.path;
}

test("the floor counts the tools this installation sends, not every tool that exists", () => {
  // The requirement used to be read from the whole catalog, so a plain installation was told it needed
  // a window able to hold Google and MCP schemas it never sends. Measured at the time: about 3,300
  // tokens, the difference between needing a 16k local model and a 13k one.
  setup();
  const sent = availableTools().map(tool => tool.function.name);
  for (const absent of ["gmail_search", "drive_search", "calendar_list_events", "mcp_call", "mcp_list_tools"]) {
    assert.ok(!sent.includes(absent), `${absent} is not sent without its integration configured`);
  }
  // The tools every request does carry are in the floor, so it cannot drift below what a run needs.
  for (const always of ["read_file", "write_file", "edit_file", "run_command", "update_plan"]) {
    assert.ok(sent.includes(always), always);
  }
  const window = minimumLocalWindow();
  assert.ok(window >= 8000 && window <= 16000, `a plausible floor, got ${window}`);
  assert.equal(window % 1000, 0, "stated in whole thousands");
  assert.ok(reservedInputTokens() < window, "the floor leaves room for a reply");
});

test("image generation joins the floor exactly when it is configured", () => {
  setup();
  const without = reservedInputTokens();
  process.env.IMAGE_GENERATOR_ENDPOINT = "http://127.0.0.1:9/v1";
  const with_ = reservedInputTokens();
  assert.ok(with_ > without, `configuring an integration raises the floor honestly: ${without} -> ${with_}`);
  // generate_image is about 220 tokens of schema; the point is the direction and that it is bounded.
  assert.ok(with_ - without < 600, `and by its own size, not more: ${with_ - without}`);
});
