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

// ------------------------------------------------------------ embeddings

function fakeEmbedder({ fail = null } = {}) {
  const calls = [];
  return {
    calls,
    async embed(texts) {
      calls.push(texts);
      if (fail) throw fail;
      return texts.map((t) => [t.length]);
    },
  };
}

const embedText = (job, extracted) => `${job.title}|${job.description_text}|${extracted.seniority}`;
const keyOf = (version) => (hash) => `${hash}:${version}`;

function embedSetup(opts = {}) {
  const s = setup(opts);
  const embedder = opts.embedder ?? fakeEmbedder();
  let version = opts.version ?? 'v1';
  const budget = opts.budget;
  const sync = (result, extra = {}) => syncCompany({
    db: s.db, company: { ...s.company }, source, result, runIso: RUN, log: s.log,
    extract: () => ({ skills: [], role_families: [], seniority: 'senior' }),
    embedder, embedText, embeddingKey: (h) => keyOf(version)(h), embedBudget: budget, ...extra,
  });
  return { ...s, embedder, sync, setVersion: (v) => { version = v; } };
}

test('new postings are embedded and saved with their key; the board is ok', async () => {
  const { db, embedder, sync } = embedSetup();
  const a = { id: 1, title: 'A' };
  const b = { id: 2, title: 'B' };
  const out = await sync(ok([a, b]));
  assert.equal(out.status, 'ok');
  assert.deepEqual([out.embedded, out.embedFailed, out.embedDeferred], [2, 0, 0]);
  assert.equal(embedder.calls.length, 1);
  assert.deepEqual(embedder.calls[0], ['A|D|senior', 'B|D|senior']);
  assert.equal(db.jobs[0].embedding_key, `${hashOf(a)}:v1`);
  assert.deepEqual(db.jobs[1].embedding, ['B|D|senior'.length]);
  // it happens after the board's writes
  assert.ok(db.calls.indexOf('setEmbeddings') > db.calls.indexOf('markCompanySuccess'));
});

test('unchanged content is not re-embedded: a second sync makes zero embed calls', async () => {
  const { db, embedder, sync } = embedSetup();
  const postings = [{ id: 1 }, { id: 2 }];
  await sync(ok(postings));
  assert.equal(embedder.calls.length, 1);
  const again = await sync(ok(postings));
  assert.equal(embedder.calls.length, 1, 'no second embed call');
  assert.equal(db.embeddingCalls.length, 1);
  assert.deepEqual([again.embedded, again.embedFailed, again.embedDeferred], [0, 0, 0]);
});

test('changed content is re-embedded, the rest is not', async () => {
  const { db, embedder, sync } = embedSetup();
  await sync(ok([{ id: 1 }, { id: 2, desc: 'old' }]));
  const out = await sync(ok([{ id: 1 }, { id: 2, desc: 'new' }]));
  assert.equal(out.embedded, 1);
  assert.deepEqual(embedder.calls[1], ['T|new|senior']);
  assert.equal(db.jobs[1].embedding_key, `${hashOf({ id: 2, desc: 'new' })}:v1`);
});

test('a changed embedding key version re-embeds everything', async () => {
  const { embedder, sync, setVersion, db } = embedSetup();
  await sync(ok([{ id: 1 }, { id: 2 }]));
  setVersion('v2');
  const out = await sync(ok([{ id: 1 }, { id: 2 }]));
  assert.equal(out.embedded, 2);
  assert.equal(embedder.calls.length, 2);
  assert.ok(db.jobs.every((j) => j.embedding_key.endsWith(':v2')));
});

test('an embed failure keeps the board ok, the key stale, and warns once with counts only', async () => {
  const boom = Object.assign(new Error('embed function answered 503'), { name: 'EmbedError', status: 503 });
  const embedder = fakeEmbedder({ fail: boom });
  const { db, log, sync } = embedSetup({ embedder });
  const out = await sync(ok([{ id: 1, desc: 'SECRET-DESC' }, { id: 2 }]));
  assert.equal(out.status, 'ok');
  assert.deepEqual([out.embedded, out.embedFailed], [0, 2]);
  assert.equal(db.jobs.length, 2);
  assert.ok(db.jobs.every((j) => j.embedding_key === null));
  const warns = log.entries.filter((e) => e.level === 'warn');
  assert.equal(warns.length, 1);
  assert.equal(warns[0].fields.count, 2);
  assert.ok(!JSON.stringify(log.entries).includes('SECRET-DESC'));
  assert.equal(db.companies[0].last_job_count, 2, 'markCompanySuccess still ran');
  // next run, service back: stale keys are retried
  embedder.embed = async (t) => t.map(() => [1]);
  const retry = await sync(ok([{ id: 1, desc: 'SECRET-DESC' }, { id: 2 }]));
  assert.equal(retry.embedded, 2);
});

test('a setEmbeddings failure is also counted, not fatal', async () => {
  const { sync, log } = embedSetup({ db: { fail: { setEmbeddings: true } } });
  const out = await sync(ok([{ id: 1 }]));
  assert.deepEqual([out.status, out.embedFailed, out.embedded], ['ok', 1, 0]);
  assert.equal(log.entries.filter((e) => e.level === 'warn').length, 1);
});

test('the shared budget defers the excess, and later companies see what is left', async () => {
  const budget = { remaining: 3 };
  const first = embedSetup({ budget });
  const out1 = await first.sync(ok([{ id: 1 }, { id: 2 }]));
  assert.deepEqual([out1.embedded, out1.embedDeferred], [2, 0]);
  assert.equal(budget.remaining, 1);
  const out2 = await first.sync(ok([{ id: 3 }, { id: 4 }, { id: 5 }]));
  assert.deepEqual([out2.embedded, out2.embedDeferred], [1, 2]);
  assert.equal(budget.remaining, 0);
  const out3 = await first.sync(ok([{ id: 3 }, { id: 4 }, { id: 5 }]));
  assert.deepEqual([out3.embedded, out3.embedDeferred], [0, 2]);
  assert.equal(first.embedder.calls.length, 2, 'no call when the budget is empty');
  assert.equal(out3.status, 'ok');
});

test('without an embedder nothing is embedded and the outcome has zero counts', async () => {
  const { db, run } = setup();
  const out = await run(ok([{ id: 1 }]));
  assert.deepEqual([out.embedded, out.embedFailed, out.embedDeferred, out.jobsSkippedCap], [0, 0, 0, 0]);
  assert.ok(!db.calls.includes('setEmbeddings'));
});

test('cutoff: old and undated new postings are skipped; existing rows are never touched', async () => {
  const { db, company, embedder } = embedSetup();
  const cutoff = '2026-11-01T00:00:00.000Z';
  const oldSource = { ...source };
  const dated = { 1: '2026-12-01T00:00:00.000Z', 2: '2026-10-01T00:00:00.000Z', 3: null, 4: cutoff, 5: '2026-10-15T00:00:00.000Z' };
  oldSource.normalize = (p) => ({ ...source.normalize(p), posted_at: dated[p.id] });
  // 5 exists already (old, but known): kept and updated; its embedding still happens
  db.addJob({ company_id: company.id, ats: 'greenhouse', external_id: '5', content_hash: 'old', posted_at: dated[5] });
  const out = await syncCompany({
    db, company: { ...company }, source: oldSource, result: ok([1, 2, 3, 4, 5].map((id) => ({ id }))), runIso: RUN, log: null,
    cutoff, embedder, embedText, embeddingKey: keyOf('v1'),
  });
  assert.equal(out.status, 'ok');
  assert.equal(out.jobsSkippedCap, 2);
  assert.equal(out.jobsNew, 2);
  assert.equal(out.jobsUpdated, 1);
  assert.deepEqual(db.jobs.map((j) => j.external_id).sort(), ['1', '4', '5']);
  assert.deepEqual(out.changed.map((c) => c.external_id).sort(), ['1', '4', '5']);
  assert.equal(db.jobs.find((j) => j.external_id === '5').is_active, true);
  assert.equal(out.embedded, 3, 'skipped postings are not embedded');
});

test('a null cutoff skips nothing, and a skipped posting is not a vanished one', async () => {
  const { db, company, run } = setup();
  await run(ok([{ id: 1 }]));
  const cut = await syncCompany({
    db, company: { ...company }, source, result: ok([{ id: 1 }, { id: 2 }]), runIso: RUN, log: null, cutoff: '2030-01-01T00:00:00.000Z',
  });
  assert.equal(cut.jobsSkippedCap, 1, 'id 2 is new and old');
  assert.equal(cut.jobsDeactivated, 0);
  assert.equal(db.jobs.find((j) => j.external_id === '1').is_active, true);
});

// ------------------------------------------------------------ carried postings

// A posting that normalizes to a carried job: no description, the stored
// apply_url. Same fields as `source`, plus `carried: true`.
const carrySource = {
  ats: 'smartrecruiters',
  normalize(p) {
    return {
      external_id: String(p.id),
      title: p.title ?? 'T',
      description_text: null,
      location_raw: p.loc ?? null,
      countries: ['DE'],
      remote_type: 'hybrid',
      apply_url: `https://x.test/carry/${p.id}`,
      posted_at: '2026-12-01T00:00:00.000Z',
      carried: true,
    };
  },
};

function carrySetup(stored = {}) {
  const db = createFakeDb();
  const company = db.addCompany({ ats: 'smartrecruiters', slug: 'acme' });
  const log = createFakeLog();
  const stale = db.addJob({
    company_id: company.id, ats: 'smartrecruiters', external_id: '1', title: 'T', content_hash: 'stored-hash',
    skills: ['go'], role_families: ['backend'], seniority: 'senior', embedding: [1], embedding_key: 'key-1', apply_url: 'https://old.test/1',
    ...stored,
  });
  const run = (result, extra = {}) => syncCompany({ db, company: { ...company }, source: carrySource, result, runIso: RUN, log, ...extra });
  return { db, company, log, run, stale };
}

test('carried: the stored hash and extraction are kept, no extraction runs, and it counts as unchanged and carried', async () => {
  const { db, run } = carrySetup();
  let extracted = 0;
  const out = await run(ok([{ id: 1, loc: 'Berlin' }]), { extract: () => { extracted += 1; return { skills: ['x'], role_families: ['y'], seniority: 'z' }; } });
  assert.equal(out.status, 'ok');
  assert.equal(extracted, 0);
  assert.equal(out.jobsCarried, 1);
  assert.equal(out.jobsUnchanged, 1);
  assert.equal(out.jobsNew + out.jobsUpdated + out.jobsSkippedCarry, 0);
  assert.deepEqual(out.changed, []);
  const row = db.upserts[0][0];
  assert.equal(row.content_hash, 'stored-hash');
  assert.deepEqual(row.skills, ['go']);
  assert.deepEqual(row.role_families, ['backend']);
  assert.equal(row.seniority, 'senior');
  assert.equal(row.apply_url, 'https://x.test/carry/1');
  assert.equal(row.location_raw, 'Berlin');
  assert.equal(row.is_active, true);
  assert.equal(row.last_seen_at, RUN);
  assert.equal(row.description_text, undefined);
  assert.deepEqual(db.jobs[0].embedding, [1], 'the vector is untouched');
});

test('carried: never embedded, even when the stored key is stale; others still are', async () => {
  const { db, run } = carrySetup({ embedding_key: 'old' });
  const embedded = [];
  const embedder = { async embed(texts) { embedded.push(...texts); return texts.map(() => [0]); } };
  const out = await run(ok([{ id: 1 }, { id: 2 }]), {
    embedder, embedText: (job) => job.title, embeddingKey: (h) => `${h}:v1`, embedBudget: { remaining: 10 },
  });
  assert.equal(out.jobsCarried, 1);
  assert.equal(out.jobsSkippedCarry, 1);
  assert.equal(out.embedded, 0);
  assert.deepEqual(embedded, []);
  assert.deepEqual(db.embeddingCalls, []);
});

test('carried: with no stored row it is skipped and counted, nothing is written for it', async () => {
  const { db, run } = carrySetup();
  const out = await run(ok([{ id: 1 }, { id: 99 }]));
  assert.equal(out.status, 'ok');
  assert.equal(out.jobsSkippedCarry, 1);
  assert.equal(out.jobsCarried, 1);
  assert.equal(out.jobsNew, 0);
  assert.deepEqual(db.upserts[0].map((r) => r.external_id), ['1']);
  assert.equal(db.jobs.length, 1);
});

test('carried: a board of only unknown carried postings writes nothing and still succeeds', async () => {
  const { db, run } = carrySetup();
  const out = await run(ok([{ id: 99 }]));
  assert.equal(out.status, 'ok');
  assert.equal(out.jobsSkippedCarry, 1);
  assert.equal(db.calls.includes('upsertJobs'), false);
  assert.equal(out.jobsDeactivated, 1, 'row 1 was not listed, so it is gone');
});

test('carried: a carried posting is not deactivated, and carried rows ignore the cutoff', async () => {
  const { db, run } = carrySetup();
  const out = await run(ok([{ id: 1 }]), { cutoff: '2026-12-31T00:00:00.000Z' });
  assert.equal(out.jobsDeactivated, 0);
  assert.equal(out.jobsCarried, 1);
  assert.equal(out.jobsSkippedCap, 0);
  assert.equal(db.jobs[0].is_active, true);
});

test('carried and new postings mix: the new one is hashed, extracted and counted new', async () => {
  const mixed = {
    ats: 'smartrecruiters',
    normalize: (p) => (p.carried ? carrySource.normalize(p) : { ...source.normalize(p), apply_url: `https://x.test/${p.id}` }),
  };
  const { db, company, log } = carrySetup();
  const out = await syncCompany({
    db, company: { ...company }, source: mixed, runIso: RUN, log,
    result: ok([{ id: 1, carried: true }, { id: 2 }]),
    extract: () => ({ skills: ['s'], role_families: [], seniority: null }),
  });
  assert.equal(out.jobsNew, 1);
  assert.equal(out.jobsCarried, 1);
  assert.equal(out.jobsUnchanged, 1);
  assert.equal(db.jobs.find((j) => j.external_id === '2').content_hash, contentHash(source.normalize({ id: 2 })));
});

test('existingRows replaces the database read', async () => {
  const { db, run } = carrySetup();
  const rows = [{ external_id: '1', content_hash: 'given-hash', is_active: true, embedding_key: null, skills: ['rust'], role_families: [], seniority: null }];
  const out = await run(ok([{ id: 1 }]), { existingRows: rows });
  assert.equal(db.calls.includes('listCompanyJobs'), false);
  assert.equal(db.upserts[0][0].content_hash, 'given-hash');
  assert.deepEqual(db.upserts[0][0].skills, ['rust']);
  assert.equal(out.jobsCarried, 1);

  const read = carrySetup();
  await read.run(ok([{ id: 1 }]));
  assert.ok(read.db.calls.includes('listCompanyJobs'), 'without it the db is read');
  const empty = carrySetup();
  const none = await empty.run(ok([{ id: 1 }]), { existingRows: [] });
  assert.equal(none.jobsSkippedCarry, 1, 'an empty list is a list');
  assert.equal(empty.db.calls.includes('listCompanyJobs'), false);
});
