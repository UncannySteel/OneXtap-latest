import test from 'node:test';
import assert from 'node:assert/strict';
import { contentHash, syncCompany } from '../../collector/sync.js';
import { createFakeDb, createFakeLog } from './fakeDb.js';

const RUN = '2026-12-05T21:30:00.000Z';

// Postings here are { id, title, desc, loc }; `bad: 'throw'` makes normalize throw.
const source = {
  ats: 'greenhouse',
  normalize(p) {
    if (p.bad === 'throw') throw new Error('boom');
    if (!p.id) return null;
    return {
      external_id: String(p.id),
      title: p.title ?? 'T',
      description_text: p.desc ?? 'D',
      location_raw: p.loc ?? null,
      countries: ['US'],
      remote_type: 'onsite',
      apply_url: `https://x.test/${p.id}`,
      posted_at: '2026-12-01T00:00:00.000Z',
    };
  },
};

const ok = (postings, extra = {}) => ({ ok: true, postings, attempts: 1, ...extra });
const hashOf = (p) => contentHash(source.normalize(p));

function setup(opts = {}) {
  const db = createFakeDb(opts.db);
  const company = db.addCompany({ ats: 'greenhouse', slug: 'acme', ...opts.company });
  const log = createFakeLog();
  const run = (result, extract) => syncCompany({ db, company: { ...company }, source, result, runIso: RUN, log, extract });
  return { db, company, log, run };
}

test('contentHash is deterministic and sensitive to title, location and description', () => {
  const base = { title: 'A', description_text: 'D', location_raw: 'L' };
  assert.match(contentHash(base), /^[0-9a-f]{64}$/);
  assert.equal(contentHash(base), contentHash({ ...base }));
  assert.notEqual(contentHash(base), contentHash({ ...base, title: 'B' }));
  assert.notEqual(contentHash(base), contentHash({ ...base, location_raw: 'M' }));
  assert.notEqual(contentHash(base), contentHash({ ...base, description_text: 'E' }));
  assert.equal(contentHash({ title: 'A', description_text: null, location_raw: null }),
    contentHash({ title: 'A', description_text: undefined, location_raw: undefined }));
});

test('a failed board fetch reads and deactivates no jobs, and counts one failure', async () => {
  const { db, company, run } = setup({ company: { consecutive_failures: 2 } });
  db.addJob({ company_id: company.id, ats: 'greenhouse', external_id: '1', content_hash: 'h' });
  const out = await run({ ok: false, reason: 'server', status: 503, attempts: 4 });
  assert.equal(out.status, 'failed');
  assert.equal(out.reason, 'server');
  assert.deepEqual(db.calls, ['markCompanyFailure']);
  assert.equal(db.jobs[0].is_active, true);
  assert.equal(db.companies[0].consecutive_failures, 3);
  assert.equal(db.companies[0].is_active, true);
  assert.equal(db.companies[0].last_checked_at, RUN);
});

test('the company is deactivated exactly when failures reach 5', async () => {
  const four = setup({ company: { consecutive_failures: 3 } });
  await four.run({ ok: false, reason: 'timeout', status: 0, attempts: 4 });
  assert.equal(four.db.companies[0].consecutive_failures, 4);
  assert.equal(four.db.companies[0].is_active, true);

  const five = setup({ company: { consecutive_failures: 4 } });
  await five.run({ ok: false, reason: 'not_found', status: 404, attempts: 1 });
  assert.equal(five.db.companies[0].consecutive_failures, 5);
  assert.equal(five.db.companies[0].is_active, false);
});

test('a db error while recording a failure is reported as reason db', async () => {
  const { run } = setup({ db: { fail: { markCompanyFailure: true } } });
  const out = await run({ ok: false, reason: 'server', status: 500, attempts: 1 });
  assert.deepEqual([out.status, out.reason], ['failed', 'db']);
});

test('a job missing from a successful fetch becomes inactive', async () => {
  const { db, company, run } = setup();
  const keep = { id: 1 };
  db.addJob({ company_id: company.id, ats: 'greenhouse', external_id: '1', content_hash: hashOf(keep) });
  db.addJob({ company_id: company.id, ats: 'greenhouse', external_id: '2', content_hash: 'x' });
  const out = await run(ok([keep]));
  assert.equal(out.status, 'ok');
  assert.equal(out.jobsDeactivated, 1);
  assert.equal(db.jobs.find((j) => j.external_id === '1').is_active, true);
  assert.equal(db.jobs.find((j) => j.external_id === '2').is_active, false);
});

test('an empty successful board deactivates everything and records zero jobs', async () => {
  const { db, company, run } = setup();
  db.addJob({ company_id: company.id, ats: 'greenhouse', external_id: '1', content_hash: 'h' });
  const out = await run(ok([]));
  assert.equal(out.status, 'ok');
  assert.equal(out.jobsDeactivated, 1);
  assert.equal(db.companies[0].last_job_count, 0);
});

test('unchanged content is not in changed; changed and new jobs are', async () => {
  const { db, company, run } = setup();
  const same = { id: 1 };
  const before = { id: 2, desc: 'old' };
  const after = { id: 2, desc: 'new' };
  const fresh = { id: 3 };
  db.addJob({ company_id: company.id, ats: 'greenhouse', external_id: '1', content_hash: hashOf(same) });
  db.addJob({ company_id: company.id, ats: 'greenhouse', external_id: '2', content_hash: hashOf(before) });
  const out = await run(ok([same, after, fresh]));
  assert.deepEqual(out.changed, [
    { external_id: '2', content_hash: hashOf(after) },
    { external_id: '3', content_hash: hashOf(fresh) },
  ]);
  assert.deepEqual(
    [out.jobsNew, out.jobsUpdated, out.jobsUnchanged, out.jobsDeactivated],
    [1, 1, 1, 0],
  );
});

test('duplicate external ids are de-duplicated, first wins', async () => {
  const { db, run } = setup();
  const out = await run(ok([{ id: 1, title: 'first' }, { id: 1, title: 'second' }]));
  assert.equal(out.status, 'ok');
  assert.equal(out.jobsNew, 1);
  assert.equal(db.jobs.length, 1);
  assert.equal(db.jobs[0].title, 'first');
  assert.equal(db.companies[0].last_job_count, 1);
});

test('null and throwing normalizations are dropped; the rest are synced', async () => {
  const { db, run } = setup();
  const out = await run(ok([{ id: 1 }, { title: 'no id' }, { id: 2, bad: 'throw' }]));
  assert.equal(out.status, 'ok');
  assert.equal(out.jobsNew, 1);
  assert.deepEqual(db.jobs.map((j) => j.external_id), ['1']);
});

test('when postings exist but none normalize, nothing is written and failures are untouched', async () => {
  const { db, company, log, run } = setup({ company: { consecutive_failures: 1 } });
  db.addJob({ company_id: company.id, ats: 'greenhouse', external_id: '1', content_hash: 'h' });
  const out = await run(ok([{ title: 'no id' }, { id: 9, bad: 'throw' }]));
  assert.deepEqual([out.status, out.reason], ['failed', 'normalize']);
  assert.deepEqual(db.calls, []);
  assert.equal(db.jobs[0].is_active, true);
  assert.equal(db.companies[0].consecutive_failures, 1);
  const err = log.entries.find((e) => e.level === 'error');
  assert.deepEqual(
    [err.fields.ats, err.fields.slug, err.fields.count],
    ['greenhouse', 'acme', 2],
  );
});

test('a failed upsert deactivates nothing and leaves the failure count alone', async () => {
  const { db, company, run } = setup({ db: { fail: { upsertJobs: true } }, company: { consecutive_failures: 2 } });
  db.addJob({ company_id: company.id, ats: 'greenhouse', external_id: '9', content_hash: 'h' });
  const out = await run(ok([{ id: 1 }]));
  assert.deepEqual([out.status, out.reason], ['failed', 'db']);
  assert.ok(!db.calls.includes('deactivateJobs'));
  assert.ok(!db.calls.includes('markCompanySuccess'));
  assert.ok(!db.calls.includes('markCompanyFailure'));
  assert.equal(db.jobs.find((j) => j.external_id === '9').is_active, true);
  assert.equal(db.companies[0].consecutive_failures, 2);
});

test('a throw in deactivate or markCompanySuccess is reason db', async () => {
  for (const method of ['deactivateJobs', 'markCompanySuccess', 'listCompanyJobs']) {
    const { db, company, run } = setup({ db: { fail: { [method]: true } } });
    db.addJob({ company_id: company.id, ats: 'greenhouse', external_id: '9', content_hash: 'h' });
    const out = await run(ok([{ id: 1 }]));
    assert.deepEqual([out.status, out.reason], ['failed', 'db'], method);
  }
});

test('a reactivated job with an unchanged hash is active again but not in changed', async () => {
  const { db, company, run } = setup();
  const p = { id: 1 };
  db.addJob({
    company_id: company.id, ats: 'greenhouse', external_id: '1',
    content_hash: hashOf(p), is_active: false,
  });
  const out = await run(ok([p]));
  assert.equal(db.jobs[0].is_active, true);
  assert.equal(db.jobs[0].last_seen_at, RUN);
  assert.deepEqual(out.changed, []);
  assert.equal(out.jobsNew, 0);
  assert.equal(out.jobsDeactivated, 0);
});

test('an inactive job that is still absent is not deactivated again', async () => {
  const { db, company, run } = setup();
  db.addJob({ company_id: company.id, ats: 'greenhouse', external_id: '5', content_hash: 'h', is_active: false });
  const out = await run(ok([{ id: 1 }]));
  assert.equal(out.jobsDeactivated, 0);
  assert.ok(!db.calls.includes('deactivateJobs'));
});

test('company name is set only when it has none', async () => {
  const empty = setup();
  await empty.run(ok([{ id: 1 }], { companyName: 'Acme Inc' }));
  assert.equal(empty.db.companies[0].name, 'Acme Inc');

  const named = setup({ company: { name: 'Acme' } });
  await named.run(ok([{ id: 1 }], { companyName: 'Other' }));
  assert.equal(named.db.companies[0].name, 'Acme');

  const none = setup();
  await none.run(ok([{ id: 1 }]));
  assert.equal(none.db.companies[0].name, null);
});

test('success resets failures and stamps the check', async () => {
  const { db, run } = setup({ company: { consecutive_failures: 3 } });
  await run(ok([{ id: 1 }, { id: 2 }]));
  assert.equal(db.companies[0].consecutive_failures, 0);
  assert.equal(db.companies[0].last_checked_at, RUN);
  assert.equal(db.companies[0].last_job_count, 2);
});

test('upserted rows have exactly the specified keys and never carry the description', async () => {
  const { db, company, run } = setup();
  await run(ok([{ id: 1, loc: 'Austin' }, { id: 2 }]));
  const rows = db.upserts.flat();
  const keys = [
    'company_id', 'ats', 'external_id', 'title', 'location_raw', 'countries', 'remote_type',
    'apply_url', 'posted_at', 'content_hash', 'is_active', 'last_seen_at',
    'role_families', 'seniority', 'skills',
  ].sort();
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), keys);
    assert.equal(row.company_id, company.id);
    assert.equal(row.ats, 'greenhouse');
    assert.equal(row.is_active, true);
    assert.equal(row.last_seen_at, RUN);
    assert.ok(!JSON.stringify(row).includes('"D"'), 'description text must not be sent');
  }
  assert.equal(rows[1].location_raw, null);
});

// ------------------------------------------------------------ extraction

const EMPTY = { skills: [], role_families: [], seniority: null };
const pick = (row) => ({ skills: row.skills, role_families: row.role_families, seniority: row.seniority });

test('extract(job, company) results land on every upserted row', async () => {
  const { db, company, run } = setup();
  const calls = [];
  const extract = (job, co) => {
    calls.push([job.external_id, job.description_text, co.id]);
    return { skills: [`s${job.external_id}`], role_families: ['backend'], seniority: job.external_id === '1' ? 'senior' : null };
  };
  const out = await run(ok([{ id: 1, desc: 'text one' }, { id: 2 }]), extract);
  assert.equal(out.status, 'ok');
  assert.deepEqual(calls, [['1', 'text one', company.id], ['2', 'D', company.id]]);
  const rows = db.upserts.flat();
  assert.deepEqual(pick(rows[0]), { skills: ['s1'], role_families: ['backend'], seniority: 'senior' });
  assert.deepEqual(pick(rows[1]), { skills: ['s2'], role_families: ['backend'], seniority: null });
  assert.deepEqual(Object.keys(rows[0]).sort(), Object.keys(rows[1]).sort());
});

test('extraction does not change the content hash or the changed list', async () => {
  const a = setup();
  const b = setup();
  const posting = { id: 1 };
  const outA = await a.run(ok([posting]));
  const outB = await b.run(ok([posting]), () => ({ skills: ['x'], role_families: ['y'], seniority: 'mid' }));
  assert.deepEqual(outA.changed, outB.changed);
  assert.equal(a.db.upserts[0][0].content_hash, b.db.upserts[0][0].content_hash);
  assert.equal(b.db.upserts[0][0].content_hash, hashOf(posting));
});

test('extraction is re-applied on unchanged postings every run', async () => {
  const { db, company, run } = setup();
  await run(ok([{ id: 1 }]), () => ({ skills: ['a'], role_families: [], seniority: null }));
  const out = await run(ok([{ id: 1 }]), () => ({ skills: ['b'], role_families: ['x'], seniority: 'junior' }));
  assert.equal(out.jobsUnchanged, 1);
  assert.deepEqual(db.jobs.find((j) => j.company_id === company.id).skills, ['b']);
  assert.equal(db.jobs[0].seniority, 'junior');
});

test('an extract that throws gives empty values for that posting only, and one warning per board', async () => {
  const { db, log, run } = setup();
  const extract = (job) => {
    if (job.external_id !== '2') throw new Error(`boom ${job.external_id}`);
    return { skills: ['ok'], role_families: ['f'], seniority: 'staff' };
  };
  const out = await run(ok([{ id: 1 }, { id: 2 }, { id: 3 }]), extract);
  assert.equal(out.status, 'ok');
  assert.equal(out.jobsNew, 3);
  const rows = db.upserts.flat();
  assert.deepEqual(pick(rows[0]), EMPTY);
  assert.deepEqual(pick(rows[1]), { skills: ['ok'], role_families: ['f'], seniority: 'staff' });
  assert.deepEqual(pick(rows[2]), EMPTY);
  const warns = log.entries.filter((e) => e.level === 'warn');
  assert.equal(warns.length, 1);
  assert.deepEqual([warns[0].fields.ats, warns[0].fields.slug, warns[0].fields.count], ['greenhouse', 'acme', 2]);
  assert.equal(log.entries.filter((e) => e.level === 'error').length, 0);
});

test('extract returning junk gives empty values and no warning', async () => {
  const junk = [
    undefined, null, 'x', 5, [], {},
    { skills: 'a', role_families: [], seniority: null },
    { skills: [], role_families: [1], seniority: null },
    { skills: [], role_families: [], seniority: 3 },
    { skills: [], role_families: [] },
  ];
  for (const value of junk) {
    const { db, log, run } = setup();
    const out = await run(ok([{ id: 1 }]), () => value);
    assert.equal(out.status, 'ok');
    assert.deepEqual(pick(db.upserts[0][0]), EMPTY, JSON.stringify(value));
    assert.equal(log.entries.length, 0);
  }
  const { db, run } = setup();
  await run(ok([{ id: 1 }]), 'not a function');
  assert.deepEqual(pick(db.upserts[0][0]), EMPTY);
});

test('without extract every row carries empty skills, families and seniority', async () => {
  const { db, run } = setup();
  await run(ok([{ id: 1 }, { id: 2 }]));
  for (const row of db.upserts.flat()) assert.deepEqual(pick(row), EMPTY);
  assert.notEqual(db.upserts[0][0].skills, db.upserts[0][1].skills, 'rows do not share one array');
});
