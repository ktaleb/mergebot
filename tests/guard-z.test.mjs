import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNameStatusZ } from '../scripts/guard.mjs';

test('parseNameStatusZ reads unusual paths as themselves', () => {
  const out = ['M', 'tests/é.test.js', 'D', 'a b/c\td.js', ''].join('\0');
  assert.deepEqual(parseNameStatusZ(out), [
    { status: 'M', path: 'tests/é.test.js' },
    { status: 'D', path: 'a b/c\td.js' },
  ]);
});
