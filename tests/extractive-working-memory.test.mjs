import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, createConversation, getAgentState, listMessages, closeDb } from '../lib/storage/db.ts';
import { estimateTokens, prepareMessages, requiredInputReserve } from '../lib/prompt/assembly.ts';
import { resolveEndpoint } from '../lib/models/provider.ts';
import { asCodingWorker } from '../lib/team/workerPolicy.ts';
import { executeTool } from '../lib/tools/tools.ts';

const original = { ...process.env };
let temp;
afterEach(() => {
  closeDb(); temp?.cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

test('older multi-feature working notes remain discoverable after newer brief notes fill extractive memory', async () => {
  temp = tempWorkspace();
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_LOG_DIR: join(temp.path, 'logs') });
  await asCodingWorker(async () => {
    const conversation = createConversation('Review findings across many pages');
    addMessage(conversation.id, 'user', 'Review the current source. Distinguish source findings from measured browser behavior.');
    const findings = 'Source evidence continues at the same SHA. Recording the browse/detail findings before reading further.\n\n'
      + '**Lines 781–925 findings:**\n'
      + '- **Combined search/filter/count:** query and category are combined; this is source inspection, not a browser test.\n'
      + '- **Sort uses `parseInt` on price text** — safe for whole-dollar prices; a fractional-price problem is latent, not a current defect.\n'
      + '- **Sort re-appends all cards to `#grid`** including hidden ones; source order persists, but behavior is not measured.\n'
      + '- **Reset** restores browse preferences without clearing the cart.\n'
      + '- **Detail dialog:** cap and opener restoration are present; focus behavior still needs a browser check.\n'
      + '- **Duplicate `loadJSON`/`saveJSON`:** redundant, not broken.\n'
      + 'Continue to the next source section; do not treat these notes as final acceptance.';
    const originalNote = addMessage(conversation.id, 'assistant', findings, { reasoning: 'PRIVATE_REVIEW_REASONING_MUST_STAY_OUT' });
    const cfg = { endpoint: resolveEndpoint('test'), model: 'fixture', contextTokens: 32768, maxTokens: 16384, outputReserve: 16384, temperature: 0, enableThinking: false, skipAuxiliaryReduction: true };
    for (let i = 1; i <= 90; i++) {
      if (i % 3 === 0) addMessage(conversation.id, 'assistant', i % 6 === 0
        ? `Recorded source section ${i}.\n- **Section ${i} findings:** ${'The code is present; behavior remains unverified. '.repeat(20)}\nNext, inspect the adjacent source section.`
        : `Now checking the helper for source section ${i}; this is not a final verdict.`);
      const call = { id: `review-read-${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'review.html', start_line: i * 20, max_lines: 20 }) } };
      addMessage(conversation.id, 'assistant', '', { toolCalls: JSON.stringify([call]) });
      addMessage(conversation.id, 'tool', JSON.stringify({ path: 'review.html', text: `Source section ${i}\n` + 'function unchanged() { return "raw source, not a review finding"; }\n'.repeat(80) }), { toolCallId: call.id, name: 'read_file', detail: `review.html section ${i}; read only` });
      const reserve = requiredInputReserve(conversation.id, i, cfg, temp.path);
      const maxTokens = Math.max(128, Math.min(cfg.maxTokens, cfg.contextTokens - reserve));
      const prepared = await prepareMessages(conversation.id, i, { ...cfg, maxTokens }, temp.path);
      assert.ok(estimateTokens(prepared.messages) + maxTokens <= cfg.contextTokens);
    }
    const state = getAgentState(conversation.id);
    assert.ok(state.omittedIds.includes(originalNote.id));
    assert.ok(state.memory.includes(originalNote.id), 'Older working-note ID must remain discoverable, not just the newest notes');
    for (const cue of ['Combined search/filter/count:', 'Sort uses `parseInt` on price text', 'Sort re-appends all cards to `#grid`', 'Reset', 'Detail dialog:', 'Duplicate `loadJSON`/`saveJSON`:']) assert.ok(state.memory.includes(cue), `Missing exact retrieval cue: ${cue}`);
    assert.match(state.memory, /index only; not verdicts/i);
    assert.match(state.memory, /recall originals.*qualifiers/i);
    const indexed = /([0-9]+)\/([0-9]+) older notes/.exec(state.memory);
    assert.ok(indexed && Number(indexed[1]) < Number(indexed[2]), 'A partial bounded index must disclose its exact row count');
    assert.match(state.memory, /absent cues do not mean unreviewed/);
    assert.match(state.memory, /behavior remains unverified/);
    assert.match(state.memory, /tool read_file.*read only/);
    assert.doesNotMatch(state.memory, /PRIVATE_REVIEW_REASONING|Previous memory:|Newly omitted messages:/);
    assert.ok(Buffer.byteLength(state.memory) <= 4400);
    assert.equal(listMessages(conversation.id).find(row => row.id === originalNote.id).content, findings, 'Exact qualified findings remain in the original record');
    const recalled = await executeTool('history_recall', { query: originalNote.id }, { conversationId: conversation.id, workspace: temp.path });
    assert.match(recalled.result.text, /latent, not a current defect/);
    assert.match(recalled.result.text, /redundant, not broken/);
    assert.match(recalled.result.text, /focus behavior still needs a browser check/);
    assert.doesNotMatch(recalled.result.text, /PRIVATE_REVIEW_REASONING/);
  });
});

test('repeated fallback compaction preserves later ordinary findings without recursively excerpting previous summaries', async () => {
  temp = tempWorkspace();
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_LOG_DIR: join(temp.path, 'logs') });
  await asCodingWorker(async () => {
    const conversation = createConversation('Extractive working notes');
    addMessage(conversation.id, 'user', 'Repair the cart. Keep its existing behavior and verification criteria.');
    const note = addMessage(conversation.id, 'assistant', 'Recorded finding: cart.js lines 40-55 synchronously replaces the focused quantity input. Defer rendering until the change event finishes; this is still unfixed.', { reasoning: 'PRIVATE_REASONING_MUST_NOT_ENTER_MEMORY' });
    const cfg = { endpoint: resolveEndpoint('test'), model: 'fixture', contextTokens: 32768, maxTokens: 16384, outputReserve: 16384, temperature: 0, enableThinking: false, skipAuxiliaryReduction: true };
    let steps = 0, laterNote;
    for (let i = 1; i <= 60; i++) {
      if (i === 30) laterNote = addMessage(conversation.id, 'assistant', 'Second recorded finding: import.js accepts an object instead of an orders array. Validate Array.isArray before committing restored preferences. This is still unfixed.');
      const call = { id: `read-${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'cart.js', start_line: i * 20, max_lines: 20 }) } };
      addMessage(conversation.id, 'assistant', '', { toolCalls: JSON.stringify([call]) });
      addMessage(conversation.id, 'tool', JSON.stringify({ path: 'cart.js', text: `Source section ${i}\n` + 'function unchanged() { return "source text, not working memory"; }\n'.repeat(80) }), { toolCallId: call.id, name: 'read_file', detail: `cart.js section ${i} read; no mutation` });
      const reserve = requiredInputReserve(conversation.id, i, cfg, temp.path);
      const maxTokens = Math.max(128, Math.min(cfg.maxTokens, cfg.contextTokens - reserve));
      const prepared = await prepareMessages(conversation.id, i, { ...cfg, maxTokens }, temp.path);
      assert.ok(estimateTokens(prepared.messages) + maxTokens <= cfg.contextTokens, 'Working notes must fit without borrowing the output window');
      if (prepared.shape.compacted) steps++;
    }
    const state = getAgentState(conversation.id);
    assert.ok(steps >= 3 && state.omittedIds.includes(note.id) && state.omittedIds.includes(laterNote.id));
    assert.match(state.memory, /Defer rendering until the change event finishes/);
    assert.match(state.memory, /Validate Array.isArray before committing restored preferences/);
    assert.match(state.memory, /still unfixed/);
    assert.ok(state.memory.includes(note.id) && state.memory.includes(laterNote.id), 'Both findings keep original recallable message IDs');
    assert.doesNotMatch(state.memory, /Previous memory:|Newly omitted messages:|PRIVATE_REASONING_MUST_NOT_ENTER_MEMORY/);
    assert.match(state.memory, /statements are not verified conclusions/);
    assert.match(state.memory, /tool read_file.*no mutation/);
    assert.ok(Buffer.byteLength(state.memory) <= 4400);
  });
});
