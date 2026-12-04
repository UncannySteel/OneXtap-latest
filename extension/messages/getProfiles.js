// ONEXTAP_GET_PROFILES {} → { success: true, onextap_profiles, user_profile }
//
// The extension's copy of the profiles, each key null when unset, for a
// dashboard that has none of its own. Log out clears the website's copy and
// not this one; so do cleared site data and a first visit from another
// browser profile. Without this the dashboard starts blank, and its next save
// syncs the blank profile over this copy (restoreFromExtension() in
// web/dashboard/js/services.js). New in 1.0.6; older builds don't report
// `profile-read`, and the dashboard starts blank as before.
//
// The site only, like ONEXTAP_SYNC_DATA: the pages that may write the copy
// may read it. Read-only.

import { PROFILES_STORAGE_KEY, LEGACY_PROFILE_KEY } from '../../src/localKeys.js';

export default {
  kind: 'ONEXTAP_GET_PROFILES',
  from: ['site'],
  // The dashboard can take the extension's copy when it has none.
  capability: 'profile-read',

  async handle(_msg, { chrome }) {
    const held = await chrome.storage.local.get([PROFILES_STORAGE_KEY, LEGACY_PROFILE_KEY]);
    return {
      success: true,
      onextap_profiles: held[PROFILES_STORAGE_KEY] ?? null,
      user_profile: held[LEGACY_PROFILE_KEY] ?? null,
    };
  },
};
