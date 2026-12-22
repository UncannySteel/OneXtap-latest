/**
 * Job Matches' two AI actions: POST /api/job-match/explain ("Explain my fit")
 * and POST /api/job-match/tailor ("Customise CV"). One credit each, free on
 * Premium. Matching itself runs in the browser and never comes here.
 *
 * Answer Studio's order: validate, spend, then the model. The credit goes back
 * once if anything after the spend fails or the answer has nothing in it.
 * Resume and job text are never logged, traced or stored.
 */
import express from 'express';
import { requireAuth } from '../supabase.js';
import { log } from '../logger.js';
import { parseJsonLenient } from '../llmJson.js';
import { getGroq, GROQ_ANSWER_MODEL, groqAssistantMessageText } from '../groqClient.js';
import { callGemini } from '../lib/gemini.js';
import { chargeOneCredit, refundOneCredit } from '../lib/credits.js';
import { factGate } from '../lib/factGate.js';
import { candidateText, explainRequirementsPrompt, explainEvidencePrompt } from '../prompts/explainFit.js';
import { tailorPrompt } from '../prompts/tailorCv.js';

const router = express.Router();
const matchLog = log.child('job-match');

// Vercel kills the function at 60 s (vercel.json), which would keep the credit
// and refund nothing, so every model call has to end before this.
const BUDGET_MS = 50_000;
const MIN_CALL_MS = 3_000;
const MAX_CV_CHARS = 60_000;

async function groq({ system, user, maxTokens }, timeoutMs) {
  const completion = await getGroq().chat.completions.create({
    model: GROQ_ANSWER_MODEL,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 0.1,
    max_tokens: maxTokens,
    response_format: { type: 'json_object' },
  }, { timeout: Math.min(20_000, timeoutMs) });
  const choice = completion?.choices?.[0];
  if (choice?.finish_reason === 'length') throw new Error('truncated');
  return groqAssistantMessageText(choice?.message);
}

async function gemini({ system, user, maxTokens }, timeoutMs) {
  const { text } = await callGemini({ prompt: user, systemInstruction: system, maxTokens, temperature: 0.1, json: true, timeoutMs: Math.min(30_000, timeoutMs) });
  return text;
}

const within = (ms, promise) => {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('model call timed out')), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

/** Groq, then Gemini: an unusable answer falls back just like a provider error. */
async function ask(prompt, read, deadline) {
  let last = new Error('out of time');
  for (const model of [groq, gemini]) {
    const left = deadline - Date.now();
    if (left < MIN_CALL_MS) break;
    try {
      return read(parseJsonLenient(await within(left, model(prompt, left))));
    } catch (error) {
      last = error;
      matchLog.warn('model failed', { model: model.name, errName: error?.name, status: error?.status ?? error?.statusCode });
    }
  }
  throw last;
}

/** Spend, run `work`, answer. `work` resolves { body, useful }; a useless answer is sent, but not charged for. */
async function paid(req, res, label, work) {
  let charge = null;
  try {
    getGroq(); // a server with no key fails here, before anything is spent
    try {
      charge = await chargeOneCredit(req.userId, req.userEmail, label);
    } catch (spendError) {
      return res.status(spendError?.statusCode || 503).json({ error: spendError?.message || 'Could not check your credits.' });
    }
    const { body, useful } = await work(Date.now() + BUDGET_MS);
    if (useful) return res.json(body);
    await refundOneCredit(req.userId, req.userEmail, `Credit refunded (empty: ${label})`, charge);
    return res.json({ ...body, refunded: true });
  } catch (error) {
    if (charge) await refundOneCredit(req.userId, req.userEmail, `Credit refunded (failed: ${label})`, charge);
    const status = error?.status ?? error?.statusCode;
    matchLog.error('job action failed', { path: req.path, errName: error?.name, status });
    return status === 429
      ? res.status(429).json({ error: 'The AI is busy right now. Try again in a minute; you were not charged.' })
      : res.status(502).json({ error: 'The AI could not answer. Try again in a moment; you were not charged.' });
  }
}

const isText = (v) => typeof v === 'string' && v.trim() !== '';
const norm = (s) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim()} `;

function readRequirements(data) {
  if (!Array.isArray(data?.requirements)) throw new Error('no requirements');
  return data.requirements
    .filter((r) => isText(r?.text))
    .map((r) => ({ text: r.text.replace(/\s+/g, ' ').trim().slice(0, 200), importance: r.importance === 'must' ? 'must' : 'nice' }))
    .slice(0, 12);
}

/** Every requirement gets a status; a quote that is not in the CV word for word is dropped. */
const readMatches = (requirements, cv) => (data) => {
  const cvNorm = norm(cv);
  const byN = new Map((Array.isArray(data?.matches) ? data.matches : []).map((m) => [Number(m?.n), m]));
  return {
    requirements: requirements.map((r, i) => {
      const m = byN.get(i + 1);
      if (!['met', 'partial', 'gap'].includes(m?.status)) throw new Error('missing match');
      const evidence = isText(m.evidence) && m.status !== 'gap' && cvNorm.includes(norm(m.evidence)) ? m.evidence.trim() : null;
      return { ...r, status: m.status, evidence };
    }),
    verdict: isText(data.verdict) ? data.verdict.trim() : '',
  };
};

router.post('/api/job-match/explain', requireAuth, (req, res) => {
  const { job, candidate } = req.body || {};
  if (!isText(job?.text)) return res.status(400).json({ error: 'No job description provided' });
  const cv = candidateText(candidate);
  if (!cv) return res.status(400).json({ error: 'No CV provided' });
  return paid(req, res, 'Job fit analysis', async (deadline) => {
    const requirements = await ask(explainRequirementsPrompt(job), readRequirements, deadline);
    if (!requirements.length) return { body: { requirements: [], verdict: '' }, useful: false };
    return { body: await ask(explainEvidencePrompt(requirements, candidate), readMatches(requirements, cv), deadline), useful: true };
  });
});

function readTailored(data) {
  if (!data || typeof data !== 'object' || !(isText(data.summary) || data.experience?.length || data.skills?.length)) throw new Error('empty answer');
  return data;
}

router.post('/api/job-match/tailor', requireAuth, (req, res) => {
  const { job, resume } = req.body || {};
  if (!isText(job?.text)) return res.status(400).json({ error: 'No job description provided' });
  const cvText = typeof resume?.cvText === 'string' ? resume.cvText.slice(0, MAX_CV_CHARS) : '';
  if (!cvText.trim() && !candidateText(resume?.parsed)) return res.status(400).json({ error: 'No CV provided' });
  return paid(req, res, 'Customised CV', async (deadline) => {
    const tailored = await ask(tailorPrompt(job, { cvText, parsed: resume.parsed }), readTailored, deadline);
    const body = factGate(tailored, { cvText, parsed: resume.parsed, restore: true });
    // Job headings, and CV lines put back where the draft was refused, are the CV's own: alone they are not charged for.
    const restored = body.removed.filter((r) => r.restored).length;
    const bullets = body.experience.flatMap((e) => e.bullets).length;
    return { body, useful: Boolean(body.summary || body.skills.length || bullets > restored) };
  });
});

export default router;
