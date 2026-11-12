import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceReadCoverage, sourceReadPosition } from '../lib/review/sourceReadCoverage.ts';

test('source pages and Unicode fragments only cover exact complete current lines', () => {
  const text = 'before\r\nabcdef😀ghij\r\nafter';
  const content = (startLine, value) => ({ totalLines: 3, startLine, content: value });
  const fragment = (startColumn, endColumn, value) => ({ totalLines: 3, startLine: 2,
    fragment: { line: 2, startColumn, endColumn, totalColumns: 11, text: value } });
  const pieces = [content(1, 'before'), content(3, 'after'), fragment(1, 6, 'abcdef')];
  assert.deepEqual(sourceReadCoverage(pieces, text).ranges, [{ first: 1, last: 1 }, { first: 3, last: 3 }]);
  assert.deepEqual(sourceReadCoverage([...pieces, fragment(8, 11, 'ghij')], text).ranges,
    [{ first: 1, last: 1 }, { first: 3, last: 3 }], 'A gap at the Unicode character remains unread');
  assert.deepEqual(sourceReadCoverage([...pieces, fragment(6, 11, 'f😀ghij')], text).ranges, [{ first: 1, last: 3 }]);
  assert.deepEqual(sourceReadCoverage([...pieces, fragment(7, 11, '?ghij')], text).ranges,
    [{ first: 1, last: 1 }, { first: 3, last: 3 }], 'A matching claimed range does not certify different text');
});

test('metadata, errors, partial lines, wrong counts and out-of-range columns never certify source inspection', () => {
  const text = 'first\nsecond';
  const values = [{ totalLines: 2, startLine: 1 }, { totalLines: 2, startLine: 1, content: 'fir' },
    { totalLines: 2, startLine: 1, content: text, error: 'read failed' }, { totalLines: 3, startLine: 1, content: text },
    { totalLines: 2, startLine: 2, fragment: { line: 2, startColumn: 0, endColumn: 6, totalColumns: 6, text: 'second' } }];
  assert.deepEqual(sourceReadCoverage(values, text), { totalLines: 2, ranges: [] });
  assert.deepEqual(sourceReadCoverage([{ totalLines: 2, startLine: 1, content: text }], text).ranges, [{ first: 1, last: 2 }]);
});

test('inspection cursor chooses actual gaps across out-of-order pages and Unicode fragments', () => {
  const text = 'before\nabcdef😀ghij\nafter';
  const page = (startLine, content) => ({ totalLines: 3, startLine, content });
  const fragment = (startColumn, endColumn, content) => ({ totalLines: 3, startLine: 2,
    fragment: { line: 2, startColumn, endColumn, totalColumns: 11, text: content } });
  const pages = [page(3, 'after'), page(1, 'before'), fragment(8, 11, 'ghij'), fragment(1, 6, 'abcdef')];
  assert.deepEqual(sourceReadPosition(pages, text), { readLines: 2, totalLines: 3, complete: false,
    next: { start_line: 2, start_column: 7, max_lines: 1 } });
  assert.deepEqual(sourceReadPosition([...pages, fragment(7, 7, '😀')], text), { readLines: 3, totalLines: 3, complete: true });
});
