/**
 * The job feed's three routes (docs/plans/active/job-feed.md, "Routes"):
 *
 *   POST /api/feed/update-match-profile  resume (+ edits) -> profile with its embedding
 *   POST /api/feed/match-jobs            profile + filters -> scored jobs (rpc match_jobs)
 *   GET  /api/feed/job-detail/:id        one job's live description, sanitized
 *
 * All three need a signed-in user, cost no credits and are not traced by Opik.
 *
 * STATELESS (decision D11): the profile is derived and returned, never stored.
 * The client keeps it on the device and sends it back with each match-jobs
 * request, so nothing here writes profile data anywhere (CLAUDE.md rule 8).
 * Resume text goes to the embed function transiently, per request. The logs
 * carry counts, ids, statuses and timings only: never resume text, skills or
 * an embedding.
 *
 * Each route has a per-user, in-process hourly limit (429 + Retry-After). It
 * is per server instance, so it is a guard against a runaway client, not a
 * quota.
 *
 * update-match-profile reads a body of up to 300 kb; the parser for that path
 * is mounted in server/app.js ahead of the global 100 kb one.
 */
import { readFileSync } from 'node:fs';
import express from 'express';
import { supabaseAdmin, requireAuth } from '../supabase.js';
import { log } from '../logger.js';
import { createExtractor, loadMatchingConfig } from '../../matching/index.js';
import { compileScoring, rpcParams } from '../../matching/scoring.js';
import { createHttpClient } from '../../collector/http.js';
import { createEmbedClient, resolveEmbedConfig, EmbedError } from '../lib/embedClient.js';
import { createFeedProfileService, FeedInputError, FeedEmbedError } from '../lib/feedProfile.js';
import { createJobDetailService, createJobDetailDb } from '../lib/jobDetail.js';
import { FEED_SOURCES } from '../lib/feedSources.js';
import { feedJobDetails, setFeedJobDetailsForTest, UUID_RE } from '../lib/feedJobDetail.js';
import { MAX_ROLES } from '../lib/feedProfile.js';

const router = express.Router();
const feedLog = log.child('feed');

const HOUR_MS = 3_600_000;
export const LIMITS_PER_HOUR = Object.freeze({ profile: 30, match: 600, detail: 300, vocabulary: 120 });
const DEFAULT_PAGE_SIZE = 20;

// ------------------------------------------------------------------
// Per-user sliding-window limit
// ------------------------------------------------------------------
function createRateLimiter({ limit, windowMs = HOUR_MS, now = Date.now }) {
  const hits = new Map(); // userId -> timestamps, oldest first
  return {
    /** @returns {{ ok: true } | { ok: false, retryAfterSec: number }} */
    take(userId) {
      const t = now();
      const recent = (hits.get(userId) ?? []).filter((at) => t - at < windowMs);
      if (recent.length >= limit) {
        hits.set(userId, recent);
        return { ok: false, retryAfterSec: Math.max(1, Math.ceil((recent[0] + windowMs - t) / 1000)) };
      }
      recent.push(t);
      hits.delete(userId);
      hits.set(userId, recent);
      if (hits.size > 10_000) {
        // Drop the longest-idle users; their windows are mostly spent anyway.
        for (const key of hits.keys()) {
          if (hits.size <= 8_000) break;
          hits.delete(key);
        }
      }
      return { ok: true };
    },
  };
}

const limiters = {
  profile: createRateLimiter({ limit: LIMITS_PER_HOUR.profile }),
  match: createRateLimiter({ limit: LIMITS_PER_HOUR.match }),
  detail: createRateLimiter({ limit: LIMITS_PER_HOUR.detail }),
  vocabulary: createRateLimiter({ limit: LIMITS_PER_HOUR.vocabulary }),
};

function limited(kind) {
  return (req, res, next) => {
    const verdict = limiters[kind].take(req.userId);
    if (verdict.ok) return next();
    res.set('Retry-After', String(verdict.retryAfterSec));
    return res.status(429).json({ error: 'Too many requests. Try again later.', retryAfter: verdict.retryAfterSec });
  };
}

// ------------------------------------------------------------------
// Runtime: built lazily, once per process
// ------------------------------------------------------------------
// The dictionaries, scoring config and embed client are read at the first
// request, not at import: importing the app must read no config and open no
// connection (the test harness checks it). Tests replace pieces with
// feedRuntime.override().
let built = null;
let overrides = {};

function build() {
  const config = loadMatchingConfig();
  const extractor = overrides.extractor ?? createExtractor(config);
  const levels = config.seniority.levels;
  const scoring = overrides.scoring ?? compileScoring(config.scoring, { levels, skillIds: [...extractor.labels.keys()] });

  let embed = overrides.embed;
  if (!embed) {
    const embedConfig = resolveEmbedConfig(process.env);
    const client = embedConfig ? createEmbedClient({ ...embedConfig, log: feedLog }) : null;
    embed = async (texts) => {
      if (!client) throw new EmbedError('The embed function is not configured', { reason: 'not_configured' });
      return client.embed(texts);
    };
  }

  // The detail service is shared with POST /api/jobs/explain (one cache) unless
  // a test supplies its own pieces.
  let details = overrides.details;
  if (!details) {
    details = overrides.db || overrides.sources || overrides.http
      ? createJobDetailService({
        db: overrides.db ?? createJobDetailDb(supabaseAdmin),
        sources: overrides.sources ?? FEED_SOURCES,
        http: overrides.http ?? createHttpClient(),
      })
      : feedJobDetails();
  }

  return {
    extractor,
    levels,
    vocabulary: null,
    scoring,
    params: rpcParams(scoring),
    profiles: createFeedProfileService({
      extractor,
      embed,
      scoring,
      levels,
      families: extractor.families ?? Object.keys(config.role_families?.families ?? {}),
    }),
    details,
  };
}

function runtime() {
  if (!built) built = build();
  return built;
}

/** Test seam: replace extractor, scoring, embed, http, sources, db or details; reset() restores the real ones. */
export const feedRuntime = {
  override(next) {
    overrides = { ...overrides, ...next };
    built = null;
    // explain reads through the shared service, so a supplied one is shared too.
    if (next?.details) setFeedJobDetailsForTest(next.details);
  },
  reset() {
    overrides = {};
    built = null;
    setFeedJobDetailsForTest(null);
    for (const [kind, limit] of Object.entries(LIMITS_PER_HOUR)) limiters[kind] = createRateLimiter({ limit });
  },
  /** Replace a route's rate limiter, e.g. one with a clock the test owns. */
  setLimiter(kind, options) {
    limiters[kind] = createRateLimiter({ limit: LIMITS_PER_HOUR[kind], ...options });
  },
};

function unavailable(res, status, message) {
  return res.status(status).json({ error: message });
}

const embedFailure = (err) => ({
  errName: err?.cause?.name ?? err?.name,
  status: err?.cause?.status,
  reason: err?.cause?.reason,
});

// ------------------------------------------------------------------
// GET /api/feed/vocabulary
// ------------------------------------------------------------------
function readCountryCodes() {
  const file = JSON.parse(readFileSync(new URL('../../matching/config/locations.json', import.meta.url), 'utf8'));
  return Object.keys(file.countries ?? {}).filter((c) => /^[A-Z]{2}$/.test(c)).sort();
}

function buildVocabulary(rt) {
  const { extractor, scoring } = rt;
  const byLabel = (a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()) || a.id.localeCompare(b.id);
  return {
    version: extractor.embeddingVersion,
    skills: [...extractor.labels].map(([id, label]) => ({ id, label })).sort(byLabel),
    role_families: (extractor.families ?? []).map(({ id, label }) => ({ id, label })),
    levels: [...rt.levels],
    countries: readCountryCodes(),
    max_roles: MAX_ROLES,
    min_score: scoring.min_score,
    max_page_size: scoring.max_page_size,
  };
}

router.get('/api/feed/vocabulary', requireAuth, limited('vocabulary'), (req, res) => {
  try {
    const rt = runtime();
    if (!rt.vocabulary) rt.vocabulary = buildVocabulary(rt);
    res.set('Cache-Control', 'private, max-age=3600');
    return res.json(rt.vocabulary);
  } catch (err) {
    feedLog.error('vocabulary failed', { errName: err?.name });
    return unavailable(res, 503, 'Job matching is unavailable right now.');
  }
});

// ------------------------------------------------------------------
// POST /api/feed/update-match-profile
// ------------------------------------------------------------------
router.post('/api/feed/update-match-profile', requireAuth, limited('profile'), async (req, res) => {
  const started = Date.now();
  try {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const { profiles } = runtime();
    const profile = await profiles.buildProfile({ resume: body.resume, edits: body.edits });
    feedLog.info('match profile built', {
      skills: profile.skills.length,
      families: profile.role_families.length,
      ms: Date.now() - started,
    });
    return res.json({ profile });
  } catch (err) {
    if (err instanceof FeedInputError) return res.status(400).json({ error: err.errors[0], errors: err.errors });
    if (err instanceof FeedEmbedError || err instanceof EmbedError) {
      feedLog.warn('match profile embed failed', { ...embedFailure(err), ms: Date.now() - started });
      return unavailable(res, 502, 'Could not analyse the resume right now. Try again shortly.');
    }
    feedLog.error('match profile failed', { errName: err?.name });
    return unavailable(res, 500, 'Could not build the match profile.');
  }
});

// ------------------------------------------------------------------
// POST /api/feed/match-jobs
// ------------------------------------------------------------------
const intOr = (value, fallback, min, max) => {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) return null;
  return value;
};

router.post('/api/feed/match-jobs', requireAuth, limited('match'), async (req, res) => {
  const started = Date.now();
  let rt;
  try {
    rt = runtime();
  } catch (err) {
    feedLog.error('feed runtime failed to build', { errName: err?.name });
    return unavailable(res, 503, 'Job matching is unavailable right now.');
  }

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const checked = rt.profiles.validateProfile(body.profile);
  if (!checked.ok) return res.status(400).json({ error: checked.errors[0], errors: checked.errors });
  const read = rt.profiles.readFilters(body.filters);
  if (!read.ok) return res.status(400).json({ error: read.errors[0], errors: read.errors });
  const limit = intOr(body.limit, DEFAULT_PAGE_SIZE, 1, rt.scoring.max_page_size);
  if (limit === null) return res.status(400).json({ error: `limit must be a whole number from 1 to ${rt.scoring.max_page_size}` });
  const offset = intOr(body.offset, 0, 0, rt.scoring.candidates);
  if (offset === null) return res.status(400).json({ error: `offset must be a whole number from 0 to ${rt.scoring.candidates}` });

  const { profile } = checked;
  try {
    const { data, error } = await supabaseAdmin.rpc('match_jobs', {
      p_embedding: profile.embedding,
      p_role_families: profile.role_families,
      p_seniority: profile.seniority,
      p_skills: profile.skills,
      p_countries: profile.countries,
      p_remote_ok: profile.remote_ok,
      p_params: rt.params,
      p_filters: read.filters,
      p_min_score: read.min_score,
      p_limit: limit,
      p_offset: offset,
    });
    if (error) {
      // The code names the failure (a missing function is PGRST202); the
      // request body is the profile and stays out of the log.
      feedLog.error('match_jobs failed', { code: error.code, ms: Date.now() - started });
      return unavailable(res, 503, 'Job matching is unavailable right now.');
    }
    const rows = Array.isArray(data) ? data : [];
    const total = Number(rows[0]?.total_count ?? 0);
    const jobs = rows.map(({ total_count: _total, ...job }) => job);
    feedLog.info('jobs matched', { returned: jobs.length, total, ms: Date.now() - started });
    return res.json({ jobs, total: Number.isFinite(total) ? total : 0, params_version: rt.scoring.version });
  } catch (err) {
    feedLog.error('match_jobs threw', { errName: err?.name, ms: Date.now() - started });
    return unavailable(res, 503, 'Job matching is unavailable right now.');
  }
});

// ------------------------------------------------------------------
// GET /api/feed/job-detail/:id
// ------------------------------------------------------------------
router.get('/api/feed/job-detail/:id', requireAuth, limited('detail'), async (req, res) => {
  const started = Date.now();
  const id = String(req.params.id || '');
  if (!UUID_RE.test(id)) return res.status(400).json({ error: 'Invalid job id' });
  try {
    const { details } = runtime();
    const { status, body } = await details.getDetail(id.toLowerCase());
    if (status === 200) res.set('Cache-Control', 'private, max-age=3600');
    if (status >= 500) feedLog.warn('job detail unavailable', { jobId: id, status, ms: Date.now() - started });
    else if (status === 410) feedLog.info('job detail gone', { jobId: id });
    return res.status(status).json(body);
  } catch (err) {
    feedLog.error('job detail failed', { jobId: id, errName: err?.name });
    return unavailable(res, 502, 'Could not load this job right now.');
  }
});

export default router;
