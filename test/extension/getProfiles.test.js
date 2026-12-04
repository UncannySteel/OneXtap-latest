/**
 * ONEXTAP_GET_PROFILES (extension/messages/getProfiles.js): a dashboard with
 * no profile of its own (after Log out, cleared site data, another browser
 * profile) reads the extension's copy instead of starting blank and syncing
 * the blank one over it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { dispatch, CAPABILITIES } from '../../extension/messages/registry.js';
import { allowedOrigins } from '../../extension/messages/senders.js';
import getProfiles from '../../extension/messages/getProfiles.js';
import { EXTENSION_ID, MANIFEST, SITE, POPUP, CONTENT } from './fakeWorker.js';

const quiet = { error() {}, warn() {}, info() {}, debug() {} };

const contextFor = (store) => ({
  chrome: {
    runtime: { id: EXTENSION_ID, getManifest: () => structuredClone(MANIFEST) },
    storage: {
      local: {
        async get(keys) {
          return Object.fromEntries([].concat(keys).filter((k) => k in store).map((k) => [k, structuredClone(store[k])]));
        },
      },
    },
  },
  log: quiet,
  runtimeId: EXTENSION_ID,
  origins: allowedOrigins(MANIFEST),
});

const STORE = {
  onextap_profiles: { profiles: { default: { name: 'Default', autofillData: { firstName: 'Ada' }, savedAnswers: [], coverLetters: [] } }, activeProfileId: 'default' },
  user_profile: { firstName: 'Ada', vault: [], coverLetters: [], _activeProfileId: 'default', _activeProfileName: 'Default' },
  onextap_resumes: { resumes: {} },
};

test("it is the site's message, and it reports profile-read", () => {
  assert.equal(getProfiles.kind, 'ONEXTAP_GET_PROFILES');
  assert.deepEqual(getProfiles.from, ['site']);
  assert.ok(CAPABILITIES.includes('profile-read'));
});

test('from the site: both profile keys, and nothing else', async () => {
  const reply = await dispatch({ type: 'ONEXTAP_GET_PROFILES' }, SITE, 'external', contextFor(STORE));
  assert.deepEqual(reply, { success: true, onextap_profiles: STORE.onextap_profiles, user_profile: STORE.user_profile });
});

test('a key that is unset is null', async () => {
  assert.deepEqual(await dispatch({ action: 'ONEXTAP_GET_PROFILES' }, SITE, 'external', contextFor({ user_profile: { firstName: 'Ada' } })),
    { success: true, onextap_profiles: null, user_profile: { firstName: 'Ada' } });
  assert.deepEqual(await dispatch({ type: 'ONEXTAP_GET_PROFILES' }, SITE, 'external', contextFor({})),
    { success: true, onextap_profiles: null, user_profile: null });
});

test('refused from the popup, the content script and a page off the list', async () => {
  const evil = { url: 'https://evil.example/', origin: 'https://evil.example', tab: { id: 9 } };
  for (const [sender, channel] of [[POPUP, 'internal'], [CONTENT, 'internal'], [evil, 'external']]) {
    assert.deepEqual(await dispatch({ type: 'ONEXTAP_GET_PROFILES' }, sender, channel, contextFor(STORE)),
      { success: false, error: 'Not accepted from this sender: ONEXTAP_GET_PROFILES' });
  }
});
