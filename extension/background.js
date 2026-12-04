// Onextap background service worker (MV3)
// Answers the website, the popup and the content script: profile sync and
// restore, the cover-letter handoff, the wipe.
//
// Messages arrive on chrome.runtime.onMessage (the popup, the content script)
// and onMessageExternal (the website, on an externally_connectable origin),
// and both go to the registry in ./messages/registry.js: one module per
// message, each naming who may send it. The contract, every message's payload
// and reply, are in docs/extension-protocol.md.

import { log, installWorkerErrorHandlers } from './logger.js';
import { dispatch } from './messages/registry.js';
import { allowedOrigins } from './messages/senders.js';

installWorkerErrorHandlers();

// The dashboard, where the cover-letter handoff opens a tab. Worked out as
// src/config.js works out DASHBOARD_URL, which the worker cannot import
// (docs/repo-structure.md): VITE_DASHBOARD_URL is the site's origin, and the
// dashboard is at /dashboard/ on it.
const SITE_URL = String(import.meta.env.VITE_DASHBOARD_URL || 'https://www.onextap.com')
  .replace(/\/+$/, '')
  .replace(/\/dashboard$/, '');
const DASHBOARD_URL = `${SITE_URL}/dashboard/`;

chrome.runtime.onInstalled.addListener(() => {
  log.info('background service worker installed');
});

// ─── Message routing ──────────────────────────────────────────────────────────
// Built once: what the handlers use, and what the sender checks read. The
// allowlist comes from this build's own manifest, so a release manifest
// without the localhost entries narrows it.
const context = {
  chrome,
  dashboardUrl: DASHBOARD_URL,
  log,
  runtimeId: chrome.runtime.id,
  origins: allowedOrigins(chrome.runtime.getManifest()),
};

// Register on both channels; return true to keep the sendResponse port open.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  dispatch(msg, sender, 'internal', context).then(sendResponse);
  return true;
});

chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  dispatch(msg, sender, 'external', context).then(sendResponse);
  return true;
});
