/**
 * The popup fills a profile's custom forms only while the extension holds a
 * pass the server signed (GET /api/forms-pass, server/lib/formsPass.js) that
 * has not expired. Editing chrome.storage.local cannot make one: the private
 * key is the server's, and this file holds only the public half. It fails
 * closed: no key, no pass, a bad signature or a stale one all mean "off".
 */
import { storage } from './storage.js';
import { FORMS_PASS_KEY } from './localKeys.js';

// Standard base64 of the SPKI DER; unset in bare Node, so every pass is refused.
const PUBLIC_KEY = import.meta.env?.VITE_FORMS_PASS_PUBLIC_KEY || '';

/** base64 or base64url (padded or not) → bytes. */
function bytesOf(text) {
  const std = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(std + '='.repeat((4 - (std.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/**
 * Is `pass` signed by the server's key and unexpired? Never throws.
 * @param {unknown} pass
 * @param {{ publicKey?: string, now?: number }} [opts]
 * @returns {Promise<boolean>}
 */
export async function verifyFormsPass(pass, { publicKey = PUBLIC_KEY, now = Date.now() } = {}) {
  try {
    if (typeof pass !== 'string' || !publicKey) return false;
    const parts = pass.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
    const [body, sig] = parts;
    const key = await crypto.subtle.importKey(
      'spki', bytesOf(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
    );
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' }, key, bytesOf(sig), new TextEncoder().encode(body),
    );
    if (!ok) return false;
    const claims = JSON.parse(new TextDecoder().decode(bytesOf(body)));
    return claims?.use === 'custom-forms' && Number.isFinite(claims.exp) && claims.exp > now;
  } catch {
    return false;
  }
}

/** Does the stored pass allow custom forms right now? Never throws. */
export async function customFormsAllowed() {
  try {
    return await verifyFormsPass(await storage.get(FORMS_PASS_KEY));
  } catch {
    return false;
  }
}
