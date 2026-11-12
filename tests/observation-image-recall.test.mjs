import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import sharp from 'sharp';
import { addAttachment, addMessage, addObservation, closeDb, createConversation, listAttachments } from '../lib/storage/db.ts';
import { recallImage } from '../lib/prompt/observations.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function fixture() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent') });
  const chat = createConversation('Recover saved image evidence');
  return { chat, context: { conversationId: chat.id, workspace: temp.path, endpoint: 'test', model: 'fixture' } };
}
async function storedImage(chat, tool = 'view_image') {
  const bytes = await sharp({ create: { width: 96, height: 64, channels: 3, background: '#2a579e' } }).webp().toBuffer();
  const row = addMessage(chat, 'tool', '{}', { name: tool, state: 'done' });
  addAttachment(row.id, { name: 'saved-image.png', kind: 'image', mime: 'image/webp', text: '', data: `data:image/webp;base64,${bytes.toString('base64')}` });
  return listAttachments([row.id])[0];
}

test('an image attachment id recalls genuine saved pixels, not an unknown text handle or a current frame', async () => {
  const { chat, context } = fixture(), attachment = await storedImage(chat.id);
  const result = await executeTool('obs_recall', { handle: attachment.id }, context);
  assert.equal(result.result.attachment_id, attachment.id);
  assert.equal(result.result.historical, true); assert.equal(result.result.sourceTool, 'view_image');
  assert.match(result.result.evidence, /not a current view or permission/);
  assert.equal(result.images.length, 1);
  assert.ok(!JSON.stringify(result.result).includes('base64'), 'binary data belongs only to the image envelope');
  const bytes = Buffer.from(result.images[0].data.split(',')[1], 'base64');
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [96, 64]);
  assert.ok(Math.abs(data[0] - 42) < 8 && Math.abs(data[1] - 87) < 8 && Math.abs(data[2] - 158) < 8);
});

test('a packed screen archive resolves only its own conversation and remains historical', async () => {
  const { chat, context } = fixture(), attachment = await storedImage(chat.id, 'view_shared_screen');
  const content = JSON.stringify({ kind: 'tool_image_frame', attachment_id: attachment.id });
  addObservation({ handle: 'frame_fixture', conversation_id: chat.id, tool: 'tool_image_frame', content, bytes: Buffer.byteLength(content), first_request: 1 });
  const result = await executeTool('obs_recall', { handle: 'frame_fixture' }, context);
  assert.equal(result.result.sourceTool, 'view_shared_screen');
  assert.equal(result.result.historical, true); assert.equal(result.result.frame_id, undefined);
  assert.equal(result.images.length, 1);
  const other = createConversation('Other chat');
  assert.equal(recallImage(attachment.id, other.id), null);
  assert.equal(recallImage('frame_fixture', other.id), null);
  const denied = await executeTool('obs_recall', { handle: attachment.id }, { ...context, conversationId: other.id });
  assert.match(denied.result.error, /Unknown handle/); assert.equal(denied.images, undefined);
  assert.ok(!JSON.stringify(denied).includes(attachment.name));
});

test('an archive cannot redirect image recall into another conversation', async () => {
  const { chat } = fixture(), other = createConversation('Foreign image'), attachment = await storedImage(other.id);
  const content = JSON.stringify({ attachment_id: attachment.id });
  addObservation({ handle: 'frame_foreign_reference', conversation_id: chat.id, tool: 'tool_image_frame', content, bytes: Buffer.byteLength(content), first_request: 1 });
  assert.equal(recallImage('frame_foreign_reference', chat.id), null);
});
