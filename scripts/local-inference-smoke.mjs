// Run with the repository TS loader; actual local model, no provider fixtures.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { monitorInferenceResources } from './inference-resource-sampler.mjs';

const url = process.env.RELAY_LOCAL_TEST_URL || 'http://127.0.0.1:8080/v1';
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'This proof is local only');
const output = resolve('tests/.tmp', `local-inference-smoke-${Date.now()}`); mkdirSync(output, { recursive: true });
Object.assign(process.env, { SPARK_CHAT_DB: ':memory:', SPARK_CHAT_PROFILE: output, SPARK_AGENT_HOME: join(output, 'agent'),
  SPARK_CHAT_CONFIG_FILE: join(output, 'config.env'), SPARK_MCP_HIDDEN: '*', TYPESAFE_ENABLED: 'false', AGENT_AUTO_LEARN: 'false' });
writeFileSync(join(output, 'config.env'), '# Isolated local model test\n');
const origin = new URL(url).origin;
const props = await (await fetch(origin + '/props')).json();
const slots = await (await fetch(origin + '/slots')).json();
assert.ok(Array.isArray(slots) && slots.every(s => !s.is_processing), 'Wait for the loaded local model to be idle');
const models = await (await fetch(url + '/models')).json(), model = models.data[0].id;
const { streamTurn } = await import('../lib/models/provider.ts');
const { inferenceAdmissionSnapshot } = await import('../lib/models/inferenceAdmission.ts');
const { newTurnTelemetry } = await import('../lib/models/turnTelemetry.ts');
const monitor = await monitorInferenceResources();
const proof = { actualModel: true, providerMocks: false, model, build: props.build_info, context: props.default_generation_settings?.n_ctx,
  serverSlots: props.total_slots, harnessConcurrentRequests: 1, passed: false, requests: [] };
const config = { endpoint: { id: 'local-smoke', label: 'Loaded local model', baseUrl: url, apiKey: 'not-needed', type: 'openai' },
  model, maxTokens: 128, contextTokens: 32768, temperature: 0, enableThinking: false, reasoningEffort: 'off', systemMessagesFirst: true };
let peakActive = 0, peakQueued = 0;
const timer = setInterval(() => { const lanes = inferenceAdmissionSnapshot();
  peakActive = Math.max(peakActive, ...lanes.map(l => l.active)); peakQueued = Math.max(peakQueued, ...lanes.map(l => l.queued)); }, 20);
try {
  const controller = new AbortController();
  const calls = [0, 1, 2].map(async index => {
    const telemetry = newTurnTelemetry();
    const started = Date.now();
    const options = { telemetry, useTools: false, onDelta() {}, onThinking() {}, signal: index === 1 ? controller.signal : AbortSignal.timeout(120000),
      onQueueWait: waiting => { if (index === 1 && waiting) controller.abort(new DOMException('Cancel queued test request', 'AbortError')); } };
    try {
      const result = await streamTurn([{ role: 'user', content: `Reply with exactly LOCAL_${index}_OK and nothing else.` }], config, options);
      proof.requests.push({ index, elapsedMs: Date.now() - started, content: result.content, telemetry });
      assert.ok(result.content.includes(`LOCAL_${index}_OK`));
    } catch (error) { if (index !== 1 || error.name !== 'AbortError') throw error;
      proof.requests.push({ index, cancelled: true, elapsedMs: Date.now() - started, telemetry }); }
  });
  const settled = await Promise.allSettled(calls);
  const failure = settled.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  assert.equal(proof.requests.find(r => r.index === 1).telemetry.attempts, 0);
  assert.equal(peakActive, 1); assert.ok(peakQueued >= 1);
  assert.deepEqual(inferenceAdmissionSnapshot(), []);
  assert.ok(proof.requests.find(r => r.index === 2).telemetry.queueMs > 0);
  proof.passed = true;
} catch (error) { proof.error = String(error); process.exitCode = 1; }
finally { clearInterval(timer); proof.peakActive = peakActive; proof.peakQueued = peakQueued; proof.resources = await monitor.stop();
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ proof: join(output, 'proof.json'), passed: proof.passed, model, peakActive, peakQueued, requests: proof.requests.map(r => ({ index: r.index, cancelled: r.cancelled, ms: r.elapsedMs, queueMs: r.telemetry.queueMs, attempts: r.telemetry.attempts })), error: proof.error })); }
