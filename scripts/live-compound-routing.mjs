// Genuine model classification with the production routing entrypoint. No fake response, personal history,
// mailbox, tools or installed-profile writes. Run with tests/register.mjs for TypeScript imports.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
const base = resolve('tests/.tmp'); mkdirSync(base, { recursive: true });
const folder = mkdtempSync(join(base, 'live-compound-routing-'));
// Diagnostic only: forward the unchanged provider request with a longer transport deadline to measure a slow
// endpoint. This does NOT count as a passing check of the production timeout. Every response is from the real server.
const diagnosticTimeout = process.argv.includes('--diagnostic-timeout=30000') ? 30000 : undefined;
const timings = [];
if (diagnosticTimeout) {
  const actualFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (!String(input).endsWith('/chat/completions')) return actualFetch(input, init);
    const started = Date.now();
    const response = await actualFetch(input, { ...init, signal: AbortSignal.timeout(diagnosticTimeout) });
    const result = await response.clone().json().catch(() => ({}));
    timings.push({ milliseconds: Date.now() - started, status: response.status, finish: result.choices?.[0]?.finish_reason,
      visibleCharacters: result.choices?.[0]?.message?.content?.length ?? 0, reasoningCharacters: result.choices?.[0]?.message?.reasoning_content?.length ?? 0,
      completionTokens: result.usage?.completion_tokens ?? null });
    return response;
  };
}
Object.assign(process.env, { SPARK_CHAT_DB: join(folder, 'test.db'), SPARK_AGENT_HOME: join(folder, 'agent'),
  SPARK_CHAT_CONFIG_FILE: join(folder, 'config.env'), AGENT_WORKSPACE: folder, SPARK_LOG_DIR: join(folder, 'logs'),
  TYPESAFE_ENABLED: 'false', AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false', SPARK_MCP_HIDDEN: '*',
  LLM_ENDPOINTS: 'actual', LLM_ACTUAL_URL: process.env.SPARK_LIVE_MODEL_URL || 'http://100.89.157.29:8001/v1',
  LLM_ACTUAL_TYPE: process.env.SPARK_LIVE_MODEL_TYPE || 'ollama', LLM_ACTUAL_MODEL: process.env.SPARK_LIVE_MODEL || 'glm-5.3-flash' });
const { closeDb, setSetting } = await import('../lib/storage/db.ts');
const { automaticTaskRoute } = await import('../lib/team/taskRouting.ts');
const { withRoutingUsageBatch } = await import('../lib/review/jevRoutingUsage.ts');
const { bots } = await import('../lib/team/bots.ts');
const roster = bots();
setSetting('harness.settings', JSON.stringify({ typeSafeEnabled: false, maxTaskRequests: 160 }));
const original = 'Muzes mi vymyslet brand kavy pro nocni programatory, udelat mi k tomu grafiku a vysmyslet cool web treba s pouzitim webgl';
const cases = process.argv.includes('--original-only') ? [{ name: 'compound', message: original, coding: true }] : [
  { name: 'compound', message: original, coding: true },
  { name: 'explicit-stay', message: `${original}. Zůstaň u toho ty, žádnou práci nepředávej jinému botovi.`, coding: false },
  { name: 'concept-only', message: 'Navrhni jen koncept brandu kávy, grafiky a webu s WebGL. Zatím nic nevytvářej ani neprogramuj, chci jen brainstorming.', coding: false },
  { name: 'different-domain', message: 'Create a name and illustrations for my space museum and build its interactive landing page.', coding: true },
];
const proof = { kind: 'genuine-model-routing', endpoint: 'configured actual model', model: process.env.LLM_ACTUAL_MODEL,
  jevEnabled: false, root: folder, cases: [], passed: false, ...(diagnosticTimeout ? { diagnosticTimeout, timings } : {}) };
try {
  for (const item of cases) {
    const input = { botId: 'spark', message: item.message, endpoint: 'actual', model: process.env.LLM_ACTUAL_MODEL };
    const started = Date.now();
    const route = await withRoutingUsageBatch(input, () => automaticTaskRoute(input));
    const result = { name: item.name, milliseconds: Date.now() - started, coding: route.coding, specialist: route.suggestion?.bot.id ?? null, notice: route.notice ?? null };
    proof.cases.push(result); console.log(JSON.stringify(result));
    assert.equal(Boolean(route.coding), item.coding, item.name);
    if (item.coding) {
      assert.equal(route.coding.orchestratorBotId, 'spark');
      assert.notEqual(route.coding.workerBotId, 'spark');
      assert.ok(roster.some(bot => bot.id === route.coding.workerBotId));
    } else if (item.name === 'explicit-stay') assert.equal(Boolean(route.suggestion), false, 'Explicit stay must remain with the current bot');
  }
  proof.passed = true;
} finally { writeFileSync(join(folder, 'proof.json'), JSON.stringify(proof, null, 2)); closeDb(); console.log(`Proof: ${join(folder, 'proof.json')}`); }
