// ONEXTAP_SET_FORMS_PASS { pass: string|null } → { success }
//
// The dashboard sends the pass GET /api/forms-pass signed for a Premium
// account, and null when Premium ends. The popup fills custom forms only
// while the stored pass verifies (src/formsPass.js), so this stores the
// string as is, within a size cap, and leaves the checking to the popup:
// whatever is written here, a pass the server did not sign opens nothing.
//
// The site only: no page of the extension, and no content script, has any
// business setting it. Imports key names only (docs/repo-structure.md, rule 2).

import { FORMS_PASS_KEY } from '../../src/localKeys.js';

const MAX_PASS_LENGTH = 4096;

export default {
  kind: 'ONEXTAP_SET_FORMS_PASS',
  from: ['site'],
  capability: 'forms-pass',

  async handle(msg, { chrome, log }) {
    const pass = msg?.pass;
    if (pass === null) {
      await chrome.storage.local.remove(FORMS_PASS_KEY);
      log.info('forms pass cleared');
      return { success: true };
    }
    if (typeof pass !== 'string' || pass.length === 0 || pass.length > MAX_PASS_LENGTH) {
      return { success: false, error: 'Invalid forms pass' };
    }
    await chrome.storage.local.set({ [FORMS_PASS_KEY]: pass });
    log.info('forms pass stored');
    return { success: true };
  },
};
