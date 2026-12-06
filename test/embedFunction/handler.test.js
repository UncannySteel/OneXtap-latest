import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmbedHandler } from '../../supabase/functions/embed/handler.js';

const KEY = 'service-key-placeholder';
const SECRET = 'secret-key-two';
const SECRET_TEXT = 'ZZ-RESUME-TEXT-ZZ';

function setup(opts = {}) {
  const calls = [];
  const logs = [];
  const handler = createEmbedHandler({
    embedOne: opts.embedOne ?? (async (t) => { calls.push(t); return new Float32Array(384).fill(0.5); }),
    keys: opts.keys ?? [KEY, SECRET, '', undefined],
    log: (msg, fields) => logs.push({ msg, fields }),
    ...opts.extra,
  });
  const send = (body, { method = 'POST', headers = { authorization: `Bearer ${KEY}` }, raw } = {}) => handler(new Request('http://x.test/embed', {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: method === 'GET' ? undefined : (raw ?? JSON.stringify(body)),
  }));
  return { calls, logs, send };
}

test('405 for anything but POST', async () => {
  const { send } = setup();
  const res = await send(undefined, { method: 'GET' });
  assert.equal(res.status, 405);
  assert.deepEqual(await res.json(), { error: 'method not allowed' });
});

test('401 without a key, with a wrong key, with an empty key; embedOne never runs', async () => {
  const { send, calls } = setup({ keys: [KEY, ''] });
  for (const headers of [{}, { authorization: 'Bearer nope' }, { apikey: 'nope' }, { authorization: 'Bearer ' }, { apikey: '' },
    { authorization: KEY }, { authorization: `Basic ${KEY}` }]) {
    const res = await send({ texts: ['a'] }, { headers });
    assert.equal(res.status, 401, JSON.stringify(headers));
  }
  assert.equal(calls.length, 0);
});

test('accepts Bearer or apikey, either configured key', async () => {
  const { send } = setup();
  for (const headers of [{ authorization: `Bearer ${KEY}` }, { apikey: KEY }, { authorization: `bearer ${SECRET}` }, { apikey: SECRET }]) {
    assert.equal((await send({ texts: ['a'] }, { headers })).status, 200, JSON.stringify(headers));
  }
});

test('keys that share a prefix or differ in length are not accepted', async () => {
  const { send } = setup({ keys: ['abcdef'] });
  for (const k of ['abcde', 'abcdefg', 'abcdeX', 'ABCDEF']) {
    assert.equal((await send({ texts: ['a'] }, { headers: { apikey: k } })).status, 401, k);
  }
  assert.equal((await send({ texts: ['a'] }, { headers: { apikey: 'abcdef' } })).status, 200);
});

test('no configured keys means nothing is accepted', async () => {
  const { send } = setup({ keys: [] });
  assert.equal((await send({ texts: ['a'] }, { headers: { apikey: '' } })).status, 401);
  assert.equal((await send({ texts: ['a'] }, { headers: { apikey: 'x' } })).status, 401);
});

test('400 for bad bodies', async () => {
  const { send, calls } = setup({ extra: { maxTexts: 3 } });
  const bad = [
    { raw: 'not json' }, { raw: '' }, { body: null }, { body: {} }, { body: { texts: 'a' } }, { body: { texts: [] } },
    { body: { texts: ['a', 'b', 'c', 'd'] } }, { body: { texts: ['a', 1] } }, { body: { texts: [null] } },
  ];
  for (const b of bad) {
    const res = await send(b.body, { raw: b.raw });
    assert.equal(res.status, 400, JSON.stringify(b));
    assert.ok((await res.json()).error);
  }
  assert.equal(calls.length, 0);
});

test('413 when the body is over 1 MB, by actual size', async () => {
  const { send, calls } = setup();
  const big = JSON.stringify({ texts: ['x'.repeat(1024 * 1024 + 10)] });
  assert.equal((await send(null, { raw: big })).status, 413);
  assert.equal(calls.length, 0);
});

test('embeds sequentially, in order, as plain arrays of numbers', async () => {
  let running = 0;
  let peak = 0;
  const seen = [];
  const { send } = setup({
    embedOne: async (t) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 2));
      running -= 1;
      seen.push(t);
      return new Float32Array(384).fill(seen.length);
    },
  });
  const res = await send({ texts: ['a', 'b', 'c'] });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/json/);
  const body = await res.json();
  assert.equal(peak, 1);
  assert.deepEqual(seen, ['a', 'b', 'c']);
  assert.equal(body.embeddings.length, 3);
  assert.ok(body.embeddings.every((e) => Array.isArray(e) && e.length === 384));
  assert.deepEqual(body.embeddings.map((e) => e[0]), [1, 2, 3]);
});

test('each text is cut to maxChars', async () => {
  const { send, calls } = setup({ extra: { maxChars: 10 } });
  await send({ texts: ['abcdefghijklmnop', 'short'] });
  assert.deepEqual(calls, ['abcdefghij', 'short']);
  const d = setup();
  await d.send({ texts: ['y'.repeat(9000)] });
  assert.equal(d.calls[0].length, 8000);
});

test('an embedOne error is a bare 500 that echoes nothing', async () => {
  const { send, logs } = setup({ embedOne: async () => { throw new Error(`model blew up on ${SECRET_TEXT}`); } });
  const res = await send({ texts: [SECRET_TEXT] });
  assert.equal(res.status, 500);
  const raw = await res.text();
  assert.deepEqual(JSON.parse(raw), { error: 'embedding failed' });
  assert.ok(!raw.includes(SECRET_TEXT));
  assert.ok(!JSON.stringify(logs).includes(SECRET_TEXT));
});

test('log gets counts only: no text, no key', async () => {
  const { send, logs } = setup();
  await send({ texts: [SECRET_TEXT, 'b'] });
  await send({ texts: [] });
  await send({ texts: [SECRET_TEXT] }, { headers: { authorization: 'Bearer wrong-key-value' } });
  assert.ok(logs.length >= 3);
  const dump = JSON.stringify(logs);
  for (const s of [SECRET_TEXT, KEY, SECRET, 'wrong-key-value']) assert.ok(!dump.includes(s), s);
  assert.equal(logs.find((l) => l.msg === 'embed ok').fields.texts, 2);
});

test('works without a log, and a throwing log does not break the request', async () => {
  const h = createEmbedHandler({ embedOne: async () => [1], keys: [KEY] });
  const req = () => new Request('http://x', { method: 'POST', headers: { apikey: KEY }, body: '{"texts":["a"]}' });
  assert.equal((await h(req())).status, 200);
  const h2 = createEmbedHandler({ embedOne: async () => [1], keys: [KEY], log: () => { throw new Error('x'); } });
  assert.equal((await h2(req())).status, 200);
});
