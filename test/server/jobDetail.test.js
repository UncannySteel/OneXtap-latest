// createJobDetailService with a fake db, fake sources and a clock the test
// owns: statuses, marking inactive, the one-hour cache, Ashby's board cache.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createJobDetailService, createJobDetailDb } from '../../server/lib/jobDetail.js';
import { fetchPosting as ashbyFetch, postingHtml as ashbyHtml } from '../../collector/sources/ashby.js';

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';

function setup({ jobs, fetchPosting, overrides = {} } = {}) {
  const clock = { t: 1_000_000 };
  const marked = [];
  const reads = [];
  const fetched = [];
  const db = {
    async getJob(id) {
      reads.push(id);
      if (jobs instanceof Error) throw jobs;
      return jobs[id] ?? null;
    },
    async markInactive(id) {
      if (overrides.markFails) throw new Error('db down');
      marked.push(id);
    },
  };
  const sources = {
    greenhouse: {
      fetchPosting: async (http, slug, externalId) => {
        fetched.push({ slug, externalId });
        return fetchPosting(http, slug, externalId);
      },
      postingHtml: (posting) => posting.html,
    },
  };
  const service = createJobDetailService({ db, sources, http: overrides.http ?? {}, now: () => clock.t, ...overrides.service });
  return { service, clock, marked, reads, fetched };
}

const row = (extra = {}) => ({ id: ID, title: 'Backend Engineer', apply_url: 'https://boards.example/apply/1', external_id: '77', is_active: true, ats: 'greenhouse', slug: 'acme', ...extra });
const goodFetch = async () => ({ ok: true, posting: { html: '<p onclick="x()">Hello <script>alert(1)</script><b>world</b></p>' } });

test('200: id, title, apply_url and sanitized html', async () => {
  const { service, fetched } = setup({ jobs: { [ID]: row() }, fetchPosting: goodFetch });
  const res = await service.getDetail(ID);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { id: ID, title: 'Backend Engineer', apply_url: 'https://boards.example/apply/1', html: '<p>Hello <b>world</b></p>' });
  assert.deepEqual(fetched, [{ slug: 'acme', externalId: '77' }]);
});

test('404 when there is no such job; nothing is fetched', async () => {
  const { service, fetched } = setup({ jobs: {}, fetchPosting: goodFetch });
  assert.equal((await service.getDetail(ID)).status, 404);
  assert.deepEqual(fetched, []);
});

test('410 for a job already inactive, without asking the ATS', async () => {
  const { service, fetched, marked } = setup({ jobs: { [ID]: row({ is_active: false }) }, fetchPosting: goodFetch });
  assert.equal((await service.getDetail(ID)).status, 410);
  assert.deepEqual(fetched, []);
  assert.deepEqual(marked, []);
});

test('not_found at the ATS: the job is marked inactive and the answer is 410, not cached as a success', async () => {
  let calls = 0;
  const { service, marked } = setup({
    jobs: { [ID]: row() },
    fetchPosting: async () => {
      calls += 1;
      return { ok: false, reason: 'not_found', status: 404 };
    },
  });
  const res = await service.getDetail(ID);
  assert.equal(res.status, 410);
  assert.deepEqual(marked, [ID]);
  await service.getDetail(ID);
  assert.equal(calls, 2, 'a 410 is not cached');
});

test('a failure to mark inactive does not change the 410', async () => {
  const { service } = setup({
    jobs: { [ID]: row() },
    fetchPosting: async () => ({ ok: false, reason: 'not_found', status: 404 }),
    overrides: { markFails: true },
  });
  assert.equal((await service.getDetail(ID)).status, 410);
});

test('other fetch failures are 502 and mark nothing', async () => {
  for (const result of [
    { ok: false, reason: 'server', status: 503 },
    { ok: false, reason: 'rate_limited', status: 429 },
    { ok: false, reason: 'timeout', status: 0 },
    { ok: false, reason: 'parse', status: 200 },
    { ok: false, reason: 'invalid_id', status: 0 },
  ]) {
    const { service, marked } = setup({ jobs: { [ID]: row() }, fetchPosting: async () => result });
    const res = await service.getDetail(ID);
    assert.equal(res.status, 502, result.reason);
    assert.match(res.body.error, /\S/);
    assert.deepEqual(marked, []);
  }
  const thrown = setup({ jobs: { [ID]: row() }, fetchPosting: async () => { throw new Error('boom'); } });
  assert.equal((await thrown.service.getDetail(ID)).status, 502);
  assert.deepEqual(thrown.marked, []);
});

test('a database failure is 502; an unknown ats or missing slug is 502', async () => {
  assert.equal((await setup({ jobs: new Error('down'), fetchPosting: goodFetch }).service.getDetail(ID)).status, 502);
  assert.equal((await setup({ jobs: { [ID]: row({ ats: 'workday' }) }, fetchPosting: goodFetch }).service.getDetail(ID)).status, 502);
  assert.equal((await setup({ jobs: { [ID]: row({ ats: 'constructor' }) }, fetchPosting: goodFetch }).service.getDetail(ID)).status, 502);
  assert.equal((await setup({ jobs: { [ID]: row({ slug: null }) }, fetchPosting: goodFetch }).service.getDetail(ID)).status, 502);
});

test('successes are cached for an hour, then fetched again', async () => {
  let calls = 0;
  const { service, clock, reads } = setup({
    jobs: { [ID]: row() },
    fetchPosting: async () => {
      calls += 1;
      return { ok: true, posting: { html: `<p>v${calls}</p>` } };
    },
  });
  assert.equal((await service.getDetail(ID)).body.html, '<p>v1</p>');
  clock.t += 3_599_000;
  assert.equal((await service.getDetail(ID)).body.html, '<p>v1</p>');
  assert.equal(calls, 1);
  assert.equal(reads.length, 1, 'a hit reads nothing');
  clock.t += 2_000;
  assert.equal((await service.getDetail(ID)).body.html, '<p>v2</p>');
  assert.equal(calls, 2);
});

test('concurrent requests for one job share one fetch', async () => {
  let calls = 0;
  const { service } = setup({
    jobs: { [ID]: row() },
    fetchPosting: async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return { ok: true, posting: { html: '<p>x</p>' } };
    },
  });
  const all = await Promise.all([service.getDetail(ID), service.getDetail(ID), service.getDetail(ID)]);
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200]);
  assert.equal(calls, 1);
});

test('the cache is bounded: the oldest entry goes first', async () => {
  const jobs = { [ID]: row({ id: ID }), [ID2]: row({ id: ID2, external_id: '78' }) };
  let calls = 0;
  const { service } = setup({
    jobs,
    fetchPosting: async () => ((calls += 1), { ok: true, posting: { html: '<p>x</p>' } }),
    overrides: { service: { maxCache: 1 } },
  });
  await service.getDetail(ID);
  await service.getDetail(ID2);
  await service.getDetail(ID2);
  assert.equal(calls, 2);
  await service.getDetail(ID);
  assert.equal(calls, 3, 'the first was evicted');
});

test('the html is capped at the sanitizer limit and hostile markup never reaches the body', async () => {
  const { service } = setup({
    jobs: { [ID]: row() },
    fetchPosting: async () => ({ ok: true, posting: { html: `<img src=x onerror=alert(1)><svg onload=1></svg><p>${'x '.repeat(80_000)}</p>` } }),
  });
  const { body } = await service.getDetail(ID);
  assert.ok(body.html.length <= 100_000);
  assert.doesNotMatch(body.html, /onerror|svg/);
});

test('ashby: one board read serves every posting of that board for the hour', async () => {
  const board = { jobs: [
    { id: 'aaaaaaaa-0000-4000-8000-000000000001', isListed: true, descriptionHtml: '<h1>One</h1>' },
    { id: 'aaaaaaaa-0000-4000-8000-000000000002', isListed: true, descriptionHtml: '<h1>Two</h1>' },
  ] };
  const urls = [];
  const http = { getJson: async (url) => (urls.push(url), { ok: true, status: 200, data: board, attempts: 1 }) };
  const clock = { t: 5_000 };
  const jobs = {
    [ID]: row({ ats: 'ashby', slug: 'ramp', external_id: board.jobs[0].id }),
    [ID2]: row({ id: ID2, ats: 'ashby', slug: 'ramp', external_id: board.jobs[1].id }),
    '33333333-3333-4333-8333-333333333333': row({ id: '33333333-3333-4333-8333-333333333333', ats: 'ashby', slug: 'ramp', external_id: 'ffffffff-0000-4000-8000-00000000000f' }),
  };
  const marked = [];
  const service = createJobDetailService({
    db: { getJob: async (id) => jobs[id] ?? null, markInactive: async (id) => marked.push(id) },
    sources: { ashby: { fetchPosting: ashbyFetch, postingHtml: ashbyHtml } },
    http,
    now: () => clock.t,
  });
  assert.equal((await service.getDetail(ID)).body.html, '<h2>One</h2>');
  assert.equal((await service.getDetail(ID2)).body.html, '<h2>Two</h2>');
  assert.equal((await service.getDetail('33333333-3333-4333-8333-333333333333')).status, 410, 'absent from a board that answered');
  assert.deepEqual(marked, ['33333333-3333-4333-8333-333333333333']);
  assert.equal(urls.length, 1, 'three postings, one board read');
  clock.t += 3_600_001;
  await service.getDetail(ID);
  assert.equal(urls.length, 2, 'the board is read again after the hour');
});

test('ashby: a failed board read is not cached', async () => {
  let n = 0;
  const http = {
    getJson: async () => (n += 1) === 1 ? { ok: false, status: 503, reason: 'server' } : { ok: true, status: 200, data: { jobs: [{ id: 'abc', isListed: true, descriptionHtml: '<p>ok</p>' }] } },
  };
  const service = createJobDetailService({
    db: { getJob: async () => row({ ats: 'ashby', slug: 'ramp', external_id: 'abc' }), markInactive: async () => {} },
    sources: { ashby: { fetchPosting: ashbyFetch, postingHtml: ashbyHtml } },
    http,
  });
  assert.equal((await service.getDetail(ID)).status, 502);
  assert.equal((await service.getDetail(ID)).status, 200);
});

// ------------------------------------------------------------ the real db

function fakeSupabase({ data = null, error = null } = {}) {
  const log = [];
  const chain = (kind) => ({
    select: (cols) => (log.push({ kind, select: cols }), chain(kind)),
    update: (values) => (log.push({ kind, update: values }), chain(kind)),
    eq: (col, val) => {
      log.push({ kind, eq: [col, val] });
      const result = { data, error };
      return Object.assign(Promise.resolve(result), { maybeSingle: async () => result });
    },
  });
  return { log, from: (table) => (log.push({ table }), chain('q')) };
}

test('createJobDetailDb reads the job with its company and marks inactive', async () => {
  const sb = fakeSupabase({ data: { id: ID, title: 'T', apply_url: 'https://x.test', external_id: '9', is_active: true, ats: 'lever', companies: { ats: 'lever', slug: 'acme' } } });
  const db = createJobDetailDb(sb);
  assert.deepEqual(await db.getJob(ID), { id: ID, title: 'T', apply_url: 'https://x.test', external_id: '9', is_active: true, ats: 'lever', slug: 'acme' });
  assert.deepEqual(sb.log.find((e) => e.eq).eq, ['id', ID]);
  assert.equal(sb.log[0].table, 'jobs');
  await db.markInactive(ID);
  assert.deepEqual(sb.log.find((e) => e.update).update, { is_active: false });

  assert.equal(await createJobDetailDb(fakeSupabase({ data: null })).getJob(ID), null);
  await assert.rejects(createJobDetailDb(fakeSupabase({ error: { code: 'X' } })).getJob(ID));
  await assert.rejects(createJobDetailDb(fakeSupabase({ error: { code: 'X' } })).markInactive(ID));
});
