/**
 * GET /api/forms-pass: the signed pass that lets the extension fill custom
 * forms (Premium). A free account gets `{ pass: null }`; a Premium one a pass
 * from server/lib/formsPass.js, which the popup verifies with the public key
 * in src/formsPass.js.
 */
import express from 'express';
import { getProfile, requireAuth } from '../supabase.js';
import { log } from '../logger.js';
import { apiErrorMessage } from '../lib/errors.js';
import { signFormsPass } from '../lib/formsPass.js';

const router = express.Router();

router.get('/api/forms-pass', requireAuth, async (req, res) => {
  try {
    const profile = await getProfile(req.userId, req.userEmail);
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    if (profile.is_premium !== true) return res.json({ pass: null });
    try {
      return res.json(signFormsPass());
    } catch (err) {
      log.error('[API] GET /api/forms-pass: no usable signing key', err.message);
      return res.status(503).json({ error: 'Custom forms can’t be turned on right now. Try again later.' });
    }
  } catch (error) {
    log.error('[API] GET /api/forms-pass error:', apiErrorMessage(error));
    return res.status(500).json({ error: apiErrorMessage(error) });
  }
});

export default router;
