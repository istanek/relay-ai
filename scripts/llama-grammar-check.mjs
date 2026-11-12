#!/usr/bin/env node
/**
 * Find which tool schemas a llama.cpp server rejects before generating a token
 * ("Failed to initialize samplers: failed to parse grammar").
 *
 *   node scripts/llama-grammar-check.mjs [http://127.0.0.1:8080/v1] [model]
 *
 * Sends one-token, non-streaming requests: the raw catalog, the projected
 * catalog the app sends to llama.cpp, then each tool alone whenever the
 * projection still fails. Read-only for the server; nothing is written to the
 * app's profile (an in-memory database is used for the catalog).
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, "..");
if (!process.execArgv.some(flag => flag.includes("strip-types"))) {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", pathToFileURL(join(root, "tests/register.mjs")).href, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit", cwd: root });
  process.exit(result.status ?? 1);
}
Object.assign(process.env, { SPARK_CHAT_DB: ":memory:", SPARK_LOG_DIR: "", OLLAMA_LAN_DISCOVERY: "false", LLM_ENDPOINTS: "check", LLM_CHECK_URL: "http://127.0.0.1:9/v1", LLM_CHECK_TYPE: "openai" });
const { tools } = await import("../lib/tools/tools.ts");
const { llamaToolSchema } = await import("../lib/models/llamaToolSchema.ts");

const baseUrl = (process.argv[2] || "http://127.0.0.1:8080/v1").replace(/\/$/, "");
let model = process.argv[3] || "";
if (!model) {
  const listed = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(5000) }).then(response => response.json()).catch(() => null);
  model = listed?.data?.[0]?.id || "";
  if (!model) { console.error(`No model is served at ${baseUrl}. Load a model first or pass its name.`); process.exit(2); }
}
console.log(`Server ${baseUrl}, model ${model}, ${tools.length} tools in the catalog.`);

async function probe(label, definitions) {
  const started = Date.now();
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(120000),
      body: JSON.stringify({ model, stream: false, max_tokens: 1, temperature: 0, messages: [{ role: "user", content: "Reply with OK." }], tools: definitions }) });
    const text = await response.text();
    const grammar = /failed to (?:initialize samplers|parse grammar)/i.test(text);
    const outcome = { label, status: response.status, ok: response.ok, grammarRejected: grammar, ms: Date.now() - started, detail: response.ok ? "" : text.slice(0, 200) };
    console.log(`${outcome.ok ? "PASS" : "FAIL"} ${label} (${response.status}, ${outcome.ms} ms)${outcome.ok ? "" : `: ${outcome.detail}`}`);
    return outcome;
  } catch (error) {
    console.log(`ERROR ${label}: ${error instanceof Error ? error.message : String(error)}`);
    return { label, status: 0, ok: false, grammarRejected: false, ms: Date.now() - started, detail: String(error) };
  }
}
const features = schema => {
  const found = new Set();
  const walk = node => {
    if (node.maxLength !== undefined) found.add(`maxLength ${node.maxLength}`); if (node.minLength !== undefined && node.minLength > 1) found.add(`minLength ${node.minLength}`);
    if (node.minimum !== undefined || node.maximum !== undefined) found.add(`integer ${node.minimum ?? ""}..${node.maximum ?? ""}`);
    if (node.maxItems !== undefined) found.add(`maxItems ${node.maxItems}`); if (node.enum) found.add("enum");
    if (node.type === "array") found.add("array"); if (node.type === "object" && node.properties) found.add("object");
    for (const child of Object.values(node.properties || {})) walk(child); if (node.items) walk(node.items);
  };
  walk(schema); return [...found];
};

const projected = llamaToolSchema(tools);
const summary = { baseUrl, model, raw: await probe("raw catalog", tools), projected: await probe("projected catalog (what the app sends to llama.cpp)", projected.tools), failingTools: [] };
if (!summary.projected.ok) {
  console.log("\nTesting each projected tool alone:");
  for (const tool of projected.tools) {
    const result = await probe(tool.function.name, [tool]);
    if (!result.ok) summary.failingTools.push({ name: tool.function.name, status: result.status, grammarRejected: result.grammarRejected, features: features(tool.function.parameters), detail: result.detail });
  }
  if (!summary.failingTools.length) console.log("Every tool passes alone: the rejection comes from the catalog's combined size, not one schema.");
}
console.log(`\n${JSON.stringify(summary, null, 2)}`);
process.exit(summary.projected.ok ? 0 : 1);
