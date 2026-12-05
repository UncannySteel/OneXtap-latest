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
