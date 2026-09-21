import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve, relative, isAbsolute } from "node:path";
import { createServer } from "node:http";

export function tempWorkspace() {
  const base = resolve(fileURLToPath(new URL("./.tmp/", import.meta.url)));
  mkdirSync(base, { recursive: true });
  const path = mkdtempSync(join(base, "spark-harness-test-"));
  return { path, cleanup() {
    const rel = relative(base, resolve(path));
    if (!rel.startsWith("spark-harness-test-") || rel.includes("..") || isAbsolute(rel)) throw new Error("Unsafe test cleanup path.");
    rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } };
}

export async function fakeProvider(handler, { metadata = false } = {}) {
  const requests = [];
  const server = createServer(async (request, response) => {
    try {
      let text = "";
      for await (const chunk of request) text += chunk;
      const body = text ? JSON.parse(text) : {};
      if (!metadata && (/\/(props|models)$/.test(request.url) || /\/api\/(show|ps)$/.test(request.url))) {
        response.writeHead(404); response.end("Metadata unavailable"); return;
      }
      requests.push(body);
      await handler(body, response, requests.length, request);
    } catch (error) { if (!response.headersSent) response.writeHead(500); response.end(String(error)); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests,
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}

export function reply(response, { content = "", calls = [], thinking = "", finish = calls.length ? "tool_calls" : "stop" } = {}) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const delta = { ...(content ? { content } : {}), ...(thinking ? { reasoning_content: thinking } : {}),
    ...(calls.length ? { tool_calls: calls.map((call, index) => ({ index, id: "call_0", type: "function", function: { name: call.name, arguments: typeof call.args === "string" ? call.args : JSON.stringify(call.args) } })) } : {}) };
  response.write(`data: ${JSON.stringify({ model: "actually-served", choices: [{ delta }] })}\r\n\r\n`);
  response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\r\n\r\ndata: [DONE]`);
}

export function useProvider(url, extra = {}) {
  Object.assign(process.env, { SPARK_CHAT_DB: ":memory:", LLM_ENDPOINTS: "test", LLM_TEST_URL: url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Test",
    LLM_MODEL: "test-model", LLM_MAX_TOKENS: "512", LLM_MAX_ROUNDS: "8", LLM_CONTEXT_TOKENS: "32768", AGENT_MAX_RUN_SECONDS: "60", OLLAMA_LAN_DISCOVERY: "false", AGENT_AUTO_LEARN: "false", ...extra });
  delete process.env.REDUCER_ENDPOINT;
  delete process.env.REDUCER_MODEL;
  delete process.env.TYPESAFE_API_KEY;
  delete process.env.TYPESAFE_BASE_URL;
  delete process.env.SPARK_CHAT_CONFIG_FILE;
  process.env.TYPESAFE_ENABLED = "false";
  delete process.env.X_SEARCH_ENDPOINT;
  delete process.env.X_SEARCH_MODEL;
}
