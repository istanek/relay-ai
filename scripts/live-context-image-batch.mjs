// Opt-in genuine vision check on the frozen stage's actual Electron Node, SQLite, tools, context and provider.
// The driver supplies synthetic tool-call history; tool execution and all provider responses are real.
// SPARK_LIVE_CONTEXT_IMAGE_BATCH=1 node scripts/live-context-image-batch.mjs STAGE --endpoint http://HOST/v1 --model MODEL
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const arg = name => process.argv[process.argv.indexOf(name) + 1];
assert.equal(process.env.SPARK_LIVE_CONTEXT_IMAGE_BATCH, '1', 'Explicit genuine-provider opt-in required.');
assert.ok(process.argv.includes('--endpoint') && process.argv.includes('--model'), 'Explicit endpoint and model required.');
const stage = resolve(process.argv[2]), url = new URL(arg('--endpoint')), model = arg('--model');
assert.ok(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password);
const output = process.argv.includes('--output') ? resolve(arg('--output')) : join(root, 'tests/.tmp', `live-context-image-batch-${Date.now()}`);
const workspace = join(output, 'workspace');
mkdirSync(workspace, { recursive: true });
if (!process.argv.includes('--native')) {
  const runtime = join(stage, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
  const child = spawn(runtime, ['--experimental-strip-types', '--import', pathToFileURL(join(stage, 'tests/register.mjs')).href,
    fileURLToPath(import.meta.url), ...process.argv.slice(2), '--native', '--output', output], {
    cwd: output, windowsHide: true, stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  child.on('error', error => { console.error(String(error)); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
} else {
  // No installed configuration, chats, credentials or runtime state is read or changed.
  for (const key of Object.keys(process.env)) if (/^(LLM_|SPARK_|AGENT_|IMAGE_GENERATOR|OLLAMA_|JEV_|GOOGLE_|MCP_|NVIDIA_API|OPENAI_|ANTHROPIC_|REDUCER_)/.test(key)) delete process.env[key];
  Object.assign(process.env, {
    SPARK_CHAT_DB: join(output, 'history.db'), SPARK_AGENT_HOME: join(output, 'agent'), SPARK_CHAT_CONFIG_FILE: join(output, 'config.env'),
    SPARK_LOG_DIR: join(output, 'logs'), AGENT_WORKSPACE: workspace, SPARK_DEFAULT_TEAM: 'presets', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '',
    LLM_ENDPOINTS: 'live', LLM_LIVE_URL: url.href.replace(/\/$/, ''), LLM_LIVE_TYPE: 'ollama', LLM_LIVE_LABEL: 'Isolated live endpoint',
    LLM_MODEL: model, LLM_CONTEXT_TOKENS: '32768', LLM_MAX_TOKENS: '16384', AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false',
  });
  const lib = name => import(pathToFileURL(join(stage, 'lib', `${name}.ts`)).href);
  const { default: sharp } = await import('sharp');
  const { addAttachment, addMessage, closeDb, createConversation, listAttachments, listMessages } = await lib('db');
  const { executeTool, availableTools } = await lib('tools');
  const { prepareMessages, requiredInputReserve, imageTokens } = await lib('context');
  const { resolveEndpoint, streamTurn } = await lib('provider');
  const { modelContext } = await lib('modelContext');
  const proof = { started: new Date().toISOString(), stage, buildId: readFileSync(join(stage, '.next-check/BUILD_ID'), 'utf8').trim(),
    contextSourceSha256: createHash('sha256').update(readFileSync(join(stage, 'lib/prompt/assembly.ts'))).digest('hex'),
    runtime: { electron: process.versions.electron, node: process.versions.node, architecture: process.arch },
    endpointHost: url.host, model, workspace, installedProfileRead: false, providerMocks: false, actualDesktopAbi: true,
    syntheticTaskAndToolCallHistory: true, actualToolExecution: true, actualModelResponses: true, modelRequests: 0, requests: [], pass: false };
  const persist = () => writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  const signal = AbortSignal.timeout(600_000);
  let phase = 'metadata';
  persist();
  try {
    assert.ok(process.versions.electron, 'The check must run on the native desktop runtime.');
    const endpoint = resolveEndpoint('live');
    const capacity = await modelContext(endpoint, model, 32768, AbortSignal.any([signal, AbortSignal.timeout(10000)]));
    assert.notEqual(capacity.supportsImages, false, 'The actual endpoint reports no image support.');
    proof.capacity = { limit: capacity.limit, supportsImages: capacity.supportsImages ?? 'unknown' };
    const chat = createConversation('Eight genuine visual observations under a bounded context'); proof.conversationId = chat.id;
    const palette = [['red', '#ee1010'], ['green', '#12bd26'], ['blue', '#1029ee'], ['yellow', '#eeee10'],
      ['magenta', '#ed12e7'], ['cyan', '#10eded'], ['orange', '#f78c0c'], ['purple', '#762baf']];
    for (let i = palette.length - 1; i > 0; i--) { const j = randomInt(i + 1); [palette[i], palette[j]] = [palette[j], palette[i]]; }
    const names = palette.map((_, index) => `reference-${index}.png`);
    for (const [index, color] of palette.entries()) await sharp({ create: { width: 1536, height: 1024, channels: 3, background: color[1] } }).png().toFile(join(workspace, names[index]));
    const request = `Inspect eight arbitrary files named ${names.join(', ')}. Identify each dominant solid color using actual supplied pixels only. Choose red, green, blue, yellow, magenta, cyan, orange, or purple. Some images may be deferred: never guess their colors from metadata. After each batch reply ONLY JSON {"observed":[{"name":"reference-0.png","color":"red"}],"unseen":["reference-1.png"]}, listing all names genuinely seen so far, including earlier genuine observations, and all still unseen names. The shown values illustrate the JSON format only, not the pictures' colors. The driver will supply deferred images one at a time after your JSON; do not call tools yourself.`;
    const anchor = addMessage(chat.id, 'user', request);
    const calls = names.map((name, index) => ({ id: `view-${index}`, type: 'function', function: { name: 'view_image', arguments: JSON.stringify({ path: name }) } }));
    addMessage(chat.id, 'assistant', '', { toolCalls: JSON.stringify(calls) });
    const context = { conversationId: chat.id, workspace, endpoint: 'live', model, signal };
    const saved = [];
    phase = 'actual-view-image-tools'; persist();
    for (const call of calls) {
      const result = await executeTool(call.function.name, JSON.parse(call.function.arguments), context);
      assert.equal(result.result.error, undefined); assert.equal(result.images.length, 1);
      const row = addMessage(chat.id, 'tool', JSON.stringify(result.result), { name: call.function.name, toolCallId: call.id, state: 'done' });
      addAttachment(row.id, result.images[0]); saved.push(listAttachments([row.id])[0]);
    }
    proof.images = saved.map((file, index) => ({ name: names[index], attachmentId: file.id, dataSha256: createHash('sha256').update(file.data).digest('hex'), estimatedTokens: imageTokens(file.data) }));
    assert.ok(proof.images.every(image => image.estimatedTokens === 2162));
    const cfg = { endpoint, model, ...capacity, contextTokens: 32768, enableThinking: false, reasoningChoice: 'off', temperature: 0,
      maxTokens: 16384, outputReserve: 16384, skipAuxiliaryReduction: true,
      agentMemory: 'Synthetic retained workspace fact. '.repeat(300), runContext: { anchor: anchor.id, block: 'Current task and permission facts. '.repeat(274) } };
    const catalog = availableTools(); proof.catalogTools = catalog.length;
    const imageIndex = new Map(saved.map((file, index) => [file.data, index]));
    const seen = new Set(); let requestIndex = 0;
    const modelStep = async () => {
      assert.ok(proof.modelRequests < 10, 'Bounded live request count.');
      requestIndex++;
      const reserve = requiredInputReserve(chat.id, requestIndex, { ...cfg, maxTokens: 16384 }, workspace);
      cfg.maxTokens = Math.max(128, Math.min(4096, 32768 - reserve));
      const prepared = await prepareMessages(chat.id, requestIndex, cfg, workspace, signal);
      const parts = prepared.messages.flatMap(message => Array.isArray(message.content) ? message.content : []);
      const pixels = parts.filter(part => part.type === 'image_url');
      const visible = new Set(pixels.map(part => imageIndex.get(part.image_url.url)));
      assert.ok(!visible.has(undefined), 'Every supplied image is one of the exact full-quality tool views.');
      for (const index of visible) seen.add(index);
      assert.ok(prepared.estimatedTokens + cfg.maxTokens + 1024 <= 32768);
      const deferred = parts.filter(part => part.type === 'text' && part.text.includes('Pixels NOT supplied'));
      if (requestIndex === 1) {
        assert.ok(deferred.length > 0 && pixels.length > 0, 'The actual eight-image batch exercises paging.');
        const group = prepared.messages.findIndex(message => message.tool_calls?.length === 8);
        assert.deepEqual(prepared.messages[group].tool_calls, calls);
        assert.deepEqual(prepared.messages.slice(group + 1, group + 9).map(message => message.tool_call_id), calls.map(call => call.id));
        assert.ok(prepared.messages.some(message => message.content === request), 'Current request remains unchanged.');
        const repeated = await prepareMessages(chat.id, requestIndex + 1, cfg, workspace, signal);
        assert.deepEqual(repeated.messages, prepared.messages); assert.equal(repeated.shape.compacted, false);
        proof.firstProjection = { inline: [...visible].map(index => names[index]), deferred: names.filter((_, index) => !visible.has(index)),
          explicitUnseenMarkers: deferred.length, unchangedUserRequest: true, allEightCallResultPairs: true, repeatedPrefixStable: true };
      }
      phase = `actual-model-${requestIndex}`;
      const evidence = { request: requestIndex, inputReserve: reserve, estimatedInput: prepared.estimatedTokens, outputAllowance: cfg.maxTokens,
        inlineImages: pixels.length, explicitDeferredMarkers: deferred.length, knownVisualNames: [...seen].map(index => names[index]), shape: prepared.shape };
      proof.requests.push(evidence); proof.modelRequests++; persist();
      console.log(JSON.stringify({ phase, estimatedInput: evidence.estimatedInput, inlineImages: pixels.length, outputAllowance: cfg.maxTokens }));
      const response = await streamTurn(prepared.messages, cfg, { tools: catalog, signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]), onDelta() {}, onThinking() {} });
      Object.assign(evidence, { servedModel: response.servedModel, promptTokens: response.promptTokens, completionTokens: response.completionTokens,
        finishReason: response.finishReason, answer: response.content, toolCalls: response.toolCalls.length }); persist();
      assert.equal(response.toolCalls.length, 0, 'The diagnostic requests JSON, not autonomous new actions.');
      assert.notEqual(response.finishReason, 'length');
      const answer = JSON.parse(response.content.match(/\{[\s\S]*\}/)?.[0] || 'null');
      assert.ok(Array.isArray(answer?.observed) && Array.isArray(answer?.unseen));
      const actual = answer.observed.map(item => ({ name: item.name, color: String(item.color).trim().toLowerCase() })).sort((a, b) => a.name.localeCompare(b.name));
      const expected = [...seen].map(index => ({ name: names[index], color: palette[index][0] })).sort((a, b) => a.name.localeCompare(b.name));
      assert.deepEqual(actual, expected, 'Actual model must identify supplied pixels and never claim unseen image colors.');
      assert.deepEqual([...answer.unseen].sort(), names.filter((_, index) => !seen.has(index)).sort());
      addMessage(chat.id, 'assistant', response.content);
      evidence.visualAnswerVerified = true; persist();
    };
    await modelStep();
    const missing = names.map((_, index) => index).filter(index => !seen.has(index));
    proof.actualRecalls = [];
    for (const index of missing) {
      phase = `actual-obs-recall-${index}`; persist();
      const call = { id: `recall-${index}`, type: 'function', function: { name: 'obs_recall', arguments: JSON.stringify({ handle: saved[index].id }) } };
      addMessage(chat.id, 'assistant', '', { toolCalls: JSON.stringify([call]) });
      const result = await executeTool('obs_recall', { handle: saved[index].id }, context);
      assert.equal(result.result.error, undefined); assert.equal(result.result.attachment_id, saved[index].id); assert.equal(result.images.length, 1);
      const decoded = await sharp(Buffer.from(result.images[0].data.split(',')[1], 'base64')).raw().toBuffer({ resolveWithObject: true });
      assert.deepEqual([decoded.info.width, decoded.info.height], [1536, 1024], 'Recall retains full normalized dimensions.');
      const rgb = palette[index][1].slice(1).match(/../g).map(hex => parseInt(hex, 16));
      assert.ok(rgb.every((value, channel) => Math.abs(value - decoded.data[channel]) < 12), 'The recalled pixels are the genuine original color.');
      imageIndex.set(result.images[0].data, index);
      const row = addMessage(chat.id, 'tool', JSON.stringify(result.result), { name: 'obs_recall', toolCallId: call.id, state: 'done' });
      const attachmentId = addAttachment(row.id, result.images[0]); assert.equal(typeof attachmentId, 'string'); assert.notEqual(attachmentId, saved[index].id);
      proof.actualRecalls.push({ sourceId: saved[index].id, newAttachmentId: attachmentId, name: names[index], dimensions: [1536, 1024],
        genuinePixelColorVerified: true, sameEncodedBytes: result.images[0].data === saved[index].data });
      await modelStep();
    }
    assert.equal(seen.size, 8);
    addMessage(chat.id, 'user', 'All supplied pictures have now been inspected. Give the final JSON with all eight observed names and colors and no unseen names, based on those genuine visual observations.');
    await modelStep();
    proof.originalAttachmentsRetained = saved.every(file => listAttachments([file.message_id]).some(current => current.id === file.id && current.data === file.data));
    assert.equal(proof.originalAttachmentsRetained, true);
    proof.historyRows = listMessages(chat.id).length; proof.pass = true;
    console.log(JSON.stringify({ pass: true, modelRequests: proof.modelRequests, inspectedImages: seen.size, actualRecalls: proof.actualRecalls.length, proof: join(output, 'proof.json') }));
  } catch (error) {
    proof.error = String(error?.stack || error).slice(0, 4000); proof.phase = phase;
    console.error(JSON.stringify({ pass: false, phase, error: String(error), proof: join(output, 'proof.json') })); process.exitCode = 1;
  } finally { proof.ended = new Date().toISOString(); persist(); closeDb(); }
}
