import assert from 'node:assert/strict';
import test from 'node:test';
import { pageCount } from '../src/pages.ts';
test('complete pages preserve their count', () => {
  assert.equal(pageCount(20, 10), 2);
  assert.equal(pageCount(0, 10), 0);
});
test('pages regression: a partial final page counts', () => {
  assert.equal(pageCount(21, 10), 3);
  assert.equal(pageCount(1, 10), 1);
});
