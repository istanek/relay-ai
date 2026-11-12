import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { addAttachment, addMessage, closeDb, createConversation } from '../lib/storage/db.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const name = 'shared-screen-1792438526373.jpg';
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent') });
  const conversation = createConversation('Inline screen evidence');
  const context = { conversationId: conversation.id, workspace: temp.path };
  const record = (tool = 'view_shared_screen', chat = conversation.id, workspacePath = '') => {
    const row = addMessage(chat, 'tool', '{}', { name: tool, state: 'done' });
    addAttachment(row.id, { name, kind: 'image', mime: 'image/jpeg', text: '', data: 'data:image/jpeg;base64,fixture', workspace_path: workspacePath });
  };
  return { context, record, root: temp.path };
}

for (const tool of ['view_shared_screen', 'read_chrome_tab', 'control_shared_window']) test(`${tool} inline labels return actionable guidance instead of a local-file retry loop`, async () => {
  const fixture = setup(); fixture.record(tool);
  await assert.rejects(executeTool('view_image', { path: name }, fixture.context), error => {
    assert.match(error.message, /already attached inline.*not a workspace file/);
    assert.match(error.message, /historical evidence; do not retry this path/);
    assert.match(error.message, /view_shared_screen when available/);
    assert.doesNotMatch(error.message, /ENOENT|realpath/);
    return true;
  });
});

test('screen evidence lookup cannot disclose other chats or relabel saved and ordinary image attachments', async () => {
  const fixture = setup();
  const foreign = createConversation('Foreign screen evidence');
  fixture.record('view_shared_screen', foreign.id);
  fixture.record('view_image');
  fixture.record('view_shared_screen', fixture.context.conversationId, 'images/saved.jpg');
  await assert.rejects(executeTool('view_image', { path: name }, fixture.context), error => error.code === 'ENOENT');
  fixture.record();
  await assert.rejects(executeTool('view_image', { path: 'another-missing.jpg' }, fixture.context), error => error.code === 'ENOENT');
});

test('an existing real file wins over an identical inline label and other file failures remain unchanged', async () => {
  const fixture = setup(); fixture.record();
  const bytes = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#5982c4' } }).jpeg().toBuffer();
  writeFileSync(join(fixture.root, name), bytes);
  const result = await executeTool('view_image', { path: name }, fixture.context);
  assert.equal(result.result.width, 30); assert.equal(result.result.height, 20);
  assert.equal(result.images.length, 1);
  writeFileSync(join(fixture.root, name), 'not a valid image');
  await assert.rejects(executeTool('view_image', { path: name }, fixture.context), /could not be decoded safely/);
});
