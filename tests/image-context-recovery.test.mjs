import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import sharp from 'sharp';
import { addAttachment, addMessage, closeDb, createConversation, getAgentState, insertRun, listMessages } from '../lib/storage/db.ts';
import { prepareMessages } from '../lib/prompt/assembly.ts';
import { resolveEndpoint } from '../lib/models/provider.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { RunProgress } from '../lib/agent/runProgress.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  closeDb(); for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

test('actual context pruning permits one neutral pixel reacquisition per image, shared by view_image and attachment recall', async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_MCP_SERVERS: '' });
  const chat = createConversation('Restore image decisions');
  const context = { conversationId: chat.id, workspace: temp.path, runId: 'image-restoration', endpoint: 'test', model: 'fixture' };
  insertRun({ id: context.runId, conversation_id: chat.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'fixture', started: Date.now() });
  addMessage(chat.id, 'user', 'Choose images for the product cards and edit the page.', { runId: context.runId });
  const tracker = new RunProgress(); let serial = 0;
  const record = (name, args, outcome) => {
    const id = `image-call-${++serial}`;
    addMessage(chat.id, 'assistant', '', { runId: context.runId, toolCalls: JSON.stringify([{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }]) });
    const row = addMessage(chat.id, 'tool', JSON.stringify(outcome.result), { name, toolCallId: id, runId: context.runId, state: 'done' });
    const attachments = (outcome.images || []).map(image => addAttachment(row.id, image));
    return { row, attachments };
  };
  const originals = [];
  for (const [index, color] of ['#663311', '#335577'].entries()) {
    const path = `product-${index}.png`;
    await sharp({ create: { width: 1536, height: 1024, channels: 3, background: color } }).png().toFile(join(temp.path, path));
    const outcome = await executeTool('view_image', { path }, context);
    assert.equal(outcome.result.contextRecovery, undefined);
    const saved = record('view_image', { path }, outcome);
    originals.push({ ...saved, path, outcome });
    assert.equal(tracker.observe('view_image', { path }, outcome.result, 'done').fresh, true);
  }
  const cfg = { endpoint: resolveEndpoint('test'), model: 'fixture', contextTokens: 32768, maxTokens: 4096, outputReserve: 16384,
    skipAuxiliaryReduction: true, enableThinking: false, temperature: 0 };
  const prune = async request => {
    for (let n = 0; n < 12; n++) addMessage(chat.id, 'assistant', `Earlier decision ${request}-${n}. ` + 'Historical context without the original pixels. '.repeat(800), { runId: context.runId });
    record('list_files', {}, { result: { entries: [] } });
    // Both original frames are now older than the current two-exchange working
    // horizon; unrelated prose alone cannot evict a still-current observation.
    record('list_files', {}, { result: { entries: [] } });
    return prepareMessages(chat.id, request, cfg, temp.path);
  };
  const compacted = await prune(1);
  assert.ok(originals.every(image => compacted.omittedIds.includes(image.row.id)), 'Real model-context preparation omitted both original image results');
  tracker.observe('list_files', {}, { entries: [] }, 'done');
  for (let n = 0; n < 4; n++) tracker.observe('list_files', {}, { entries: [] }, 'done');
  tracker.correctionDelivered();
  const revision = tracker.revision();
  const restored = await executeTool('view_image', { path: originals[0].path }, context);
  assert.equal(restored.result.contextRecovery.reason, 'omitted');
  const first = tracker.observe('view_image', {}, restored.result, 'done');
  assert.equal(first.restored, true); assert.equal(first.stalled, 4); assert.equal(first.fresh, false);
  const savedRestore = record('view_image', { path: originals[0].path }, restored);
  const visible = await prepareMessages(chat.id, 2, cfg, temp.path);
  assert.ok(visible.messages.flatMap(message => Array.isArray(message.content) ? message.content : []).some(part => part.type === 'image_url' && part.image_url.url === restored.images[0].data));
  const sameVisible = await executeTool('obs_recall', { handle: originals[0].attachments[0] }, context);
  assert.equal(sameVisible.result.sourceSha256, originals[0].outcome.result.sha256, 'Re-encoded attachment bytes retain their original image identity');
  assert.equal(sameVisible.result.contextRecovery, undefined, 'An omitted old frame cannot grant recovery while an equivalent current frame remains visible');
  assert.equal(tracker.observe('obs_recall', {}, sameVisible.result, 'done').stalled, 5);
  const second = await executeTool('obs_recall', { handle: originals[1].attachments[0] }, context);
  assert.equal(second.result.contextRecovery.reason, 'omitted');
  const secondMeasured = tracker.observe('obs_recall', {}, second.result, 'done');
  assert.equal(secondMeasured.restored, true); assert.equal(secondMeasured.stalled, 5); assert.equal(secondMeasured.fresh, false);
  record('obs_recall', { handle: originals[1].attachments[0] }, second);
  const prunedAgain = await prune(3);
  assert.ok(prunedAgain.omittedIds.includes(savedRestore.row.id));
  const repeat = await executeTool('view_image', { path: `./${originals[0].path}` }, context);
  assert.equal(repeat.result.contextRecovery.reason, 'omitted');
  const repeated = tracker.observe('view_image', {}, repeat.result, 'done');
  assert.equal(repeated.restored, undefined); assert.equal(repeated.stalled, 6, 'A new compaction and a path alias cannot renew the same image allowance');
  assert.equal(tracker.revision(), revision, 'Pixel restoration does not renew actual-progress or transport recovery episodes');
  assert.equal(tracker.observe('list_files', {}, { entries: [] }, 'done').stop, true, 'Ordinary no-op directory inspection still reaches the bounded stop');
  assert.ok(originals.every(image => listMessages(chat.id).some(row => row.id === image.row.id)), 'The durable image evidence is retained');
  assert.ok(getAgentState(chat.id).omittedIds.length > 0);
});
