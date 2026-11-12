import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { listWorkspacePage } from '../lib/tools/workspaceListing.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { closeDb, createConversation } from '../lib/storage/db.ts';
import { tempWorkspace } from './helpers.mjs';

const cleanups = [];
afterEach(() => { closeDb(); for (const clean of cleanups.splice(0).reverse()) clean(); });
function temp() { const t = tempWorkspace(); cleanups.push(() => t.cleanup()); return t.path; }
function populate(root, count, prefix = '') {
  return Array.from({ length: count }, (_, i) => {
    const path = `${prefix}${String(i).padStart(4, '0')}.txt`;
    writeFileSync(join(root, path), `record ${i}`); return path;
  });
}
async function allPages(root, path = '.', depth = 3) {
  let cursor, pages = 0; const entries = [], cursors = new Set();
  do {
    const page = await listWorkspacePage(path, depth, root, cursor);
    entries.push(...page.entries); pages++;
    assert.equal(page.listed, entries.length);
    assert.equal(page.first_path, entries[0]?.path);
    assert.equal(page.truncated, Boolean(page.next_cursor));
    if (page.next_cursor) { assert.ok(!cursors.has(page.next_cursor)); cursors.add(page.next_cursor); }
    cursor = page.next_cursor;
  } while (cursor);
  return { entries, pages };
}

test('list_files exposes every file beyond 500 through bounded real-tool pages', async () => {
  const root = temp(), expected = populate(root, 1203), chat = createConversation('Listing');
  let cursor; const paths = []; let pages = 0;
  do {
    const { result, detail } = await executeTool('list_files', { path: '.', depth: 1, ...(cursor ? { cursor } : {}) }, { conversationId: chat.id, workspace: root });
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 8000);
    assert.equal(result.truncated, Boolean(result.next_cursor));
    assert.equal(result.returned, result.entries.length);
    assert.equal(result.listed, paths.length + result.entries.length);
    assert.equal(result.first_path, expected[0]);
    if (result.truncated) assert.match(detail, /more available/);
    paths.push(...result.entries.map(entry => entry.path)); pages++;
    cursor = result.next_cursor;
  } while (cursor);
  assert.ok(pages > 2); assert.deepEqual(paths, expected);
});

test('directory boundaries and punctuation preserve traversal order without duplicates or omissions', async () => {
  const root = temp(); mkdirSync(join(root, 'a')); mkdirSync(join(root, 'a', 'sub'));
  const direct = populate(root, 150, 'a-'), children = populate(join(root, 'a'), 120), grandchildren = populate(join(root, 'a', 'sub'), 120);
  mkdirSync(join(root, 'node_modules')); populate(join(root, 'node_modules'), 5);
  const expected = ['a', ...children.map(p => join('a', p)), join('a', 'sub'), ...grandchildren.map(p => join('a', 'sub', p)), ...direct];
  const result = await allPages(root);
  assert.deepEqual(result.entries.map(e => e.path), expected); assert.ok(result.pages > 2);
  assert.deepEqual((await allPages(root, '.', 1)).entries.map(e => e.path), ['a', ...direct]);
  assert.deepEqual((await allPages(root, 'a', 1)).entries.map(e => e.path), [...children.map(p => join('a', p)), join('a', 'sub')]);
});

test('empty and exactly one page have no false continuation', async () => {
  const root = temp(); assert.deepEqual(await listWorkspacePage('.', 1, root), { entries: [], next_cursor: null, truncated: false, returned: 0, listed: 0, first_path: undefined });
  populate(root, 1); const one = await listWorkspacePage('.', 1, root);
  assert.equal(one.entries.length, 1); assert.equal(one.truncated, false);
  assert.equal(one.next_cursor, null);
});

test('old saved cursors keep navigating without inventing missing progress, invalid counters fail', async () => {
  const root = temp(); populate(root, 450);
  const first = await listWorkspacePage('.', 1, root);
  const decoded = JSON.parse(Buffer.from(first.next_cursor, 'base64url').toString());
  const cursor = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const legacy = { scope: decoded.scope, after: decoded.after };
  const continued = await listWorkspacePage('.', 1, root, cursor(legacy));
  assert.equal(continued.listed, undefined);
  assert.equal(continued.first_path, undefined);
  assert.equal(continued.entries[0].path, `${String(first.returned).padStart(4, '0')}.txt`);
  assert.ok(continued.next_cursor);
  for (const returned of [-1, 0, 1.5, null, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(listWorkspacePage('.', 1, root, cursor({ ...decoded, returned })), /Invalid.*cursor/);
  }
  await assert.rejects(listWorkspacePage('.', 1, root, cursor({ ...legacy, first: decoded.first })), /Invalid.*cursor/);
});

test('cursors are scoped to path, depth and workspace; malformed input cannot escape', async () => {
  const root = temp(), other = temp(); populate(root, 200); mkdirSync(join(root, 'sub'));
  const { next_cursor } = await listWorkspacePage('.', 1, root);
  assert.ok(next_cursor);
  await assert.rejects(listWorkspacePage('.', 2, root, next_cursor), /Invalid.*cursor/);
  await assert.rejects(listWorkspacePage('sub', 1, root, next_cursor), /Invalid.*cursor/);
  await assert.rejects(listWorkspacePage('.', 1, other, next_cursor), /Invalid.*cursor/);
  await assert.rejects(listWorkspacePage('.', 1, root, 'not json'), /Invalid.*cursor/);
  const forged = JSON.parse(Buffer.from(next_cursor, 'base64url').toString()); forged.after = ['..'];
  await assert.rejects(listWorkspacePage('.', 1, root, Buffer.from(JSON.stringify(forged)).toString('base64url')), /Invalid.*cursor/);
  await assert.rejects(listWorkspacePage(relative(root, other), 1, root), /outside/);
});

test('listing does not traverse a junction or symlink, and cancellation interrupts traversal', async () => {
  const root = temp(), outside = temp(); populate(root, 220); populate(outside, 1, 'secret');
  symlinkSync(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.ok(!(await allPages(root)).entries.some(e => e.path.includes('escape')));
  await assert.rejects(listWorkspacePage('escape', 3, root), /outside/);
  const controller = new AbortController(), reason = new Error('Stopped listing');
  const pending = listWorkspacePage('.', 3, root, undefined, controller.signal);
  setImmediate(() => controller.abort(reason));
  await assert.rejects(pending, error => error === reason);
  await assert.rejects(listWorkspacePage('.', 3, root, undefined, controller.signal), error => error === reason);
});

test('an explicitly selected workspace may itself be a junction', async () => {
  const actual = temp(), holder = temp(), linked = join(holder, 'linked-root');
  const expected = populate(actual, 220);
  symlinkSync(actual, linked, process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual((await allPages(linked)).entries.map(entry => entry.path), expected);
});
