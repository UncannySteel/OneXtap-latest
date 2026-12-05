/**
 * Polite JSON-over-HTTP client for the job collector.
 *
 * The collector hits public ATS and job-board endpoints from one machine, so
 * the rules are about not being a bad neighbour: an honest User-Agent with a
 * contact URL, a small cap on concurrent requests per host and overall,
 * back-off on 429/5xx (honouring Retry-After), and never asking again for a
 * URL that already said 404.
 *
 * getJson() never throws; callers branch on `ok` and `reason` instead. All
 * time and I/O (fetch, sleep, now) are injectable so tests run without a
 * network or real waiting.
 */

export const USER_AGENT = 'OneXTapJobCollector/1.0 (+https://www.onextap.com/contact/)';

/** FIFO counting semaphore. */
function createSemaphore(limit) {
  let free = limit;
  const waiting = [];
  return {
    acquire() {
      if (free > 0) {
        free -= 1;
        return Promise.resolve();
      }
      return new Promise((resolve) => waiting.push(resolve));
    },
    release() {
      // Hand the slot straight to the next waiter; `free` only grows when
      // nobody is queued.
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    },
  };
}

/** Retry-After → milliseconds, or null when absent or unparseable. */
function parseRetryAfter(value, now) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - now());
}

/**
 * @param {object} [options]
 * @returns {{ getJson(url: string): Promise<object>, stats(): object }}
 */
export function createHttpClient({
  fetch = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  timeoutMs = 20_000,
  maxRetries = 3,
  backoffMs = [1000, 4000, 16000],
  perHost = 2,
  total = 8,
  maxRetryAfterMs = 60_000,
} = {}) {
  const globalSlots = createSemaphore(total);
  const hostSlots = new Map();
  const notFoundUrls = new Set();
  const counts = { requests: 0, retries: 0, notFound: 0, byHost: {} };

  function slotsFor(host) {
    let sem = hostSlots.get(host);
    if (!sem) {
      sem = createSemaphore(perHost);
      hostSlots.set(host, sem);
    }
    return sem;
  }

  /**
   * One request plus its body read, under the per-attempt timeout.
   * Returns { done: result } or { retry: failure, retryAfterMs }.
   */
  async function attemptOnce(url, host) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    // A fetch that ignores its signal must not pin a slot forever.
    const aborted = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    aborted.catch(() => {});

    counts.requests += 1;
    counts.byHost[host] = (counts.byHost[host] || 0) + 1;

    try {
      const res = await Promise.race([
        fetch(url, {
          signal: controller.signal,
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        }),
        aborted,
      ]);
      const status = res.status;
      if (typeof status !== 'number') throw new TypeError('malformed response');

      if (status >= 200 && status < 300) {
        const text = await Promise.race([res.text(), aborted]);
        try {
          return { done: { ok: true, status, data: JSON.parse(text) } };
        } catch {
          return { done: { ok: false, status, reason: 'parse' } };
        }
      }
      // Nothing reads a non-2xx body; release the socket now instead of
      // leaving it to GC, since a run makes thousands of requests.
      try {
        res.body?.cancel?.().catch?.(() => {});
      } catch {
        // best effort
      }
      if (status === 404) return { done: { ok: false, status, reason: 'not_found' } };
      if (status === 429 || status >= 500) {
        const retryAfterMs = parseRetryAfter(res.headers?.get?.('retry-after'), now);
        return {
          retry: { status, reason: status === 429 ? 'rate_limited' : 'server' },
          retryAfterMs,
        };
      }
      return { done: { ok: false, status, reason: 'http' } };
    } catch {
      return { retry: { status: 0, reason: timedOut ? 'timeout' : 'network' }, retryAfterMs: null };
    } finally {
      clearTimeout(timer);
    }
  }

  async function run(url) {
    if (notFoundUrls.has(url)) {
      return { ok: false, status: 404, reason: 'not_found', attempts: 0 };
    }
    let host;
    try {
      host = new URL(url).hostname;
    } catch {
      return { ok: false, status: 0, reason: 'network', attempts: 0 };
    }
    const hostSem = slotsFor(host);

    let attempts = 0;
    for (let n = 0; ; n += 1) {
      // Host first, then global, so a request waiting on a busy host never
      // holds a global slot. Both are released before any backoff sleep.
      await hostSem.acquire();
      await globalSlots.acquire();
      let outcome;
      try {
        attempts += 1;
        outcome = await attemptOnce(url, host);
      } finally {
        globalSlots.release();
        hostSem.release();
      }

      if (outcome.done) {
        const result = outcome.done;
        if (result.ok) return { ...result, attempts };
        if (result.reason === 'not_found') {
          notFoundUrls.add(url);
          counts.notFound += 1;
        }
        return { ...result, attempts };
      }
      if (n >= maxRetries) return { ok: false, ...outcome.retry, attempts };

      let wait = backoffMs[Math.min(n, backoffMs.length - 1)];
      if (outcome.retryAfterMs !== null) wait = Math.min(outcome.retryAfterMs, maxRetryAfterMs);
      counts.retries += 1;
      await sleep(wait);
    }
  }

  async function getJson(url) {
    try {
      return await run(url);
    } catch {
      // Contract: never throws, whatever a stub or a bug does.
      return { ok: false, status: 0, reason: 'network', attempts: 0 };
    }
  }

  function stats() {
    return { ...counts, byHost: { ...counts.byHost } };
  }

  return { getJson, stats };
}
