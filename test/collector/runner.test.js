import test from 'node:test';
import assert from 'node:assert/strict';
import { runCollector } from '../../collector/runner.js';
import { createFakeDb, createFakeLog } from './fakeDb.js';

const MB = 1024 * 1024;

function makeSource(ats, { onFetch, failFor = () => false } = {}) {
  return {
    ats,
    fetched: [],
    async fetchBoard(_http, slug) {
      this.fetched.push(slug);
      if (onFetch) await onFetch(slug);
      if (failFor(slug)) return { ok: false, reason: 'server', status: 503, attempts: 4 };
      return { ok: true, postings: [{ id: `${slug}-1` }], attempts: 1 };
    },
    normalize(p) {
      return {
        external_id: p.id, title: `job ${p.id}`, description_text: 'd', location_raw: null,
        countries: [], remote_type: 'unknown', apply_url: 'https://x.test', posted_at: null,
      };
    },
  };
}

const http = { stats: () => ({ requests: 7, retries: 2, notFound: 1, byHost: {} }) };

function run(db, sources, extra = {}) {
  const log = createFakeLog();
  return runCollector({ db, sources, http, seedRows: [], log, ...extra }).then((r) => ({ ...r, log }));
}

function finished(db) {
  return db.runs[0];
}

test('seeds first, then lists the companies of the configured sources', async () => {
  const db = createFakeDb();
  const gh = makeSource('greenhouse');
  const { exitCode, stats } = await run(db, { greenhouse: gh }, {
    seedRows: [{ ats: 'greenhouse', slug: 'a', name: 'A' }, { ats: 'lever', slug: 'z', name: 'Z' }],
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(db.calls.slice(0, 3), ['startRun', 'seedCompanies', 'listCompanies']);
  assert.equal(stats.seed_inserted, 2);
  // lever has no source here, so its company is never listed or fetched
  assert.deepEqual(gh.fetched, ['a']);
  assert.equal(stats.companies_total, 1);
});

test('companies are interleaved round-robin by ats, keeping each ats order', async () => {
  const db = createFakeDb();
  for (const slug of ['g1', 'g2', 'g3']) db.addCompany({ ats: 'greenhouse', slug });
  for (const slug of ['l1', 'l2']) db.addCompany({ ats: 'lever', slug });
  const order = [];
  const onFetch = (slug) => order.push(slug);
  await run(db, { greenhouse: makeSource('greenhouse', { onFetch }), lever: makeSource('lever', { onFetch }) },
    { concurrency: 1 });
  assert.deepEqual(order, ['g1', 'l1', 'g2', 'l2', 'g3']);
});

test('never more than `concurrency` companies are in flight', async () => {
  const db = createFakeDb();
  for (let i = 0; i < 12; i += 1) db.addCompany({ ats: 'greenhouse', slug: `c${i}` });
  let inFlight = 0;
  let peak = 0;
  const onFetch = async () => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight -= 1;
  };
  const { stats } = await run(db, { greenhouse: makeSource('greenhouse', { onFetch }) }, { concurrency: 3 });
  assert.equal(peak, 3);
  assert.equal(stats.companies_ok, 12);
});

test('the budget stops new companies and counts the skipped ones', async () => {
  const db = createFakeDb();
  for (let i = 0; i < 5; i += 1) db.addCompany({ ats: 'greenhouse', slug: `c${i}` });
  let t = Date.parse('2026-12-05T21:30:00Z');
  const onFetch = () => { t += 60_000; }; // each board "takes" a minute
  const src = makeSource('greenhouse', { onFetch });
  const { stats } = await run(db, { greenhouse: src }, {
    concurrency: 1, budgetMs: 120_000, now: () => new Date(t),
  });
  assert.deepEqual(src.fetched, ['c0', 'c1']);
  assert.equal(stats.companies_ok, 2);
  assert.equal(stats.companies_skipped_budget, 3);
  assert.match(finished(db).notes, /companies_skipped_budget=3/);
});

test('stats are summed into finishRun', async () => {
  const db = createFakeDb({ cleanupResult: { deletedInactive: 4, deletedOverCap: 2 } });
  db.addCompany({ ats: 'greenhouse', slug: 'a' });
  const gone = db.addCompany({ ats: 'greenhouse', slug: 'b' });
  db.addCompany({ ats: 'greenhouse', slug: 'bad' });
  db.addJob({ company_id: gone.id, ats: 'greenhouse', external_id: 'old', content_hash: 'h' });
  const src = makeSource('greenhouse', { failFor: (s) => s === 'bad' });
  const { exitCode, stats } = await run(db, { greenhouse: src });
  assert.equal(exitCode, 0);
  const row = finished(db);
  assert.equal(row.companies_ok, 2);
  assert.equal(row.companies_failed, 1);
  assert.equal(row.jobs_new, 2);
  assert.equal(row.jobs_updated, 0);
  assert.equal(row.jobs_deactivated, 1);
  assert.equal(row.jobs_deleted, 6);
  assert.equal(row.embeddings_generated, null);
  assert.equal(stats.companies_failed, 1);
  assert.match(row.notes, /http_requests=7; http_retries=2; http_not_found=1/);
});

test('notes carry db_size_mb, with the 400 MB warning only above the line', async () => {
  for (const [mb, warns] of [[401, true], [399, false]]) {
    const db = createFakeDb({ sizeBytes: mb * MB });
    db.addCompany({ ats: 'greenhouse', slug: 'a' });
    const { log } = await run(db, { greenhouse: makeSource('greenhouse') });
    const { notes } = finished(db);
    assert.match(notes, new RegExp(`db_size_mb=${mb}\\.0`));
    assert.equal(/WARNING: database is .* 400 MB/.test(notes), warns, `${mb} MB`);
    assert.equal(log.entries.some((e) => e.level === 'warn' && /WARNING/.test(e.msg)), warns);
  }
});

test('a size read failure is noted, not fatal', async () => {
  const db = createFakeDb({ fail: { databaseSizeBytes: true } });
  db.addCompany({ ats: 'greenhouse', slug: 'a' });
  const { exitCode } = await run(db, { greenhouse: makeSource('greenhouse') });
  assert.equal(exitCode, 0);
  assert.match(finished(db).notes, /db_size=unavailable/);
});

test('a cleanup throw is non-fatal and noted', async () => {
  const db = createFakeDb({ fail: { cleanup: new Error('cleanup: boom (XX000)') } });
  db.addCompany({ ats: 'greenhouse', slug: 'a' });
  const { exitCode, stats } = await run(db, { greenhouse: makeSource('greenhouse') });
  assert.equal(exitCode, 0);
  assert.equal(stats.jobs_deleted, 0);
  assert.match(finished(db).notes, /cleanup failed: cleanup: boom/);
  assert.match(finished(db).notes, /db_size_mb=/);
});

test('exit code is 1 when every company fails, 0 when one succeeds', async () => {
  const allFail = createFakeDb();
  allFail.addCompany({ ats: 'greenhouse', slug: 'a' });
  allFail.addCompany({ ats: 'greenhouse', slug: 'b' });
  const r1 = await run(allFail, { greenhouse: makeSource('greenhouse', { failFor: () => true }) });
  assert.equal(r1.exitCode, 1);
  assert.equal(allFail.companies[0].consecutive_failures, 1);

  const oneOk = createFakeDb();
  oneOk.addCompany({ ats: 'greenhouse', slug: 'a' });
  oneOk.addCompany({ ats: 'greenhouse', slug: 'b' });
  const r2 = await run(oneOk, { greenhouse: makeSource('greenhouse', { failFor: (s) => s === 'a' }) });
  assert.equal(r2.exitCode, 0);

  const none = createFakeDb();
  const r3 = await run(none, { greenhouse: makeSource('greenhouse') });
  assert.equal(r3.exitCode, 0); // a quiet day with no companies is not an outage
});

test('a fetchBoard that throws fails that company only', async () => {
  const db = createFakeDb();
  db.addCompany({ ats: 'greenhouse', slug: 'a' });
  db.addCompany({ ats: 'greenhouse', slug: 'b' });
  const src = makeSource('greenhouse', { onFetch: (s) => { if (s === 'a') throw new Error('x'); } });
  const { exitCode, stats } = await run(db, { greenhouse: src }, { concurrency: 1 });
  assert.equal(exitCode, 0);
  assert.deepEqual([stats.companies_ok, stats.companies_failed], [1, 1]);
});

test('exit code is 1 when startRun throws, and nothing else runs', async () => {
  const db = createFakeDb({ fail: { startRun: true } });
  const { exitCode, log } = await run(db, { greenhouse: makeSource('greenhouse') });
  assert.equal(exitCode, 1);
  assert.deepEqual(db.calls, ['startRun']);
  assert.ok(log.entries.some((e) => e.level === 'error'));
});

test('when listCompanies throws, finishRun is attempted with "aborted" and the exit code is 1', async () => {
  const db = createFakeDb({ fail: { listCompanies: new Error('listCompanies: down (08006)') } });
  const { exitCode } = await run(db, { greenhouse: makeSource('greenhouse') });
  assert.equal(exitCode, 1);
  assert.ok(db.calls.includes('finishRun'));
  assert.match(finished(db).notes, /^aborted: listCompanies: down/);
});

test('exit code is 1 when seedCompanies or finishRun throws', async () => {
  const seed = createFakeDb({ fail: { seedCompanies: true } });
  assert.equal((await run(seed, { greenhouse: makeSource('greenhouse') })).exitCode, 1);

  const fin = createFakeDb({ fail: { finishRun: true } });
  fin.addCompany({ ats: 'greenhouse', slug: 'a' });
  assert.equal((await run(fin, { greenhouse: makeSource('greenhouse') })).exitCode, 1);
});

test('extract is passed to syncCompany for every company and lands on the rows', async () => {
  const db = createFakeDb();
  db.addCompany({ ats: 'greenhouse', slug: 'a' });
  db.addCompany({ ats: 'lever', slug: 'b' });
  const seen = [];
  const extract = (job, company) => {
    seen.push([company.slug, job.title]);
    return { skills: ['sql'], role_families: ['data'], seniority: 'mid' };
  };
  const { exitCode } = await run(db, { greenhouse: makeSource('greenhouse'), lever: makeSource('lever') }, { extract });
  assert.equal(exitCode, 0);
  assert.deepEqual(seen.sort(), [['a', 'job a-1'], ['b', 'job b-1']]);
  assert.equal(db.jobs.length, 2);
  for (const job of db.jobs) {
    assert.deepEqual([job.skills, job.role_families, job.seniority], [['sql'], ['data'], 'mid']);
  }
});

test('without extract the run still works and rows get empty extraction values', async () => {
  const db = createFakeDb();
  db.addCompany({ ats: 'greenhouse', slug: 'a' });
  const { exitCode } = await run(db, { greenhouse: makeSource('greenhouse') });
  assert.equal(exitCode, 0);
  assert.deepEqual([db.jobs[0].skills, db.jobs[0].role_families, db.jobs[0].seniority], [[], [], null]);
});

// ------------------------------------------------------------ embeddings

function dated(source, posted) {
  const normalize = source.normalize;
  source.normalize = (p) => ({ ...normalize(p), posted_at: posted[p.id] ?? null });
  return source;
}

function fakeEmbedder() {
  const calls = [];
  return {
    calls,
    async embed(texts) {
      calls.push(texts.length);
      return texts.map(() => [0.5]);
    },
    stats: () => ({ invocations: calls.length + 10 }),
  };
}

const embedHooks = (embedder, extra = {}) => ({
  embedder,
  embedText: (job) => job.title,
  embeddingKey: (h) => `${h}:v1`,
  ...extra,
});

test('a run without an embedder records embeddings_generated null and zero embed notes', async () => {
  const db = createFakeDb();
  db.addCompany({ ats: 'greenhouse', slug: 'a' });
  await run(db, { greenhouse: makeSource('greenhouse') });
  assert.equal(finished(db).embeddings_generated, null);
  assert.match(finished(db).notes, /embed_invocations=0; embed_failed=0; embed_deferred=0; jobs_skipped_cap=0/);
  assert.equal(db.capCutoffCalls.length, 1);
});

test('embeds every board, records the count, and notes the embedder invocations', async () => {
  const db = createFakeDb();
  for (const slug of ['a', 'b', 'c']) db.addCompany({ ats: 'greenhouse', slug });
  const embedder = fakeEmbedder();
  const { stats, exitCode } = await run(db, { greenhouse: makeSource('greenhouse') }, embedHooks(embedder));
  assert.equal(exitCode, 0);
  assert.equal(stats.embeddings_generated, 3);
  assert.equal(finished(db).embeddings_generated, 3);
  assert.equal(db.jobs.filter((j) => j.embedding_key).length, 3);
  assert.match(finished(db).notes, /embed_invocations=13; embed_failed=0; embed_deferred=0/);
});

test('a second run embeds nothing new', async () => {
  const db = createFakeDb();
  db.addCompany({ ats: 'greenhouse', slug: 'a' });
  const embedder = fakeEmbedder();
  await run(db, { greenhouse: makeSource('greenhouse') }, embedHooks(embedder));
  db.runs.length = 0;
  const { stats } = await run(db, { greenhouse: makeSource('greenhouse') }, embedHooks(embedder));
  assert.equal(embedder.calls.length, 1);
  assert.equal(stats.embeddings_generated, 0);
  assert.equal(finished(db).embeddings_generated, 0);
});

test('one budget is shared by all boards; the excess is deferred and noted', async () => {
  const db = createFakeDb();
  for (const slug of ['a', 'b', 'c', 'd']) db.addCompany({ ats: 'greenhouse', slug });
  const { stats } = await run(db, { greenhouse: makeSource('greenhouse') }, {
    ...embedHooks(fakeEmbedder()), embedMaxPerRun: 2, concurrency: 1,
  });
  assert.equal(stats.embeddings_generated, 2);
  assert.equal(stats.embed_deferred, 2);
  assert.equal(stats.companies_ok, 4);
  assert.match(finished(db).notes, /embed_deferred=2/);
});

test('embed failures are counted and noted, and the run still succeeds', async () => {
  const db = createFakeDb();
  for (const slug of ['a', 'b']) db.addCompany({ ats: 'greenhouse', slug });
  const embedder = { async embed() { throw new Error('down'); }, stats: () => ({ invocations: 8 }) };
  const { exitCode, stats, log } = await run(db, { greenhouse: makeSource('greenhouse') }, embedHooks(embedder));
  assert.equal(exitCode, 0);
  assert.equal(stats.embed_failed, 2);
  assert.equal(stats.companies_ok, 2);
  assert.equal(finished(db).embeddings_generated, 0);
  assert.match(finished(db).notes, /embed_invocations=8; embed_failed=2/);
  assert.equal(log.entries.filter((e) => e.level === 'warn' && /embed/.test(e.msg)).length, 2, 'once per board');
});

test('the cap cutoff is read once at the start with maxActive and passed to every sync', async () => {
  const db = createFakeDb();
  const company = db.addCompany({ ats: 'greenhouse', slug: 'a' });
  // Two active jobs elsewhere: the 2nd newest is dated 2026-12-01.
  const other = db.addCompany({ ats: 'lever', slug: 'z' });
  db.addJob({ company_id: other.id, ats: 'lever', external_id: 'x1', content_hash: 'h', posted_at: '2026-12-03T00:00:00.000Z' });
  db.addJob({ company_id: other.id, ats: 'lever', external_id: 'x2', content_hash: 'h', posted_at: '2026-12-01T00:00:00.000Z' });
  const src = dated(makeSource('greenhouse'), { 'a-1': '2026-06-01T00:00:00.000Z' });
  const { stats } = await run(db, { greenhouse: src }, { maxActive: 2 });
  assert.deepEqual(db.capCutoffCalls, [2]);
  assert.equal(db.calls.indexOf('capCutoff') < db.calls.indexOf('upsertJobs') || !db.calls.includes('upsertJobs'), true);
  assert.equal(stats.jobs_skipped_cap, 1);
  assert.equal(stats.jobs_new, 0);
  assert.ok(!db.jobs.some((j) => j.company_id === company.id));
  assert.match(finished(db).notes, /jobs_skipped_cap=1/);
});

test('a recent posting passes the cutoff; a capCutoff error means no cutoff and a warning', async () => {
  const db = createFakeDb({ fail: { capCutoff: new Error('capCutoff: boom (42883)') } });
  db.addCompany({ ats: 'greenhouse', slug: 'a' });
  const src = dated(makeSource('greenhouse'), { 'a-1': '2020-01-01T00:00:00.000Z' });
  const { exitCode, stats, log } = await run(db, { greenhouse: src });
  assert.equal(exitCode, 0);
  assert.equal(stats.jobs_new, 1, 'inserted despite being old: there is no cutoff');
  assert.equal(stats.jobs_skipped_cap, 0);
  assert.ok(log.entries.some((e) => e.level === 'warn' && /cutoff/.test(e.msg)));
});

// ------------------------------------------------------------ wantsKnownJobs

// A source that wants the stored jobs. `board(slug, args)` gives the postings;
// every fetchBoard call's arguments are recorded.
function makeKnownSource({ board, stats = { detailed: 0 } } = {}) {
  return {
    ats: 'smartrecruiters',
    wantsKnownJobs: true,
    calls: [],
    async fetchBoard(_http, slug, options) {
      this.calls.push({ slug, options });
      const postings = board ? board(slug, options) : [];
      return { ok: true, postings, attempts: 1, stats };
    },
    normalize(p) {
      return {
        external_id: p.id, title: p.title ?? `job ${p.id}`, description_text: p.carry ? null : 'd', location_raw: null,
        countries: [], remote_type: 'unknown', apply_url: 'https://x.test/a', posted_at: null, ...(p.carry ? { carried: true } : {}),
      };
    },
  };
}

function storedJob(db, company, over = {}) {
  return db.addJob({
    company_id: company.id, ats: 'smartrecruiters', external_id: '1', title: 'Old', location_raw: 'Berlin',
    posted_at: '2026-12-01T00:00:00+00:00', apply_url: 'https://x.test/old', content_hash: 'h1', embedding_key: null, ...over,
  });
}

test('a wantsKnownJobs source gets known (with fresh), cutoff, today and maxDetails', async () => {
  const db = createFakeDb();
  const company = db.addCompany({ ats: 'smartrecruiters', slug: 'Acme' });
  storedJob(db, company, { external_id: '1', content_hash: 'h1', embedding_key: 'h1:v1' });
  storedJob(db, company, { external_id: '2', content_hash: 'h2', embedding_key: 'h2:v0' });
  storedJob(db, company, { external_id: '3', content_hash: 'h3', embedding_key: null });
  const other = db.addCompany({ ats: 'lever', slug: 'z' });
  db.addJob({ company_id: other.id, ats: 'lever', external_id: 'x1', content_hash: 'h', posted_at: '2026-12-03T00:00:00.000Z' });
  const sr = makeKnownSource();
  const clock = () => new Date('2026-12-06T12:00:00.000Z');
  await run(db, { smartrecruiters: sr }, { ...embedHooks(fakeEmbedder()), maxActive: 1, srMaxDetails: 55, now: clock });
  assert.equal(sr.calls.length, 1);
  const { slug, options } = sr.calls[0];
  assert.equal(slug, 'Acme');
  assert.equal(options.maxDetails, 55);
  assert.equal(options.cutoff, '2026-12-03T00:00:00.000Z');
  assert.equal(options.today, Math.floor(Date.parse('2026-12-06T12:00:00.000Z') / 86_400_000));
  assert.deepEqual([...options.known.keys()], ['1', '2', '3']);
  assert.deepEqual(options.known.get('1'), {
    title: 'Old', location_raw: 'Berlin', posted_at: '2026-12-01T00:00:00+00:00', apply_url: 'https://x.test/old', content_hash: 'h1', fresh: true,
  });
  assert.equal(options.known.get('2').fresh, false, 'a stale embedding key');
  assert.equal(options.known.get('3').fresh, false, 'no embedding yet');
});

test('known rows are fresh when there is no embedder; maxDetails defaults to 400', async () => {
  const db = createFakeDb();
  const company = db.addCompany({ ats: 'smartrecruiters', slug: 'Acme' });
  storedJob(db, company, { embedding_key: null });
  const sr = makeKnownSource();
  await run(db, { smartrecruiters: sr });
  assert.equal(sr.calls[0].options.known.get('1').fresh, true);
  assert.equal(sr.calls[0].options.maxDetails, 400);
  assert.equal(sr.calls[0].options.cutoff, null);
});

test('the stored rows are read once and handed to syncCompany: a carried posting keeps its hash', async () => {
  const db = createFakeDb();
  const company = db.addCompany({ ats: 'smartrecruiters', slug: 'Acme' });
  storedJob(db, company, { external_id: '1', content_hash: 'kept-hash', skills: ['go'] });
  const sr = makeKnownSource({ board: () => [{ id: '1', carry: true }, { id: '2' }] });
  const { stats, exitCode } = await run(db, { smartrecruiters: sr });
  assert.equal(exitCode, 0);
  assert.equal(db.calls.filter((c) => c === 'listCompanyJobs').length, 1);
  assert.equal(db.jobs.find((j) => j.external_id === '1').content_hash, 'kept-hash');
  assert.equal(stats.jobs_carried, 1);
  assert.equal(stats.jobs_new, 1);
  assert.equal(stats.jobs_unchanged, 1);
});

test('other sources are called with (http, slug) only and read the rows in syncCompany', async () => {
  const db = createFakeDb();
  db.addCompany({ ats: 'greenhouse', slug: 'a' });
  const seen = [];
  const src = makeSource('greenhouse');
  const fetchBoard = src.fetchBoard;
  src.fetchBoard = function (...args) {
    seen.push(args.length);
    return fetchBoard.apply(this, args);
  };
  const { stats } = await run(db, { greenhouse: src });
  assert.deepEqual(seen, [2]);
  assert.equal(stats.jobs_carried, 0);
  assert.equal(stats.detail_calls, 0);
});

test('a listCompanyJobs throw fails that company only: no fetch, no failure streak, the others sync', async () => {
  const db = createFakeDb();
  const bad = db.addCompany({ ats: 'smartrecruiters', slug: 'Bad' });
  db.addCompany({ ats: 'greenhouse', slug: 'a' });
  const real = db.listCompanyJobs;
  db.listCompanyJobs = async (id) => {
    if (id === bad.id) throw new Error('listCompanyJobs: boom (57014)');
    return real(id);
  };
  const sr = makeKnownSource();
  const { exitCode, stats, log } = await run(db, { smartrecruiters: sr, greenhouse: makeSource('greenhouse') });
  assert.equal(exitCode, 0);
  assert.deepEqual(sr.calls, []);
  assert.equal(stats.companies_failed, 1);
  assert.equal(stats.companies_ok, 1);
  assert.equal(stats.jobs_new, 1);
  assert.equal(db.companies.find((c) => c.id === bad.id).consecutive_failures, 0);
  assert.ok(log.entries.some((e) => e.level === 'error' && /stored jobs/.test(e.msg) && e.fields.slug === 'Bad'));
});

test('detail_calls and jobs_carried are summed into the stats and the notes', async () => {
  const db = createFakeDb();
  for (const slug of ['A', 'B']) {
    const c = db.addCompany({ ats: 'smartrecruiters', slug });
    storedJob(db, c, { external_id: '1' });
  }
  const sr = makeKnownSource({ board: () => [{ id: '1', carry: true }], stats: { detailed: 7 } });
  const { stats } = await run(db, { smartrecruiters: sr });
  assert.equal(stats.detail_calls, 14);
  assert.equal(stats.jobs_carried, 2);
  assert.match(finished(db).notes, /jobs_skipped_cap=0; detail_calls=14; jobs_carried=2/);
});

test('detail calls of a board that failed still count; a failed board carries nothing', async () => {
  const db = createFakeDb();
  const c = db.addCompany({ ats: 'smartrecruiters', slug: 'A' });
  storedJob(db, c);
  const sr = makeKnownSource();
  sr.fetchBoard = async () => ({ ok: false, reason: 'detail_failures', status: 0, attempts: 9, stats: { detailed: 6 } });
  const { stats, log } = await run(db, { smartrecruiters: sr });
  assert.equal(stats.detail_calls, 6);
  assert.equal(stats.jobs_carried, 0);
  assert.equal(stats.companies_failed, 1);
  assert.equal(db.companies[0].consecutive_failures, 1);
  assert.ok(log.entries.some((e) => e.msg === 'board failed' && e.fields.reason === 'detail_failures'));
  assert.equal(db.jobs[0].is_active, true);
});
