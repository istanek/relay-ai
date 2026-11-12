import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { projectGoogleObservation } from '../lib/integrations/googleObservation.ts';
import { archiveIfLarge, project, recall } from '../lib/prompt/observations.ts';
import { createConversation, closeDb, markObservationsPacked } from '../lib/storage/db.ts';

afterEach(() => closeDb());
const messages = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, threadId: `t${i}`, subject: 'Important subject '.repeat(60), from: 'sender@example.test', date: '2026-09-22', snippet: 'Preview of this email '.repeat(40), labels: ['CATEGORY_UPDATES'], categories: ['updates'], url: `https://mail.google.com/mail/u/0/#all/t${i}` }));
const search = () => ({ sourceAccount: 'account-1', service: 'gmail', data: { accountId: 'account-1', messages, query: 'after:1790028000 before:1790071200', nextPageToken: 'opaque+/=cursor', hasMore: true, pageComplete: true, searchComplete: false, resultSizeEstimate: 201, resultSizeEstimateIsApproximate: true } });

test('context pressure preserves every Gmail row and cursor instead of broken JSON', () => {
  const conversation = createConversation('Gmail context regression'), content = JSON.stringify(search());
  const stored = archiveIfLarge(conversation.id, 'gmail_search', content, 5);
  assert.ok(stored.handle);
  assert.equal(project(content, stored.handle), content);
  // The view a compaction step sends, and the same view once that step has packed the observation.
  for (const packStep of [false, true]) {
    if (packStep) markObservationsPacked([stored.handle], 9);
    const packed = project(content, stored.handle, packStep ? 'stored' : 'pack'), result = JSON.parse(packed);
    assert.deepEqual(result.data.messages.map(row => row.id), messages.map(row => row.id));
    assert.equal(result.sourceAccount, 'account-1'); assert.equal(result.service, 'gmail');
    assert.equal(result.data.nextPageToken, 'opaque+/=cursor'); assert.equal(result.data.hasMore, true);
    assert.equal(result.data.searchComplete, false); assert.equal(result.data.query, search().data.query);
    assert.equal(result.data.resultSizeEstimateIsApproximate, true);
    assert.equal(result.projection.allReturnedRowsPreserved, true);
    assert.ok(result.data.messages.every(row => row.projectedFields.includes('snippet')));
    assert.ok(Buffer.byteLength(packed) <= 16 * 1024);
  }
  const first = recall(stored.handle, 1, conversation.id);
  const recovered = Array.from({ length: first.pages }, (_, i) => recall(stored.handle, i + 1, conversation.id).text).join('');
  assert.equal(recovered, content);
});

test('body projections preserve links, attachment restrictions and truthful truncation', () => {
  const envelope = search(); envelope.data.messages = messages.slice(0, 3).map(row => ({ ...row, text: 'Detailed body '.repeat(1500), truncated: false, unavailableBody: false, attachments: ['report.pdf'] }));
  envelope.data.truncated = false; envelope.data.attachmentNote = 'Attachments were not fetched.';
  const content = JSON.stringify(envelope);
  const result = JSON.parse(projectGoogleObservation('gmail_read_messages', content, 'obs_1', Buffer.byteLength(content), 4096));
  assert.equal(result.data.truncated, true);
  for (const [i, row] of result.data.messages.entries()) {
    assert.equal(row.id, messages[i].id); assert.equal(row.url, messages[i].url);
    assert.equal(row.truncated, true); assert.equal(row.unavailableBody, false);
    assert.ok(row.projectedFields.includes('text')); assert.deepEqual(row.attachments, ['report.pdf']);
  }
  assert.match(result.data.attachmentNote, /not fetched/);
});

test('projection never invents a Google envelope or alters generic tool handling', () => {
  assert.equal(projectGoogleObservation('fetch_page', JSON.stringify(search()), 'obs_1', 10000, 4096), null);
  assert.equal(projectGoogleObservation('gmail_search', 'broken JSON', 'obs_1', 10000, 4096), null);
  assert.equal(projectGoogleObservation('gmail_search', JSON.stringify({ data: search().data }), 'obs_1', 10000, 4096), null);
});
