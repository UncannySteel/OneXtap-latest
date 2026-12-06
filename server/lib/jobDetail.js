/**
 * One job's description, live from its ATS (GET /api/feed/job-detail/:id).
 *
 * The collector never stores descriptions, so the page asks the ATS when a
 * person opens a job. This service reads the job row (and its company's ats
 * and slug), asks the source for the posting, sanitizes its HTML, and keeps
 * the answer in this process for an hour.
 *
 *   - Gone at the ATS (the source says not_found) -> the row is marked
 *     is_active = false and the answer is 410. The next collector run would
 *     find the same; this just does not make the next visitor wait for it.
 *   - Any other failure (network, 5xx, rate limit, unparsable) -> 502, and
 *     nothing is marked: the posting may be fine, and a hiccup must not hide
 *     a live job from everyone.
 *   - Ashby has no single-posting endpoint, so its source reads the whole
 *     board; the injected http client is wrapped so one board read serves
 *     every posting of that board for the same hour.
 *
 * Everything outside is injected (db, sources, http, now), so the tests run
 * with fakes. createJobDetailDb() is the real db, over supabaseAdmin.
 *
 * Logs nothing itself; the route logs ids and statuses.
 */
import { sanitizeJobHtml } from './sanitizeJobHtml.js';

const JOB_COLUMNS = 'id,title,apply_url,external_id,is_active,ats,companies(ats,slug)';
const MAX_BOARDS = 20;

/** The real database access, over the service-role client. */
export function createJobDetailDb(supabaseAdmin) {
  return {
    /** @returns {Promise<null | { id, title, apply_url, external_id, is_active, ats, slug }>} */
    async getJob(id) {
      const { data, error } = await supabaseAdmin.from('jobs').select(JOB_COLUMNS).eq('id', id).maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const company = Array.isArray(data.companies) ? data.companies[0] : data.companies;
      return {
        id: data.id,
        title: data.title,
        apply_url: data.apply_url,
        external_id: data.external_id,
        is_active: data.is_active !== false,
        ats: company?.ats ?? data.ats,
        slug: company?.slug ?? null,
      };
    },
    async markInactive(id) {
      const { error } = await supabaseAdmin.from('jobs').update({ is_active: false }).eq('id', id);
      if (error) throw error;
    },
  };
}

/** An http client whose successful getJson answers are kept for ttlMs. */
function cachingHttp(http, { now, ttlMs, max }) {
  const entries = new Map(); // url -> { at, result }
  const inflight = new Map();
  return {
    async getJson(url) {
      const hit = entries.get(url);
      if (hit && now() - hit.at < ttlMs) return hit.result;
      if (inflight.has(url)) return inflight.get(url);
      const pending = (async () => {
        const result = await http.getJson(url);
        if (result?.ok) {
          entries.delete(url);
          entries.set(url, { at: now(), result });
          while (entries.size > max) entries.delete(entries.keys().next().value);
        }
        return result;
      })().finally(() => inflight.delete(url));
      inflight.set(url, pending);
      return pending;
    },
  };
}

/**
 * @param {{
 *   db: { getJob(id: string): Promise<object|null>, markInactive(id: string): Promise<void> },
 *   sources: Record<string, { fetchPosting: Function, postingHtml: Function }>,
 *   http: { getJson(url: string): Promise<object> },
 *   now?: () => number,
 *   cacheTtlMs?: number,
 *   maxCache?: number,
 * }} deps
 */
export function createJobDetailService({ db, sources, http, now = Date.now, cacheTtlMs = 3_600_000, maxCache = 500 }) {
  const cache = new Map(); // jobId -> { at, body }
  const inflight = new Map();
  const ashbyHttp = cachingHttp(http, { now, ttlMs: cacheTtlMs, max: MAX_BOARDS });

  async function load(jobId) {
    let job;
    try {
      job = await db.getJob(jobId);
    } catch {
      return { status: 502, body: { error: 'Could not read this job right now.' } };
    }
    if (!job) return { status: 404, body: { error: 'Job not found' } };
    if (job.is_active === false) return { status: 410, body: { error: 'This job is no longer listed.' } };

    const source = typeof job.ats === 'string' && Object.hasOwn(sources, job.ats) ? sources[job.ats] : null;
    if (!source || typeof job.slug !== 'string' || typeof job.external_id !== 'string') {
      return { status: 502, body: { error: 'This job cannot be shown here.' } };
    }

    let fetched;
    try {
      fetched = await source.fetchPosting(job.ats === 'ashby' ? ashbyHttp : http, job.slug, job.external_id);
    } catch {
      fetched = { ok: false, reason: 'network', status: 0 };
    }

    if (!fetched?.ok) {
      if (fetched?.reason === 'not_found') {
        try {
          await db.markInactive(jobId);
        } catch {
          // The 410 stands; the collector will catch up.
        }
        return { status: 410, body: { error: 'This job is no longer listed.' } };
      }
      return { status: 502, body: { error: 'The employer’s job board did not answer. Try again shortly.' } };
    }

    let html;
    try {
      html = sanitizeJobHtml(source.postingHtml(fetched.posting));
    } catch {
      return { status: 502, body: { error: 'This job cannot be shown here.' } };
    }
    return { status: 200, body: { id: job.id, title: job.title, apply_url: job.apply_url, html }, cacheable: true };
  }

  /** @returns {Promise<{ status: number, body: object }>} */
  async function getDetail(jobId) {
    const hit = cache.get(jobId);
    if (hit) {
      if (now() - hit.at < cacheTtlMs) return { status: 200, body: hit.body };
      cache.delete(jobId);
    }
    if (inflight.has(jobId)) return inflight.get(jobId);

    const pending = load(jobId)
      .then(({ status, body, cacheable }) => {
        if (cacheable) {
          cache.set(jobId, { at: now(), body });
          while (cache.size > maxCache) cache.delete(cache.keys().next().value);
        }
        return { status, body };
      })
      .finally(() => inflight.delete(jobId));
    inflight.set(jobId, pending);
    return pending;
  }

  return { getDetail, stats: () => ({ cached: cache.size }) };
}

export default createJobDetailService;
