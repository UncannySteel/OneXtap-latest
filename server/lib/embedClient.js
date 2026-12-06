/**
 * Client of the `embed` Edge Function (supabase/functions/embed): text in,
 * 384-number gte-small embeddings out. Used by the collector (job postings)
 * and server/routes/feed.js (resume profile). Imports nothing from the rest of
 * server/, so the collector can load it without reading any environment.
 *
 *   const client = createEmbedClient({ url, key });
 *   await client.embed(texts)  -> number[][]  (same order as texts)
 *   client.stats()             -> { invocations, texts, retries, splits, failures }
 *
 * Texts go out in batches of `batchSize`, at most `concurrency` in flight.
 *   429, 5xx, timeout, network error: retried after 1 s / 4 s / 16 s
 *     (`backoffMs`), or Retry-After when the function sends one (capped at
 *     60 s), up to `maxRetries` times.
 *   546 (worker limit) or 413: a batch of several texts is split in half and
 *     the halves retried; a single text that still fails fails the call.
 *   400, 401, 403 and any other answer: EmbedError at once, no retry.
 * A 200 is checked: one embedding per text, each 384 finite numbers.
 *
 * A failed embed() rejects with EmbedError; there is no partial result.
 * Texts may be resume text (CLAUDE.md rule 8): they are never logged, never
 * put in an error message, and the response body of an error is not read
 * into one. `log` gets counts, statuses and timings only.
 */

export const EMBEDDING_DIMENSIONS = 384;
const MAX_RETRY_AFTER_MS = 60_000;

export class EmbedError extends Error {
  constructor(message, { status = 0, reason = 'error', cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'EmbedError';
    this.status = status;
    this.reason = reason;
  }
}

/** Where to call and with which key, from an environment. null when either is missing. */
export function resolveEmbedConfig(env = process.env) {
  const key = env?.SUPABASE_SERVICE_ROLE_KEY;
  const base = env?.SUPABASE_URL;
  const url = env?.EMBED_URL || (base ? `${String(base).replace(/\/+$/, '')}/functions/v1/embed` : '');
  if (!url || !key) return null;
  return { url, key };
}

function parseRetryAfter(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

function validVector(v) {
  return Array.isArray(v) && v.length === EMBEDDING_DIMENSIONS && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

export function createEmbedClient({
  url,
  key,
  fetch = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  batchSize = 16,
  concurrency = 4,
  timeoutMs = 60_000,
  maxRetries = 3,
  backoffMs = [1000, 4000, 16000],
  log,
} = {}) {
  if (typeof url !== 'string' || !url) throw new TypeError('createEmbedClient: url is required');
  if (typeof key !== 'string' || !key) throw new TypeError('createEmbedClient: key is required');
  const size = Math.max(1, Math.floor(batchSize) || 1);
  const width = Math.max(1, Math.floor(concurrency) || 1);
  const counts = { invocations: 0, texts: 0, retries: 0, splits: 0, failures: 0 };

  // One request. Returns { status, embeddings?, retryAfterMs? }; throws only
  // on network failure or timeout (as a { transient } marker).
  async function post(batch) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    // A fetch that ignores its signal must not hang the run.
    const aborted = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    aborted.catch(() => {});
    counts.invocations += 1;
    try {
      const res = await Promise.race([
        fetch(url, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, apikey: key },
          body: JSON.stringify({ texts: batch }),
        }),
        aborted,
      ]);
      const status = res?.status;
      if (typeof status !== 'number') return { transient: 'network' };
      if (status >= 200 && status < 300) {
        let body;
        try {
          body = await Promise.race([res.json(), aborted]);
        } catch {
          if (timedOut) return { transient: 'timeout' };
          return { status, embeddings: null };
        }
        return { status, embeddings: body?.embeddings };
      }
      try {
        res.body?.cancel?.().catch?.(() => {});
      } catch {
        // best effort
      }
      return { status, retryAfterMs: parseRetryAfter(res.headers?.get?.('retry-after')) };
    } catch {
      return { transient: timedOut ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  function fail(message, status, reason) {
    counts.failures += 1;
    return new EmbedError(message, { status, reason });
  }

  async function sendBatch(batch) {
    for (let attempt = 0; ; attempt += 1) {
      const r = await post(batch);
      let wait;
      if (r.transient || r.status === 429 || (r.status >= 500 && r.status !== 546)) {
        if (attempt >= maxRetries) {
          throw fail(`embed function unavailable (${r.transient ?? r.status})`, r.status ?? 0, r.transient ?? 'server');
        }
        wait = backoffMs[Math.min(attempt, backoffMs.length - 1)];
        if (r.retryAfterMs != null) wait = Math.min(r.retryAfterMs, MAX_RETRY_AFTER_MS);
        counts.retries += 1;
        log?.warn?.('embed retry', { status: r.status ?? r.transient, attempt: attempt + 1, texts: batch.length, waitMs: wait });
        await sleep(wait);
        continue;
      }
      if (r.status === 546 || r.status === 413) {
        if (batch.length <= 1) throw fail(`embed function refused a single text (${r.status})`, r.status, 'too_large');
        counts.splits += 1;
        log?.warn?.('embed batch split', { status: r.status, texts: batch.length });
        const mid = Math.ceil(batch.length / 2);
        const first = await sendBatch(batch.slice(0, mid));
        const second = await sendBatch(batch.slice(mid));
        return [...first, ...second];
      }
      if (r.status >= 200 && r.status < 300) {
        const list = r.embeddings;
        if (!Array.isArray(list) || list.length !== batch.length || !list.every(validVector)) {
          throw fail('embed function returned an invalid response', r.status, 'invalid_response');
        }
        counts.texts += batch.length;
        return list;
      }
      const reason = r.status === 401 || r.status === 403 ? 'unauthorized' : 'rejected';
      throw fail(`embed function answered ${r.status}`, r.status, reason);
    }
  }

  async function embed(texts) {
    if (!Array.isArray(texts) || !texts.every((t) => typeof t === 'string')) {
      throw new EmbedError('embed: texts must be an array of strings', { reason: 'bad_input' });
    }
    const batches = [];
    for (let i = 0; i < texts.length; i += size) batches.push(texts.slice(i, i + size));
    const results = new Array(batches.length);
    let next = 0;
    let failed = null;
    const worker = async () => {
      while (!failed && next < batches.length) {
        const at = next;
        next += 1;
        try {
          results[at] = await sendBatch(batches[at]);
        } catch (err) {
          failed ??= err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(width, batches.length) }, worker));
    if (failed) throw failed;
    return results.flat();
  }

  return { embed, stats: () => ({ ...counts }) };
}
