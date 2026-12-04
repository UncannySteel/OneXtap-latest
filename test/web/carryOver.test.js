import test from 'node:test';
import assert from 'node:assert/strict';

import { CARRY_OVER, carryOver } from '../../src/profileDefaults.js';

// carryOver: the popup's New Profile and the dashboard's Carry over copy a
// profile's picked sections, and only those, as copies.
test('carryOver copies only the picked sections the source has, as copies', () => {
  const source = { firstName: 'Ada', email: 'ada@example.com', skills: ['Go'], address: { city: 'Lahore' }, customForms: [{ name: 'Visa' }] };
  const out = carryOver(source, ['Basic info', 'Address']);
  assert.deepEqual(out, { firstName: 'Ada', email: 'ada@example.com', address: { city: 'Lahore' } });
  out.address.city = 'Berlin';
  assert.equal(source.address.city, 'Lahore');
  assert.deepEqual(carryOver(source, []), {});
  assert.deepEqual(carryOver(undefined, ['Skills']), {});
  assert.deepEqual(carryOver(source, CARRY_OVER.map(([label]) => label)).customForms, undefined);
});
