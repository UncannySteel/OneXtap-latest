// ONEXTAP_HELLO {} → { success: true, version, protocol: 2, capabilities }
//
// The handshake: getExtensionInfo() in src/extensionClient.js sends it to
// learn whether an extension is there, which version, and what it can do.
//
// Also accepted from the popup, beyond the site: getExtensionInfo() is a src/
// module and runs there too, and this reply is read-only.

/** The protocol this build speaks; docs/extension-protocol.md. */
export const PROTOCOL = 2;

export default {
  kind: 'ONEXTAP_HELLO',
  from: ['site', 'popup'],

  async handle(_msg, { chrome, capabilities }) {
    return {
      success: true,
      version: chrome.runtime.getManifest().version,
      protocol: PROTOCOL,
      capabilities: [...capabilities],
    };
  },
};
