import assert from 'node:assert/strict';
import test from 'node:test';
import { accountLabel } from '../src/label.ts';
test('normalized labels are stable', () => {
  assert.equal(accountLabel('nova'), 'nova');
});
test('label regression: mixed case and surrounding space are normalized', () => {
  assert.equal(accountLabel(' NoVA  '), 'nova');
  assert.equal(accountLabel(' A '), 'a');
});
