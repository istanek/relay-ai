// Explicit, isolated live check. No fake provider and no installed profile reads.
// node --experimental-strip-types --import ./tests/register.mjs scripts/live-context-recall.mjs --endpoint http://HOST/v1 --model MODEL
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import sharp from 'sharp';

const arg = name => process.argv[process.argv.indexOf(name) + 1];
assert.ok(process.argv.includes('--endpoint') && process.argv.includes('--model'), 'Explicit endpoint and model are required.');
const url = new URL(arg('--endpoint')), model = arg('--model');
assert.ok(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password);
const folder = resolve('tests/.tmp/live-context-recall', String(Date.now()));
const workspace = join(folder, 'workspace');
mkdirSync(workspace, { recursive: true });
// Keep this process independent of any developer/user credentials or saved model configuration.
for (const key of Object.keys(process.env)) if (/^(LLM_|SPARK_|AGENT_|IMAGE_GENERATOR|OLLAMA_|JEV_|GOOGLE_|MCP_|NVIDIA_API|OPENAI_|ANTHROPIC_)/.test(key)) delete process.env[key];
Object.assign(process.env, {
  SPARK_CHAT_DB: join(folder, 'history.db'), SPARK_AGENT_HOME: join(folder, 'agent'),
  SPARK_CHAT_CONFIG_FILE: join(folder, 'config.env'), AGENT_WORKSPACE: workspace,
  SPARK_DEFAULT_TEAM: 'presets', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '',
  LLM_ENDPOINTS: 'live', LLM_LIVE_URL: url.href.replace(/\/$/, ''), LLM_LIVE_TYPE: 'ollama', LLM_LIVE_LABEL: 'Isolated live endpoint',
  LLM_MODEL: model, LLM_CONTEXT_TOKENS: '32768', LLM_MAX_TOKENS: '16384', AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false',
});
const { addAttachment, addMessage, closeDb, createConversation, insertRun, listAttachments } = await import('../lib/storage/db.ts');
const { executeTool } = await import('../lib/tools/tools.ts');
const { prepareMessages, requiredInputReserve, imageTokens } = await import('../lib/prompt/assembly.ts');
const { resolveEndpoint, streamTurn } = await import('../lib/models/provider.ts');
const { modelContext } = await import('../lib/models/modelContext.ts');
const proof = { started: new Date().toISOString(), folder, endpointHost: url.host, model, fakeProvider: false, installedProfileRead: false, modelRequests: 0 };
const signal = AbortSignal.timeout(180_000);
try {
  const endpoint = resolveEndpoint('live');
  const capacity = await modelContext(endpoint, model, 32768, signal);
  proof.capacity = capacity;
  console.log(JSON.stringify({ step: 'actual-metadata', model, limit: capacity.limit, supportsImages: capacity.supportsImages ?? 'unknown' }));
  assert.notEqual(capacity.supportsImages, false, 'This actual model reports no image support; no vision request will be sent.');
  const readChat = createConversation('Isolated partial then full read');
  const runId = `live-${randomUUID()}`;
  insertRun({ id: runId, conversation_id: readChat.id, status: 'running', workspace, endpoint: 'live', model, started: Date.now() });
  const context = { conversationId: readChat.id, runId, workspace, endpoint: 'live', model, signal };
  const tail = `tail-${randomUUID()}`;
  writeFileSync(join(workspace, 'coverage.txt'), Array.from({ length: 150 }, (_, i) => i === 149 ? tail : `Line ${i + 1}`).join('\n'));
  const first = await executeTool('read_file', { path: 'coverage.txt', max_lines: 10 }, context);
  assert.equal(first.result.error, undefined); assert.ok(!first.result.content.includes(tail));
  addMessage(readChat.id, 'tool', JSON.stringify(first.result), { name: 'read_file', state: 'done', runId });
  const full = await executeTool('read_file', { path: 'coverage.txt' }, context);
  assert.equal(full.result.unchanged, undefined); assert.ok(full.result.content.includes(tail));
  proof.readCoverage = { shortReadLines: first.result.content.split('\n').length, fullReadLines: full.result.content.split('\n').length, tailPresent: true, falseCacheHit: false };

  const chat = createConversation('Isolated four image comparison');
  const imageContext = { conversationId: chat.id, workspace, endpoint: 'live', model, signal };
  const palette = [['red', '#ee1010'], ['green', '#12bd26'], ['blue', '#1029ee'], ['yellow', '#eeee10'], ['magenta', '#ed12e7'], ['cyan', '#10eded'], ['orange', '#f78c0c'], ['purple', '#762baf']];
  for (let i = palette.length - 1; i > 0; i--) { const j = randomInt(i + 1); [palette[i], palette[j]] = [palette[j], palette[i]]; }
  const chosen = palette.slice(0, 4);
  for (let i = 0; i < 4; i++) await sharp({ create: { width: 1536, height: 1024, channels: 3, background: chosen[i][1] } }).png().toFile(join(workspace, `candidate-${i}.png`));
  addMessage(chat.id, 'user', 'Identify the dominant solid color of each of the four candidate images in their given order. Answer only JSON {"colors":["color","color","color","color"]}. Choose from red, green, blue, yellow, magenta, cyan, orange, purple. Use the actual pixels; filenames are arbitrary.');
  const calls = chosen.map((_, i) => ({ id: `candidate-${i}`, type: 'function', function: { name: 'view_image', arguments: JSON.stringify({ path: `candidate-${i}.png` }) } }));
  addMessage(chat.id, 'assistant', '', { toolCalls: JSON.stringify(calls) });
  const saved = [];
  for (const call of calls) {
    const result = await executeTool('view_image', JSON.parse(call.function.arguments), imageContext);
    assert.equal(result.result.error, undefined); assert.equal(result.images.length, 1);
    const row = addMessage(chat.id, 'tool', JSON.stringify(result.result), { name: 'view_image', toolCallId: call.id, state: 'done' });
    addAttachment(row.id, result.images[0]); saved.push(listAttachments([row.id])[0]);
  }
  const recalled = await executeTool('obs_recall', { handle: saved[0].id }, imageContext);
  assert.equal(recalled.result.attachment_id, saved[0].id); assert.equal(recalled.result.historical, true);
  assert.equal(recalled.images.length, 1);
  const pixels = await sharp(Buffer.from(recalled.images[0].data.split(',')[1], 'base64')).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([pixels.info.width, pixels.info.height], [1536, 1024]);
  const rgb = chosen[0][1].slice(1).match(/../g).map(hex => parseInt(hex, 16));
  assert.ok(rgb.every((v, i) => Math.abs(v - pixels.data[i]) < 12));
  proof.imageRecall = { historical: true, dimensions: [pixels.info.width, pixels.info.height], actualPixelColorVerified: true };
  const cfg = { endpoint, model, contextTokens: 32768, ...capacity, enableThinking: false, reasoningChoice: 'off', temperature: 0,
    maxTokens: 16384, outputReserve: 16384, skipAuxiliaryReduction: true, agentMemory: 'Synthetic retained workspace fact. '.repeat(800) };
  const reserve = requiredInputReserve(chat.id, 1, cfg, workspace);
  cfg.maxTokens = Math.min(4096, cfg.maxTokens, 32768 - reserve);
  assert.ok(cfg.maxTokens >= 1024);
  const prepared = await prepareMessages(chat.id, 1, cfg, workspace, signal);
  const imageParts = prepared.messages.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'image_url') : []);
  assert.equal(imageParts.length, 4);
  assert.ok(prepared.estimatedTokens + cfg.maxTokens + 1024 <= 32768);
  proof.packing = { requestedContext: 32768, inputReserve: reserve, estimatedInput: prepared.estimatedTokens, outputAllowance: cfg.maxTokens,
    pixelImages: imageParts.length, perImageEstimate: imageParts.map(part => imageTokens(part.image_url.url)), shape: prepared.shape };
  proof.modelRequests++;
  console.log(JSON.stringify({ step: 'actual-model-request', inputEstimate: prepared.estimatedTokens, outputAllowance: cfg.maxTokens, images: 4 }));
  const response = await streamTurn(prepared.messages, cfg, { useTools: false, signal, onDelta() {}, onThinking() {} });
  const json = response.content.match(/\{[\s\S]*\}/)?.[0];
  assert.ok(json, 'Actual model did not return the requested JSON.');
  const actual = JSON.parse(json).colors?.map(value => String(value).trim().toLowerCase());
  const expected = chosen.map(([color]) => color);
  proof.provider = { servedModel: response.servedModel, promptTokens: response.promptTokens, completionTokens: response.completionTokens, finishReason: response.finishReason, colors: actual, expected };
  assert.deepEqual(actual, expected, 'Actual model must identify all four randomized colors from pixels.');
  proof.pass = true;
  console.log(JSON.stringify({ pass: true, proof: join(folder, 'proof.json'), ...proof.provider }));
} catch (error) {
  proof.pass = false; proof.error = String(error?.stack || error).slice(0, 3000);
  console.error(JSON.stringify({ pass: false, proof: join(folder, 'proof.json'), error: String(error) }));
  process.exitCode = 1;
} finally {
  proof.ended = new Date().toISOString();
  writeFileSync(join(folder, 'proof.json'), JSON.stringify(proof, null, 2));
  closeDb();
}
