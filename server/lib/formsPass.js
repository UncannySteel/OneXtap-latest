/**
 * The Premium pass for custom forms.
 *
 * Custom forms are a Premium feature, and the extension fills them only with a
 * pass this file signs: local storage can be edited by anyone, a signature
 * from FORMS_PASS_PRIVATE_KEY cannot be forged. The popup checks it against
 * the public half (src/formsPass.js, VITE_FORMS_PASS_PUBLIC_KEY).
 *
 * A pass lives 31 days, so a Premium user who rarely opens the dashboard keeps
 * custom forms for a billing month, and a lapsed one loses them within that.
 *
 * Format: `${b64url(JSON {use, exp})}.${b64url(sig)}`; exp is ms since epoch;
 * sig is ECDSA P-256 / SHA-256 over the ASCII bytes of the part before the
 * dot, IEEE-P1363. The private key is base64 PKCS8 DER.
 */
import { createPrivateKey, sign } from 'node:crypto';

export const FORMS_PASS_USE = 'custom-forms';
export const FORMS_PASS_TTL_MS = 31 * 24 * 60 * 60 * 1000;

/** @returns {{ pass: string, expiresAt: number }} */
export function signFormsPass({ privateKey = process.env.FORMS_PASS_PRIVATE_KEY, now = Date.now() } = {}) {
  if (!privateKey) throw new Error('FORMS_PASS_PRIVATE_KEY is not set');
  const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  const expiresAt = now + FORMS_PASS_TTL_MS;
  const body = Buffer.from(JSON.stringify({ use: FORMS_PASS_USE, exp: expiresAt })).toString('base64url');
  const sig = sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' });
  return { pass: `${body}.${sig.toString('base64url')}`, expiresAt };
}
