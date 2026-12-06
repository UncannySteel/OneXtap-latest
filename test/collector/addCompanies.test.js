import test from 'node:test';
import assert from 'node:assert/strict';
import { addCompanies } from '../../collector/add-companies.js';
import { createFakeDb } from './fakeDb.js';

// boards: { 'ats:slug': { postings: n, companyName } }; anything else is not_found.
function makeSource(ats, boards, probed) {
  return {
    ats,
    async fetchBoard(_http, slug) {
      probed.push(`${ats}:${slug}`);
      const b = boards[`${ats}:${slug}`];
      if (!b) return { ok: false, reason: 'not_found', status: 404, attempts: 1 };
      return {
        ok: true,
        postings: Array.from({ length: b.postings }, (_, i) => ({ id: i })),
        companyName: b.companyName,
        attempts: 1,
      };
    },
  };
}

function setup(boards = {}) {
  const probed = [];
  const sources = {
    greenhouse: makeSource('greenhouse', boards, probed),
    lever: makeSource('lever', boards, probed),
  };
  const db = createFakeDb();
  const lines = [];
  const go = (inputs, dryRun = false) =>
    addCompanies({ inputs, dryRun, sources, http: {}, db, out: (l) => lines.push(l) });
  return { probed, db, lines, go };
}

test('a careers URL is detected and the board is upserted as manual', async () => {
  const { db, lines, go } = setup({ 'lever:acme': { postings: 12, companyName: 'Acme' } });
  const code = await go(['https://jobs.lever.co/acme']);
  assert.equal(code, 0);
  assert.equal(db.companies.length, 1);
  assert.deepEqual(
    [db.companies[0].ats, db.companies[0].slug, db.companies[0].name, db.companies[0].source],
    ['lever', 'acme', 'Acme', 'manual'],
  );
  assert.match(lines[0], /lever:acme/);
  assert.match(lines[0], /12/);
  assert.match(lines[0], /added/);
});

test('a bare slug probes the sources in order and the first with postings wins', async () => {
  const { probed, db, go } = setup({ 'lever:acme': { postings: 3 }, 'greenhouse:acme': { postings: 0 } });
  assert.equal(await go(['acme']), 0);
  assert.deepEqual(probed, ['greenhouse:acme', 'lever:acme']);
  assert.equal(db.companies[0].ats, 'lever');

  const first = setup({ 'greenhouse:acme': { postings: 2 }, 'lever:acme': { postings: 9 } });
  await first.go(['acme']);
  assert.deepEqual(first.probed, ['greenhouse:acme']);
  assert.equal(first.db.companies[0].ats, 'greenhouse');
});

test('a board with zero postings is rejected and not inserted', async () => {
  const { db, lines, go } = setup({ 'greenhouse:empty': { postings: 0 } });
  assert.equal(await go(['greenhouse:empty']), 1);
  assert.equal(db.companies.length, 0);
  assert.match(lines[0], /invalid/);
  assert.match(lines[0], /empty/);
});

test('an unknown board is rejected with its reason', async () => {
  const { db, lines, go } = setup();
  assert.equal(await go(['ghost']), 1);
  assert.equal(db.companies.length, 0);
  assert.match(lines[0], /invalid: not_found/);
});

test('an ats without a source is reported and not inserted, with no request made', async () => {
  const { probed, db, lines, go } = setup();
  assert.equal(await go(['https://jobs.ashbyhq.com/acme']), 1);
  assert.deepEqual(probed, []);
  assert.equal(db.companies.length, 0);
  assert.match(lines[0], /ats not supported yet/);
  assert.match(lines[0], /acme/);
});

test('unrecognised input is reported', async () => {
  const { db, lines, go } = setup();
  assert.equal(await go(['https://www.linkedin.com/jobs/view/123']), 1);
  assert.equal(db.companies.length, 0);
  assert.match(lines[0], /not recognised/);
});

test('--dry-run never touches the database and reports a dry run', async () => {
  const { db, lines, go } = setup({ 'greenhouse:acme': { postings: 5 } });
  assert.equal(await go(['greenhouse:acme'], true), 0);
  assert.deepEqual(db.calls, []);
  assert.match(lines[0], /dry run/);
  assert.match(lines[0], /acme/);
  assert.match(lines[0], /5/);
});

test('an existing board is reported as already present (reactivated)', async () => {
  const { db, lines, go } = setup({ 'greenhouse:acme': { postings: 5 } });
  const row = db.addCompany({ ats: 'greenhouse', slug: 'acme', is_active: false, consecutive_failures: 5, source: 'seed' });
  assert.equal(await go(['greenhouse:acme']), 0);
  assert.match(lines[0], /already present \(reactivated\)/);
  assert.equal(row.is_active, true);
  assert.equal(row.consecutive_failures, 0);
  assert.equal(row.source, 'seed');
});

test('exit code is 1 when any input fails, and the good ones are still added', async () => {
  const { db, lines, go } = setup({ 'greenhouse:acme': { postings: 5 } });
  assert.equal(await go(['greenhouse:acme', 'nonsense!!', 'greenhouse:ghost']), 1);
  assert.equal(db.companies.length, 1);
  assert.equal(lines.length, 3);
});

test('a database error on one input is reported and fails the run', async () => {
  const probed = [];
  const db = createFakeDb({ fail: { upsertCompany: true } });
  const lines = [];
  const sources = { greenhouse: makeSource('greenhouse', { 'greenhouse:acme': { postings: 1 } }, probed) };
  const code = await addCompanies({ inputs: ['greenhouse:acme'], dryRun: false, sources, http: {}, db, out: (l) => lines.push(l) });
  assert.equal(code, 1);
  assert.match(lines[0], /invalid: database error/);
});

test('no inputs prints usage and exits 1', async () => {
  const { lines, go } = setup();
  assert.equal(await go([]), 1);
  assert.match(lines[0], /usage/);
});

test('a source with probeBoard is probed with it; fetchBoard is not called', async () => {
  const calls = [];
  const sources = {
    smartrecruiters: {
      ats: 'smartrecruiters',
      async fetchBoard() {
        calls.push('fetchBoard');
        return { ok: true, postings: [], attempts: 1 };
      },
      async probeBoard(_http, slug) {
        calls.push(`probeBoard:${slug}`);
        return { ok: true, postings: [{ id: 1 }, { id: 2 }], companyName: 'Acme Inc', attempts: 1 };
      },
    },
  };
  const db = createFakeDb();
  const lines = [];
  const code = await addCompanies({
    inputs: ['https://jobs.smartrecruiters.com/Acme'], dryRun: false, sources, http: {}, db, out: (l) => lines.push(l),
  });
  assert.equal(code, 0);
  assert.deepEqual(calls, ['probeBoard:Acme']);
  assert.deepEqual([db.companies[0].ats, db.companies[0].slug, db.companies[0].name], ['smartrecruiters', 'Acme', 'Acme Inc']);
  assert.match(lines[0], /smartrecruiters:Acme 2 postings: added/);
});

test('a probeBoard failure is reported with its reason; other sources still use fetchBoard', async () => {
  const probed = [];
  const sources = {
    greenhouse: makeSource('greenhouse', { 'greenhouse:acme': { postings: 1 } }, probed),
    smartrecruiters: {
      ats: 'smartrecruiters',
      async probeBoard() {
        return { ok: false, reason: 'no postings', status: 200, attempts: 1 };
      },
    },
  };
  const lines = [];
  const run = (input) => addCompanies({ inputs: [input], dryRun: true, sources, http: {}, db: null, out: (l) => lines.push(l) });
  assert.equal(await run('smartrecruiters:Ghost'), 1);
  assert.match(lines[0], /smartrecruiters:Ghost: invalid: no postings/);
  assert.equal(await run('greenhouse:acme'), 0);
  assert.deepEqual(probed, ['greenhouse:acme']);
});
