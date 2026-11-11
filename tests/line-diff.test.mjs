import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineDiff } from '../lib/platform/lineDiff.ts';

const original = diff => diff.lines.filter(line => line.kind !== 'added').map(line => line.text).join('\n');
const revised = diff => diff.lines.filter(line => line.kind !== 'removed').map(line => line.text).join('\n');
test('line diff reconstructs both versions with inserts, deletions and repeated lines', () => {
  for (const [before, after] of [['a\nb\nc\n', 'a\nnew\nc\n'], ['', 'hello\n'], ['hello\n', ''], ['a\na\nb', 'b\na\na'], ['one\ntwo', 'two\none'], ['<script>bad()</script>', '<img onerror=bad()>']]) {
    const diff = lineDiff(before, after);
    assert.equal(original(diff), before); assert.equal(revised(diff), after);
    assert.deepEqual(diff.lines.filter(line => line.before !== null).map(line => line.before), Array.from({ length: before ? before.split('\n').length : 0 }, (_, i) => i + 1));
    assert.deepEqual(diff.lines.filter(line => line.after !== null).map(line => line.after), Array.from({ length: after ? after.split('\n').length : 0 }, (_, i) => i + 1));
  }
});
test('line-ending-only changes are explicit, not shown as unchanged bytes', () => {
  const diff = lineDiff('a\r\nb\r\n', 'a\nb\n');
  assert.equal(diff.lineEndingsChanged, true); assert.equal(diff.added, 0); assert.equal(diff.removed, 0);
  assert.equal(lineDiff('a\n', 'a').removed, 1);
});
test('large replacements use a bounded accurate fallback and excessive line counts are refused', () => {
  const before = Array.from({ length: 1200 }, (_, i) => `old-${i}`).join('\n');
  const after = Array.from({ length: 1200 }, (_, i) => `new-${i}`).join('\n');
  const diff = lineDiff(before, after);
  assert.equal(diff.simplified, true); assert.equal(original(diff), before); assert.equal(revised(diff), after);
  const huge = lineDiff('x\n'.repeat(13000), 'small');
  assert.equal(huge.tooLarge, true); assert.equal(huge.lines.length, 0);
});
