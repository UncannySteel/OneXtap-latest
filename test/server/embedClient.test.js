import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmbedClient, EmbedError, resolveEmbedConfig } from '../../server/lib/embedClient.js';

const vec = (n = 0) => Array.from({ length: 384 }, (_, i) => (i === 0 ? n : 0.01));
const reply = (status, body, headers = {}) => new Response(
  body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

// Fake function: embeds text "t<n>" as a vector whose first number is n.
const okFor = (texts) => reply(200, { embeddings: texts.map((t) => vec(Number(t.slice(1)))) });
const texts = (n) => Array.from({ length: n }, (_, i) => `t${i}`);

function setup(handler, opts = {}) {
  const requests = [];
  const sleeps = [];
  const logs = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, init, texts: body.texts });
    return handler(body.texts, requests.length, init);
  };
  const log = { warn: (m, f) => logs.push({ m, f }), info: (m, f) => logs.push({ m, f }) };
  const client = createEmbedClient({
    url: 'https://p.supabase.co/functions/v1/embed', key: 'key-placeholder', fetch,
    sleep: async (ms) => { sleeps.push(ms); }, log, ...opts,
  });
  return { client, requests, sleeps, logs };
}

test('batches by batchSize and keeps the order of the texts', async () => {
  const { client, requests } = setup((t) => okFor(t), { batchSize: 4 });
  const out = await client.embed(texts(10));
  assert.deepEqual(requests.map((r) => r.texts.length), [4, 4, 2]);
  assert.deepEqual(out.map((v) => v[0]), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(client.stats(), { invocations: 3, texts: 10, retries: 0, splits: 0, failures: 0 });
});

test('sends the key and POST JSON; empty input makes no call', async () => {
  const { client, requests } = setup((t) => okFor(t));
  assert.deepEqual(await client.embed([]), []);
  assert.equal(requests.length, 0);
  await client.embed(['t1']);
  assert.equal(requests[0].init.method, 'POST');
  assert.equal(requests[0].init.headers.authorization, 'Bearer key-placeholder');
  await assert.rejects(client.embed('x'), EmbedError);
  await assert.rejects(client.embed([1]), EmbedError);
});

test('never more than `concurrency` requests in flight', async () => {
  let flying = 0;
  let peak = 0;
  const { client } = setup(async (t) => {
    flying += 1;
    peak = Math.max(peak, flying);
    await new Promise((r) => setTimeout(r, 3));
    flying -= 1;
    return okFor(t);
  }, { batchSize: 1, concurrency: 3 });
  const out = await client.embed(texts(12));
  assert.equal(peak, 3);
  assert.deepEqual(out.map((v) => v[0]), texts(12).map((_, i) => i));
});

test('429 and 5xx are retried on 1 s / 4 s / 16 s, then succeed', async () => {
  const codes = [503, 429, 500];
  const { client, sleeps } = setup((t, n) => (n <= 3 ? reply(codes[n - 1]) : okFor(t)));
  const out = await client.embed(['t5']);
  assert.equal(out[0][0], 5);
  assert.deepEqual(sleeps, [1000, 4000, 16000]);
  assert.deepEqual(client.stats(), { invocations: 4, texts: 1, retries: 3, splits: 0, failures: 0 });
});

test('retries run out: EmbedError with the status', async () => {
  const { client, requests } = setup(() => reply(503));
  await assert.rejects(client.embed(['t1']), (e) => e instanceof EmbedError && e.status === 503);
  assert.equal(requests.length, 4);
  assert.equal(client.stats().failures, 1);
});

test('Retry-After (seconds or date) is honoured, capped at 60 s', async () => {
  const answers = [reply(429, undefined, { 'retry-after': '7' }), reply(503, undefined, { 'retry-after': '3600' }),
    reply(429, undefined, { 'retry-after': new Date(Date.now() + 5000).toUTCString() })];
  const { client, sleeps } = setup((t, n) => (n <= 3 ? answers[n - 1] : okFor(t)));
  await client.embed(['t1']);
  assert.equal(sleeps[0], 7000);
  assert.equal(sleeps[1], 60_000);
  assert.ok(sleeps[2] > 3000 && sleeps[2] <= 5000, String(sleeps[2]));
});

test('546 halves the batch down to single texts and keeps the order', async () => {
  // Anything over 2 texts is "too much work".
  const { client, requests } = setup((t) => (t.length > 2 ? reply(546) : okFor(t)), { batchSize: 8 });
  const out = await client.embed(texts(8));
  assert.deepEqual(out.map((v) => v[0]), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(requests.map((r) => r.texts.length), [8, 4, 2, 2, 4, 2, 2]);
  const s = client.stats();
  assert.equal(s.splits, 3);
  assert.equal(s.retries, 0);
  assert.equal(s.texts, 8);
});

test('413 splits too; a single text that still fails with 546 fails the call', async () => {
  const { client, requests } = setup((t) => (t.length > 1 ? reply(413) : (t[0] === 't2' ? reply(546) : okFor(t))), { batchSize: 4 });
  await assert.rejects(client.embed(texts(4)), (e) => e instanceof EmbedError && e.status === 546 && e.reason === 'too_large');
  assert.ok(requests.some((r) => r.texts.length === 1 && r.texts[0] === 't2'));
  assert.equal(client.stats().failures, 1);
});

test('400, 401 and 403 fail at once with no retry and no sleep', async () => {
  for (const status of [400, 401, 403]) {
    const { client, requests, sleeps } = setup(() => reply(status, { error: 'x' }));
    await assert.rejects(client.embed(['t1']), (e) => e instanceof EmbedError && e.status === status);
    assert.equal(requests.length, 1);
    assert.deepEqual(sleeps, []);
    assert.equal(client.stats().retries, 0);
  }
  const { client } = setup(() => reply(401));
  await assert.rejects(client.embed(['t1']), (e) => e.reason === 'unauthorized' && e.name === 'EmbedError');
});

test('a timeout aborts the request and is retried', async () => {
  let aborted = 0;
  const { client, sleeps } = setup((t, n, init) => {
    if (n > 1) return okFor(t);
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => { aborted += 1; reject(new Error('aborted')); }));
  }, { timeoutMs: 20 });
  const out = await client.embed(['t3']);
  assert.equal(out[0][0], 3);
  assert.equal(aborted, 1);
  assert.deepEqual(sleeps, [1000]);
});

test('a fetch that ignores its signal still times out; a network error is retried', async () => {
  const hang = setup(() => new Promise(() => {}), { timeoutMs: 10, maxRetries: 1 });
  await assert.rejects(hang.client.embed(['t1']), (e) => e instanceof EmbedError && e.reason === 'timeout');
  let n = 0;
  const net = setup((t) => { n += 1; if (n === 1) throw new TypeError('fetch failed'); return okFor(t); });
  assert.equal((await net.client.embed(['t1'])).length, 1);
  assert.equal(net.client.stats().retries, 1);
});

test('response validation: count, dimension, finite numbers, shape', async () => {
  const bads = [
    { embeddings: [] },
    { embeddings: [vec(), vec()] },
    { embeddings: [vec().slice(1)] },
    { embeddings: [[...vec().slice(1), 'x']] },
    { embeddings: [[...vec().slice(1), null]] },
    { embeddings: 'no' },
    {},
  ];
  for (const body of bads) {
    const { client, requests } = setup(() => reply(200, body));
    await assert.rejects(client.embed(['t1']), (e) => e instanceof EmbedError && e.reason === 'invalid_response');
    assert.equal(requests.length, 1, 'not retried');
  }
  const notJson = setup(() => new Response('<html>', { status: 200 }));
  await assert.rejects(notJson.client.embed(['t1']), EmbedError);
});

test('a failure in one batch rejects the call and stops starting new batches', async () => {
  const { client, requests } = setup((t) => (t[0] === 't0' ? reply(401) : okFor(t)), { batchSize: 1, concurrency: 1 });
  await assert.rejects(client.embed(texts(5)), EmbedError);
  assert.equal(requests.length, 1);
});

test('no text or key ever reaches the log or an error message', async () => {
  const secret = 'ZZ-RESUME-TEXT-ZZ';
  const { client, logs } = setup((t, n) => (n === 1 ? reply(503) : t.length > 1 ? reply(546) : okFor([`t1`])), { batchSize: 4 });
  await client.embed([secret, `${secret}2`, `${secret}3`, `${secret}4`]).catch(() => {});
  const bad = setup(() => reply(401));
  const err = await bad.client.embed([secret]).catch((e) => e);
  assert.ok(logs.length > 0);
  for (const dump of [JSON.stringify(logs), String(err.message), JSON.stringify(bad.logs), err.stack]) {
    assert.ok(!dump.includes(secret));
    assert.ok(!dump.includes('key-placeholder'));
  }
});

test('createEmbedClient needs a url and a key', () => {
  assert.throws(() => createEmbedClient({ key: 'k' }), TypeError);
  assert.throws(() => createEmbedClient({ url: 'u' }), TypeError);
});

test('resolveEmbedConfig: EMBED_URL wins, else SUPABASE_URL/functions/v1/embed, null without a key', () => {
  assert.deepEqual(resolveEmbedConfig({ EMBED_URL: 'http://e/x', SUPABASE_URL: 'https://p.co', SUPABASE_SERVICE_ROLE_KEY: 'k' }),
    { url: 'http://e/x', key: 'k' });
  assert.deepEqual(resolveEmbedConfig({ SUPABASE_URL: 'https://p.co/', SUPABASE_SERVICE_ROLE_KEY: 'k' }),
    { url: 'https://p.co/functions/v1/embed', key: 'k' });
  assert.equal(resolveEmbedConfig({ SUPABASE_URL: 'https://p.co' }), null);
  assert.equal(resolveEmbedConfig({ SUPABASE_SERVICE_ROLE_KEY: 'k' }), null);
  assert.equal(resolveEmbedConfig({}), null);
});
