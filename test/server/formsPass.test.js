/**
 * GET /api/forms-pass through the real app: free accounts get no pass, Premium
 * ones a signature the public key verifies, and a missing key fails closed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, generateKeyPairSync, verify } from 'node:crypto';

import { startHarness } from './harness.js';
import { fakeSupabase } from './fakeServices.js';
import { memorySpendStore } from '../../server/lib/generationSpend.js';
import { FORMS_PASS_TTL_MS, signFormsPass } from '../../server/lib/formsPass.js';

const store = memorySpendStore();
const users = {};
const supabase = fakeSupabase({ store, users });
const harness = await startHarness({ fakes: { SUPABASE_URL: supabase.handler } });
test.after(() => {
  delete process.env.FORMS_PASS_PRIVATE_KEY;
  return harness.close();
});

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const PRIVATE_B64 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

function account({ isPremium }) {
  const id = randomUUID();
  const token = `token-${id}`;
  users[token] = { id, email: `${id.slice(0, 8)}@example.com` };
  store.setAccount(id, { credits: 3, isPremium });
  return token;
}

async function getPass(token) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const res = await harness.request('GET', '/api/forms-pass', { headers });
  return { status: res.status, body: res.body ? JSON.parse(res.body) : null };
}

test('no token is refused', async () => {
  assert.equal((await getPass()).status, 401);
});

test('a free account gets no pass', async () => {
  process.env.FORMS_PASS_PRIVATE_KEY = PRIVATE_B64;
  const res = await getPass(account({ isPremium: false }));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { pass: null });
});

test('a Premium account gets a pass the public key verifies', async () => {
  process.env.FORMS_PASS_PRIVATE_KEY = PRIVATE_B64;
  const res = await getPass(account({ isPremium: true }));
  assert.equal(res.status, 200);
  const [body, sig] = res.body.pass.split('.');
  assert.ok(verify('sha256', Buffer.from(body), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  assert.equal(claims.use, 'custom-forms');
  assert.ok(Math.abs(claims.exp - (Date.now() + FORMS_PASS_TTL_MS)) < 5000);
  assert.equal(res.body.expiresAt, claims.exp);
});

test('with no signing key it fails closed, and the log holds no key material', async () => {
  delete process.env.FORMS_PASS_PRIVATE_KEY;
  const res = await getPass(account({ isPremium: true }));
  assert.equal(res.status, 503);
  assert.equal(res.body.error, 'Custom forms can’t be turned on right now. Try again later.');
  assert.ok(harness.logs.some((l) => JSON.stringify(l).includes('no usable signing key')));
  assert.ok(!harness.logs.some((l) => JSON.stringify(l).includes('MIG')));
});

test('an unparseable key throws', () => {
  assert.throws(() => signFormsPass({ privateKey: 'not-a-key' }));
});
