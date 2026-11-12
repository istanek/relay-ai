import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import sharp from 'sharp';
import { addAttachment, addMessage, closeDb, createConversation, getAgentState, listAttachments, listMessages } from '../lib/storage/db.ts';
import { imageTokens, prepareMessages, requiredInputReserve } from '../lib/prompt/assembly.ts';
import { CONTEXT_MARGIN_TOKENS as MARGIN } from '../lib/harness/tokenBudget.ts';
import { recallImage } from '../lib/prompt/observations.ts';
import { resolveEndpoint } from '../lib/models/provider.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

/** Head memory padding: with it, eight 1536x1024 images cannot all fit a 32k window, six can. */
const MEMORY_REPEAT = 650;
const original = { ...process.env }, cleanups = [];
afterEach(() => { closeDb(); for (const cleanup of cleanups.splice(0).reverse()) cleanup(); for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); });

async function batch(count, echo = false) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_MCP_SERVERS: '' });
  const chat = createConversation('Bounded image evidence batch');
  const request = 'Inspect all saved reference pictures. Use their actual pixels before comparing them.';
  const anchor = addMessage(chat.id, 'user', request);
  if (echo) addMessage(chat.id, 'assistant', 'Preparing to inspect the reference pictures.', { reasoning: 'Earlier synthetic reasoning about the picture task. '.repeat(120) });
  const calls = Array.from({ length: count }, (_, index) => ({ id: `image-${index}`, type: 'function', function: { name: 'view_image', arguments: JSON.stringify({ path: `reference-${index}.png` }) } }));
  addMessage(chat.id, 'assistant', '', { toolCalls: JSON.stringify(calls), ...(echo ? { reasoning: 'Current synthetic visual inspection reasoning. '.repeat(30) } : {}) });
  const images = [];
  for (const [index, call] of calls.entries()) {
    const bytes = await sharp({ create: { width: 1536, height: 1024, channels: 3, background: { r: 30 + index * 20, g: 75, b: 140 } } }).webp().toBuffer();
    const data = `data:image/webp;base64,${bytes.toString('base64')}`;
    const result = addMessage(chat.id, 'tool', JSON.stringify({ path: `reference-${index}.png`, evidence: 'Pixels attached separately.' }), { toolCallId: call.id, name: 'view_image', state: 'done' });
    const attachment = addAttachment(result.id, { name: `reference-${index}.png`, mime: 'image/webp', kind: 'image', text: '', data, note: '1536 × 1024' });
    images.push({ data, attachment });
  }
  return { root: temp.path, chat, request, anchor, calls, images };
}

for (const [count, echo] of [[6, false], [8, false], [8, true]]) test(`${count} full-quality tool images can make progress under a 32k context${echo ? ' with reasoning echo' : ''}`, async () => {
  const f = await batch(count, echo);
  if (echo) process.env.SPARK_REASONING_ECHO = 'run';
  const cfg = { endpoint: resolveEndpoint('test'), model: 'fixture', maxTokens: 16384, outputReserve: 16384, contextTokens: 32768, temperature: 0, enableThinking: echo, ...(echo ? { pastReasoning: 'run' } : {}),
    agentMemory: 'Synthetic retained workspace fact. '.repeat(MEMORY_REPEAT), runContext: { anchor: f.anchor.id, block: 'Current task and permission facts. '.repeat(274) } };
  const reserve = requiredInputReserve(f.chat.id, 1, cfg, f.root);
  cfg.maxTokens = Math.max(128, Math.min(4096, cfg.maxTokens, 32768 - reserve));
  const rows = listMessages(f.chat.id), originals = listAttachments(rows.map(row => row.id));
  const prepared = await prepareMessages(f.chat.id, 1, cfg, f.root);
  if (echo) assert.ok(prepared.messages.some(message => message.reasoning_content), 'The echoed reasoning rerender must be exercised');
  assert.ok(prepared.estimatedTokens + cfg.maxTokens + MARGIN <= 32768);
  const group = prepared.messages.findIndex(message => message.tool_calls?.length === count);
  assert.deepEqual(prepared.messages[group].tool_calls, f.calls);
  assert.deepEqual(prepared.messages.slice(group + 1, group + 1 + count).map(message => message.tool_call_id), f.calls.map(call => call.id));
  assert.ok(prepared.messages.some(message => message.role === 'user' && message.content === f.request));
  const parts = prepared.messages.flatMap(message => Array.isArray(message.content) ? message.content : []);
  const pixels = parts.filter(part => part.type === 'image_url');
  assert.ok(pixels.length > 0, 'At least one current picture remains visible');
  assert.ok(pixels.every(part => f.images.some(image => image.data === part.image_url.url)), 'Retained model views must not lose quality');
  assert.equal(imageTokens(f.images[0].data), 2162);
  const deferred = parts.filter(part => part.type === 'text' && part.text.includes('Pixels NOT supplied'));
  assert.equal(pixels.length + deferred.length, count, 'Every current picture is supplied or explicitly deferred');
  if (count === 6) assert.equal(pixels.length, count, 'A fitting group is not paged merely to enlarge its output reserve');
  else assert.ok(deferred.length > 0, 'The impossible batch is paged instead of failing');
  for (const part of deferred) {
    const id = /attachment_id: ([^)]+)\)/.exec(part.text)[1];
    assert.match(part.text, /metadata is not visual evidence/);
    assert.match(part.text, /obs_recall.*one image at a time/);
    const image = recallImage(id, f.chat.id); assert.ok(image);
    assert.ok(f.images.some(original => original.data === image.data), 'Deferred original pixels remain recoverable');
  }
  const repeated = await prepareMessages(f.chat.id, 2, cfg, f.root);
  assert.deepEqual(repeated.messages, prepared.messages, 'Stored paging does not rewrite the prefix on every request');
  assert.equal(repeated.shape.compacted, false);
  assert.deepEqual(listMessages(f.chat.id), rows); assert.deepEqual(listAttachments(rows.map(row => row.id)), originals);
  if (deferred.length) {
    const id = /attachment_id: ([^)]+)\)/.exec(deferred[0].text)[1], recalled = recallImage(id, f.chat.id);
    const call = { id: 'recall-current', type: 'function', function: { name: 'obs_recall', arguments: JSON.stringify({ handle: id }) } };
    addMessage(f.chat.id, 'assistant', '', { toolCalls: JSON.stringify([call]) });
    const row = addMessage(f.chat.id, 'tool', JSON.stringify({ attachment_id: id, historical: true }), { toolCallId: call.id, name: 'obs_recall', state: 'done' });
    addAttachment(row.id, recalled);
    const next = await prepareMessages(f.chat.id, 3, cfg, f.root);
    const group = next.messages.findIndex(message => message.tool_calls?.[0]?.id === call.id);
    assert.ok(next.messages[group + 2].content.some(part => part.type === 'image_url' && part.image_url.url === recalled.data), 'A newly recalled image is not hidden by the original paging marker');
  }
});

test('paging never drops the current user image attachments to fit a tool batch', async () => {
  const f = await batch(8), chat = createConversation('Current user images');
  const request = addMessage(chat.id, 'user', 'Compare these exact eight user attachments.');
  for (const [index, image] of f.images.entries()) addAttachment(request.id, { name: `user-${index}.webp`, mime: 'image/webp', kind: 'image', text: '', data: image.data });
  const cfg = { endpoint: resolveEndpoint('test'), model: 'fixture', maxTokens: 128, contextTokens: 32768, temperature: 0, enableThinking: false,
    // Mandatory instructions belong to identity: historical agentMemory can now be deferred instead of dropping user input.
    agentIdentity: 'Required context. '.repeat(1600), runContext: { anchor: request.id, block: 'Current task and permission facts. '.repeat(274) } };
  const state = getAgentState(chat.id), originals = listAttachments([request.id]);
  await assert.rejects(prepareMessages(chat.id, 1, cfg, f.root), /current message and latest tool result exceed/);
  assert.deepEqual(getAgentState(chat.id), state); assert.deepEqual(listAttachments([request.id]), originals);
});

test('a larger context window restores all original pixels from a paged current batch', async () => {
  const f = await batch(8);
  const cfg = { endpoint: resolveEndpoint('test'), model: 'fixture', maxTokens: 128, outputReserve: 16384, contextTokens: 32768,
    temperature: 0, enableThinking: false, agentMemory: 'Synthetic retained workspace fact. '.repeat(MEMORY_REPEAT),
    runContext: { anchor: f.anchor.id, block: 'Current task and permission facts. '.repeat(274) } };
  const first = await prepareMessages(f.chat.id, 1, cfg, f.root);
  assert.ok(JSON.stringify(first.messages).includes('Pixels NOT supplied'));
  const restored = await prepareMessages(f.chat.id, 2, { ...cfg, contextTokens: 131072, maxTokens: 4096, restoreHistory: true }, f.root);
  const pixels = restored.messages.flatMap(message => Array.isArray(message.content) ? message.content : []).filter(part => part.type === 'image_url');
  assert.equal(pixels.length, 8);
  assert.ok(pixels.every((part, index) => part.image_url.url === f.images[index].data));
  assert.equal(JSON.stringify(restored.messages).includes('Pixels NOT supplied'), false);
});
