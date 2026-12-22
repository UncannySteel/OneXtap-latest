import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fetchJobDetail } from '../../src/jobdetail/index.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/ats/${name}.json`, import.meta.url), 'utf8'));
const gh = fixture('greenhouse-figma').jobs[0];
const lever = fixture('lever-spotify')[0];
const ashby = fixture('ashby-ramp').jobs;

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// routes: url -> body object | status number | Error; records every url asked for
function stub(routes) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const r = routes[url];
    if (r instanceof Error) throw r;
    if (typeof r === 'number' || r === undefined) return new Response('', { status: r ?? 404 });
    return new Response(JSON.stringify(r));
  };
  return calls;
}

function assertDetail(d) {
  assert.equal(d.gone, false);
  assert.ok(d.title && d.url.startsWith('http'));
  assert.match(d.html, /<\w+/);
  assert.ok(!d.html.includes('&lt;p&gt;'));
  assert.ok(d.text.length > 0 && !/<\w+[^>]*>/.test(d.text));
}

const GH = (id) => `https://boards-api.greenhouse.io/v1/boards/figma/jobs/${id}`;
const LV = (host, id) => `https://${host}/v0/postings/spotify/${id}`;
const AB = 'https://api.ashbyhq.com/posting-api/job-board/ramp';

test('greenhouse detail', async () => {
  const calls = stub({ [GH(gh.id)]: gh });
  const d = await fetchJobDetail({ ats: 'greenhouse', slug: 'figma', externalId: String(gh.id) });
  assert.deepEqual(calls, [GH(gh.id)]);
  assertDetail(d);
});

test('lever detail', async () => {
  const calls = stub({ [LV('api.lever.co', lever.id)]: lever });
  assertDetail(await fetchJobDetail({ ats: 'lever', slug: 'spotify', externalId: lever.id }));
  assert.deepEqual(calls, [LV('api.lever.co', lever.id)]);
});

test('ashby detail', async () => {
  const calls = stub({ [AB]: { jobs: ashby } });
  assertDetail(await fetchJobDetail({ ats: 'ashby', slug: 'ramp', externalId: ashby[0].id }));
  assert.deepEqual(calls, [AB]);
});

test('404 is gone for each ATS, Lever only after the EU host also says 404', async () => {
  stub({});
  assert.deepEqual(await fetchJobDetail({ ats: 'greenhouse', slug: 'figma', externalId: '1' }), { gone: true });
  assert.deepEqual(await fetchJobDetail({ ats: 'ashby', slug: 'nope', externalId: 'x' }), { gone: true });
  const calls = stub({});
  assert.deepEqual(await fetchJobDetail({ ats: 'lever', slug: 'spotify', externalId: 'x' }), { gone: true });
  assert.deepEqual(calls, [LV('api.lever.co', 'x'), LV('api.eu.lever.co', 'x')]);
});

test('lever falls back to the EU host', async () => {
  stub({ [LV('api.eu.lever.co', lever.id)]: lever });
  assertDetail(await fetchJobDetail({ ats: 'lever', slug: 'spotify', externalId: lever.id }));
});

test('ashby board is fetched once for two ids; absent and unlisted ids are gone', async () => {
  const unlisted = { ...ashby[1], id: 'unlisted-1', isListed: false };
  const calls = stub({ ['https://api.ashbyhq.com/posting-api/job-board/once']: { jobs: [...ashby, unlisted] } });
  assertDetail(await fetchJobDetail({ ats: 'ashby', slug: 'once', externalId: ashby[0].id }));
  assertDetail(await fetchJobDetail({ ats: 'ashby', slug: 'once', externalId: ashby[1].id }));
  assert.deepEqual(await fetchJobDetail({ ats: 'ashby', slug: 'once', externalId: 'absent' }), { gone: true });
  assert.deepEqual(await fetchJobDetail({ ats: 'ashby', slug: 'once', externalId: 'unlisted-1' }), { gone: true });
  assert.equal(calls.length, 1);
});

test('a failed ashby board request is retried on the next call', async () => {
  stub({ 'https://api.ashbyhq.com/posting-api/job-board/retry': 500 });
  await assert.rejects(fetchJobDetail({ ats: 'ashby', slug: 'retry', externalId: 'a' }));
  stub({ 'https://api.ashbyhq.com/posting-api/job-board/retry': { jobs: ashby } });
  assertDetail(await fetchJobDetail({ ats: 'ashby', slug: 'retry', externalId: ashby[0].id }));
});

test('500 and network errors throw', async () => {
  stub({ [GH('1')]: 500 });
  await assert.rejects(fetchJobDetail({ ats: 'greenhouse', slug: 'figma', externalId: '1' }));
  stub({ [GH('1')]: new TypeError('network') });
  await assert.rejects(fetchJobDetail({ ats: 'greenhouse', slug: 'figma', externalId: '1' }));
});

test('bad ats, slug or id throw before any request', async () => {
  const calls = stub({});
  for (const ref of [
    { ats: 'toString', slug: 'figma', externalId: '1' },
    { ats: 'greenhouse', slug: '../x', externalId: '1' },
    { ats: 'greenhouse', slug: 'figma', externalId: '1/../2' },
  ]) await assert.rejects(fetchJobDetail(ref), /invalid job reference/);
  assert.equal(calls.length, 0);
});
