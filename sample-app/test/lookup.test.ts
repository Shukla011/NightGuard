import assert from 'node:assert/strict';
import test from 'node:test';
import { lookupName } from '../src/lookup.ts';
test('existing account resolves its display name', () => {
  assert.equal(lookupName([{ id: '42', name: 'Nova' }], '42'), 'Nova');
});
test('lookup regression: missing account returns null', () => {
  assert.equal(lookupName([{ id: '42', name: 'Nova' }], '99'), null);
  assert.equal(lookupName([], '99'), null);
});
