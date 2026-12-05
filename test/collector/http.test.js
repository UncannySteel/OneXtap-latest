/**
 * collector/http.js: headers, retries and back-off, 404 memory, concurrency
 * caps, and the never-throws guarantee. Fetch and sleep are fakes; no network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createHttpClient, USER_AGENT } from '../../collector/http.js';

const URL1 = 'https://api.example.com/jobs';

function response(status, body = '{}', headers = {}) {
  return {
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

/** fetch fake that plays back a script: a response, or an Error to throw. */
function scripted(steps) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (step instanceof Error) throw step;
    return step;
  };
  fetch.calls = calls;
  return fetch;
}

function fakeSleep() {
  const waits = [];
  const sleep = async (ms) => {
    waits.push(ms);
  };
  sleep.waits = waits;
  return sleep;
}

function client(fetch, extra = {}) {
  const sleep = extra.sleep ?? fakeSleep();
  return { http: createHttpClient({ fetch, sleep, ...extra }), sleep };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('sends the exact User-Agent and Accept headers and an AbortSignal', async () => {
  const fetch = scripted([response(200, { a: 1 })]);
  const { http } = client(fetch);
  await http.getJson(URL1);
  assert.equal(fetch.calls[0].url, URL1);
  assert.equal(USER_AGENT, 'OneXTapJobCollector/1.0 (+https://www.onextap.com/contact/)');
  assert.equal(fetch.calls[0].init.headers['User-Agent'], USER_AGENT);
  assert.equal(fetch.calls[0].init.headers.Accept, 'application/json');
  assert.ok(fetch.calls[0].init.signal instanceof AbortSignal);
});

test('200 JSON resolves ok with data after one attempt', async () => {
  const { http } = client(scripted([response(200, { jobs: [1, 2] })]));
  const r = await http.getJson(URL1);
  assert.deepEqual(r, { ok: true, status: 200, data: { jobs: [1, 2] }, attempts: 1 });
});

test('404 is not retried and is remembered per exact URL', async () => {
  const fetch = scripted([response(404, 'nope')]);
  const { http, sleep } = client(fetch);
  const first = await http.getJson(URL1);
  assert.deepEqual(first, { ok: false, status: 404, reason: 'not_found', attempts: 1 });
  assert.deepEqual(sleep.waits, []);

  const second = await http.getJson(URL1);
  assert.deepEqual(second, { ok: false, status: 404, reason: 'not_found', attempts: 0 });
  assert.equal(fetch.calls.length, 1);

  await http.getJson(`${URL1}?page=2`);
  assert.equal(fetch.calls.length, 2);
});

test('500, 500, 200 succeeds after sleeping 1000 then 4000', async () => {
  const { http, sleep } = client(scripted([response(500), response(500), response(200, { ok: 1 })]));
  const r = await http.getJson(URL1);
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 3);
  assert.deepEqual(sleep.waits, [1000, 4000]);
});

test('503 four times gives reason server after 4 attempts', async () => {
  const fetch = scripted([response(503)]);
  const { http, sleep } = client(fetch);
  const r = await http.getJson(URL1);
  assert.deepEqual(r, { ok: false, status: 503, reason: 'server', attempts: 4 });
  assert.deepEqual(sleep.waits, [1000, 4000, 16000]);
  assert.equal(fetch.calls.length, 4);
});

test('backoffMs shorter than maxRetries reuses its last entry', async () => {
  const { http, sleep } = client(scripted([response(500)]), { backoffMs: [10, 20] });
  await http.getJson(URL1);
  assert.deepEqual(sleep.waits, [10, 20, 20]);
});

test('Retry-After in seconds replaces the backoff', async () => {
  const { http, sleep } = client(
    scripted([response(429, '', { 'retry-after': '7' }), response(200, { ok: 1 })]),
  );
  const r = await http.getJson(URL1);
  assert.equal(r.ok, true);
  assert.deepEqual(sleep.waits, [7000]);
});

test('Retry-After as an HTTP date is measured against the injected now', async () => {
  const base = Date.parse('2026-01-01T00:00:00Z');
  const date = new Date(base + 12_000).toUTCString();
  const { http, sleep } = client(
    scripted([response(503, '', { 'retry-after': date }), response(200, { ok: 1 })]),
    { now: () => base },
  );
  await http.getJson(URL1);
  assert.deepEqual(sleep.waits, [12_000]);
});

test('Retry-After date in the past waits 0; garbage falls back to backoff', async () => {
  const base = Date.parse('2026-01-01T00:00:00Z');
  const past = new Date(base - 5000).toUTCString();
  const a = client(scripted([response(429, '', { 'retry-after': past }), response(200)]), { now: () => base });
  await a.http.getJson(URL1);
  assert.deepEqual(a.sleep.waits, [0]);

  const b = client(scripted([response(429, '', { 'retry-after': 'soon-ish' }), response(200)]));
  await b.http.getJson(URL1);
  assert.deepEqual(b.sleep.waits, [1000]);
});

test('Retry-After is capped at maxRetryAfterMs', async () => {
  const { http, sleep } = client(scripted([response(429, '', { 'retry-after': '3600' }), response(200)]));
  await http.getJson(URL1);
  assert.deepEqual(sleep.waits, [60_000]);
});

test('429 four times gives rate_limited', async () => {
  const { http } = client(scripted([response(429)]));
  const r = await http.getJson(URL1);
  assert.deepEqual(r, { ok: false, status: 429, reason: 'rate_limited', attempts: 4 });
});

test('400 and 403 are http failures with no retry', async () => {
  for (const status of [400, 403]) {
    const fetch = scripted([response(status)]);
    const { http, sleep } = client(fetch);
    const r = await http.getJson(URL1);
    assert.deepEqual(r, { ok: false, status, reason: 'http', attempts: 1 });
    assert.equal(fetch.calls.length, 1);
    assert.deepEqual(sleep.waits, []);
  }
});

test('unread bodies are cancelled on non-2xx, never on 2xx, and cancel failures are harmless', async () => {
  const withBody = (status, cancel) => {
    const res = response(status, '{}');
    res.body = { cancel };
    return res;
  };
  for (const status of [404, 503, 400]) {
    let cancelled = 0;
    const { http } = client(scripted([withBody(status, async () => { cancelled += 1; })]), { maxRetries: 0 });
    const r = await http.getJson(`${URL1}/${status}`);
    assert.equal(r.ok, false);
    assert.equal(cancelled, 1, `status ${status}`);
  }

  let okCancelled = 0;
  const ok = client(scripted([withBody(200, async () => { okCancelled += 1; })]));
  assert.equal((await ok.http.getJson(URL1)).ok, true);
  assert.equal(okCancelled, 0);

  const throwing = client(scripted([withBody(400, () => { throw new Error('boom'); })]));
  assert.equal((await throwing.http.getJson(URL1)).reason, 'http');
  const rejecting = client(scripted([withBody(400, () => Promise.reject(new Error('boom')))]));
  assert.equal((await rejecting.http.getJson(URL1)).reason, 'http');
  await tick();
});

test('2xx with a non-JSON body is a parse failure with no retry', async () => {
  const fetch = scripted([response(200, 'not json')]);
  const { http, sleep } = client(fetch);
  const r = await http.getJson(URL1);
  assert.deepEqual(r, { ok: false, status: 200, reason: 'parse', attempts: 1 });
  assert.equal(fetch.calls.length, 1);
  assert.deepEqual(sleep.waits, []);
});

test('transport errors: four failures give network, one failure then 200 is ok', async () => {
  const fail = scripted([new TypeError('fetch failed')]);
  const a = client(fail);
  const r = await a.http.getJson(URL1);
  assert.deepEqual(r, { ok: false, status: 0, reason: 'network', attempts: 4 });
  assert.equal(fail.calls.length, 4);

  const b = client(scripted([new TypeError('fetch failed'), response(200, { x: 1 })]));
  const ok = await b.http.getJson(URL1);
  assert.equal(ok.ok, true);
  assert.deepEqual(b.sleep.waits, [1000]);
});

test('timeout aborts the signal, is retried, and ends as reason timeout', async () => {
  const signals = [];
  const fetch = (url, { signal }) => {
    signals.push(signal);
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };
  const { http, sleep } = client(fetch, { timeoutMs: 25, maxRetries: 2 });
  const r = await http.getJson(URL1);
  assert.deepEqual(r, { ok: false, status: 0, reason: 'timeout', attempts: 3 });
  assert.equal(signals.length, 3);
  assert.ok(signals.every((s) => s.aborted));
  assert.deepEqual(sleep.waits, [1000, 4000]);
});

test('a fetch that ignores its signal still times out and frees the slot', async () => {
  const { http } = client(() => new Promise(() => {}), { timeoutMs: 10, maxRetries: 0, perHost: 1 });
  const first = await http.getJson(URL1);
  assert.equal(first.reason, 'timeout');
  const second = await http.getJson(`${URL1}2`);
  assert.equal(second.reason, 'timeout');
});

/** Fetch whose responses are released by the test; tracks in-flight counts. */
function deferredFetch() {
  const state = { inflight: 0, max: 0, byHost: {}, maxByHost: {}, pending: [], sent: 0 };
  const fetch = (url) => {
    const host = new URL(url).hostname;
    state.sent += 1;
    state.inflight += 1;
    state.byHost[host] = (state.byHost[host] || 0) + 1;
    state.max = Math.max(state.max, state.inflight);
    state.maxByHost[host] = Math.max(state.maxByHost[host] || 0, state.byHost[host]);
    return new Promise((resolve) => {
      state.pending.push(() => {
        state.inflight -= 1;
        state.byHost[host] -= 1;
        resolve(response(200, { url }));
      });
    });
  };
  return { fetch, state };
}

async function drain(state, promises) {
  let done = false;
  Promise.all(promises).then(() => {
    done = true;
  });
  while (!done) {
    await tick();
    const batch = state.pending.splice(0);
    batch.forEach((release) => release());
  }
}

function thirtyUrls() {
  const hosts = ['a.example.com', 'b.example.com', 'c.example.com'];
  return Array.from({ length: 30 }, (_, i) => `https://${hosts[i % 3]}/jobs/${i}`);
}

test('never more than perHost in flight per hostname; all 30 resolve', async () => {
  const { fetch, state } = deferredFetch();
  const { http } = client(fetch, { perHost: 2, total: 8 });
  const calls = thirtyUrls().map((u) => http.getJson(u));
  await tick();
  assert.equal(state.sent, 6, 'two per host should be in flight before any resolves');
  await drain(state, calls);
  const results = await Promise.all(calls);
  assert.ok(results.every((r) => r.ok));
  assert.ok(Object.values(state.maxByHost).every((m) => m <= 2));
  assert.equal(Object.values(state.maxByHost).length, 3);
});

test('the global cap binds when total is lower than hosts times perHost', async () => {
  const { fetch, state } = deferredFetch();
  const { http } = client(fetch, { perHost: 2, total: 4 });
  const calls = thirtyUrls().map((u) => http.getJson(u));
  await tick();
  assert.equal(state.sent, 4);
  await drain(state, calls);
  const results = await Promise.all(calls);
  assert.equal(results.length, 30);
  assert.ok(results.every((r) => r.ok));
  assert.equal(state.max, 4);
  assert.ok(Object.values(state.maxByHost).every((m) => m <= 2));
});

test('slots are released during backoff so a queued request can go', async () => {
  const sent = [];
  const fetch = async (url) => {
    sent.push(url);
    return url.endsWith('/a') ? response(503) : response(200, { ok: 1 });
  };
  let releaseSleep;
  const sleeping = new Promise((resolve) => {
    releaseSleep = resolve;
  });
  let sleepStarted = false;
  const sleep = async () => {
    sleepStarted = true;
    await sleeping;
  };
  const http = createHttpClient({ fetch, sleep, perHost: 1, total: 1, maxRetries: 1 });

  const a = http.getJson('https://h.example.com/a');
  while (!sleepStarted) await tick();
  // A is asleep between attempts; B must be able to run on the same host.
  const b = await http.getJson('https://h.example.com/b');
  assert.equal(b.ok, true);
  assert.deepEqual(sent, ['https://h.example.com/a', 'https://h.example.com/b']);

  releaseSleep();
  const ra = await a;
  assert.equal(ra.reason, 'server');
  assert.equal(ra.attempts, 2);
});

test('never throws: null response, response without text(), invalid URL', async () => {
  const a = client(async () => null);
  const r1 = await a.http.getJson(URL1);
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'network');

  const b = client(async () => ({ status: 200 }));
  const r2 = await b.http.getJson(URL1);
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'network');

  const fetch = scripted([response(200)]);
  const c = client(fetch);
  for (const bad of ['not a url', '', undefined, null, 42]) {
    const r = await c.http.getJson(bad);
    assert.deepEqual(r, { ok: false, status: 0, reason: 'network', attempts: 0 });
  }
  assert.equal(fetch.calls.length, 0);
});

test('stats counts requests, retries, notFound and per-host requests', async () => {
  const fetch = scripted([response(500), response(200, { a: 1 }), response(404), response(200, { b: 1 })]);
  const { http } = client(fetch);
  await http.getJson('https://one.example.com/x'); // 500 then 200
  await http.getJson('https://two.example.com/missing'); // 404
  await http.getJson('https://two.example.com/missing'); // remembered, no request
  await http.getJson('https://two.example.com/y'); // 200

  const s = http.stats();
  assert.deepEqual(s, {
    requests: 4,
    retries: 1,
    notFound: 1,
    byHost: { 'one.example.com': 2, 'two.example.com': 2 },
  });
  s.byHost['one.example.com'] = 99;
  assert.equal(http.stats().byHost['one.example.com'], 2);
});
