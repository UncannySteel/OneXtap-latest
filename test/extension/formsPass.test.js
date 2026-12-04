/**
 * src/formsPass.js: the popup's check of the pass the server signs
 * (server/lib/formsPass.js). Fails closed on everything but a good, unexpired
 * pass for this use.
 */
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';

import { canLoadViteModules, registerViteModules } from './viteModules.js';
import { signFormsPass, FORMS_PASS_TTL_MS } from '../../server/lib/formsPass.js';

const skip = canLoadViteModules ? false : 'needs module.registerHooks (Node 22.15+)';

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    privateKey,
    private64: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    public64: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
};

const mine = pair();
const other = pair();
const NOW = 1_800_000_000_000;

let verifyFormsPass;
before(async () => {
  if (skip) return;
  registerViteModules();
  ({ verifyFormsPass } = await import('../../src/formsPass.js'));
});

const good = () => signFormsPass({ privateKey: mine.private64, now: NOW }).pass;

test('a pass the server signed verifies', { skip }, async () => {
  assert.equal(await verifyFormsPass(good(), { publicKey: mine.public64, now: NOW + 1000 }), true);
});

test('an expired pass is refused', { skip }, async () => {
  const now = NOW + FORMS_PASS_TTL_MS + 1;
  assert.equal(await verifyFormsPass(good(), { publicKey: mine.public64, now }), false);
});

test('a body edited to a later exp keeps its old signature and fails', { skip }, async () => {
  const [body, sig] = good().split('.');
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
  const forged = `${b64url(JSON.stringify({ ...claims, exp: claims.exp + 10 * FORMS_PASS_TTL_MS }))}.${sig}`;
  assert.equal(await verifyFormsPass(forged, { publicKey: mine.public64, now: NOW + 1000 }), false);
});

test("another key pair's public key refuses it", { skip }, async () => {
  assert.equal(await verifyFormsPass(good(), { publicKey: other.public64, now: NOW + 1000 }), false);
});

test('a validly signed pass for another use is refused', { skip }, async () => {
  const body = b64url(JSON.stringify({ use: 'something-else', exp: NOW + 100_000 }));
  const sig = sign('sha256', Buffer.from(body), { key: mine.privateKey, dsaEncoding: 'ieee-p1363' });
  assert.equal(await verifyFormsPass(`${body}.${b64url(sig)}`, { publicKey: mine.public64, now: NOW }), false);
});

test('junk and a missing key are refused, never thrown', { skip }, async () => {
  for (const junk of [null, undefined, '', 'a.b.c', 'garbage', '.', 'a.', '.b', 42, {}]) {
    assert.equal(await verifyFormsPass(junk, { publicKey: mine.public64, now: NOW }), false);
  }
  assert.equal(await verifyFormsPass(good(), { publicKey: '', now: NOW + 1000 }), false);
});
