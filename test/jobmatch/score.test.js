import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreJob, matchJobs } from '../../src/jobmatch/score.js';

const role = (id, tier, label = id) => ({ id, label, group: 'g', tier, filter: { positive: [], negative: [] } });
const cand = { years: 4, level: 'mid', skills: ['a', 'b', 'c', 'd'] };
const prefs = (o = {}) => ({ roles: [role('r1', 'primary')], countries: [], remoteOk: false, remoteOnly: false, postedWithinDays: null, ...o });
const job = (o = {}) => ({ id: 'j', title: 'T', roles: ['r1'], countries: ['GB'], remote: 'onsite', posted: '2026-01-01', level: null, req: ['a', 'b', 'c'], pref: [], minYears: null, ...o });
const parts = (j, p = prefs(), c = cand) => scoreJob(j, c, p).parts;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('title tiers and best tier wins', () => {
  const p = prefs({ roles: [role('r1', 'primary'), role('r2', 'secondary'), role('r3', 'adjacent')] });
  for (const [id, tier, v] of [['r1', 'primary', 1], ['r2', 'secondary', 0.8], ['r3', 'adjacent', 0.6]]) {
    const r = scoreJob(job({ roles: [id] }), cand, p);
    assert.equal(r.tier, tier);
    assert.equal(r.parts.title, v);
  }
  assert.equal(scoreJob(job({ roles: ['r3', 'r2'] }), cand, p).tier, 'secondary');
  assert.equal(scoreJob(job({ roles: ['r3', 'r1'] }), cand, p).tier, 'primary');
});

test('custom role matches by title filter', () => {
  const custom = { ...role('c1', 'secondary'), custom: true, filter: { positive: ['plumber'], negative: [] } };
  const p = prefs({ roles: [custom] });
  assert.equal(scoreJob(job({ title: 'Master Plumber', roles: [] }), cand, p).tier, 'secondary');
  assert.equal(scoreJob(job({ title: 'Cook', roles: [] }), cand, p).parts.title, 0);
});

test('partial needs an unclassified job sharing a distinctive word', () => {
  const p = prefs({ roles: [role('r1', 'primary', 'Senior Data Engineer')] });
  const r = scoreJob(job({ title: 'Data Wrangler', roles: [] }), cand, p);
  assert.deepEqual([r.tier, r.parts.title], ['partial', 0.4]);
  assert.equal(scoreJob(job({ title: 'Senior Engineer', roles: [] }), cand, p).parts.title, 0);
  assert.equal(scoreJob(job({ title: 'Data Wrangler', roles: ['other'] }), cand, p).parts.title, 0);
});

test('requirements by listed count', () => {
  near(parts(job({ req: [] })).requirements, 0.8);
  assert.ok(scoreJob(job({ req: [] }), cand, prefs()).flags.includes('low_detail'));
  near(parts(job({ req: ['a'] })).requirements, (1 + 2 * 0.8) / 3);
  near(parts(job({ req: ['a', 'x'] })).requirements, (1 + 0.8) / 3);
  const r3 = scoreJob(job({ req: ['a', 'b', 'x'] }), cand, prefs());
  near(r3.parts.requirements, 2 / 3);
  assert.ok(!r3.flags.includes('low_detail'));
  assert.deepEqual([r3.matched, r3.missing], [['a', 'b'], ['x']]);
  near(parts(job({ req: ['a', 'b', 'c', 'x'] })).requirements, 0.75);
});

test('pref adds a bonus, caps at 1, never subtracts', () => {
  near(parts(job({ req: ['a', 'b', 'x'], pref: ['a', 'y'] })).requirements, 2 / 3 + 0.05);
  near(parts(job({ pref: ['a'] })).requirements, 1);
  near(parts(job({ req: ['a', 'b', 'x'], pref: ['y', 'z'] })).requirements, 2 / 3);
});

test('experience branches', () => {
  assert.equal(parts(job({ minYears: 5 })).experience, 1);
  assert.equal(parts(job({ minYears: 0 })).experience, 1);
  const above = scoreJob(job({ minYears: 5.5 }), cand, prefs());
  assert.equal(above.parts.experience, 0.2);
  assert.ok(above.flags.includes('above_band'));
  assert.equal(parts(job({ level: 'mid' })).experience, 1);
  assert.equal(parts(job({ level: 'senior' })).experience, 0.7);
  assert.equal(parts(job({ level: 'principal' })).experience, 0.3);
  assert.equal(parts(job({ level: 'manager' }), prefs(), { ...cand, level: 'senior' }).experience, 0.7);
  assert.equal(parts(job({ level: 'manager' }), prefs(), { ...cand, level: 'staff' }).experience, 1);
  assert.equal(parts(job()).experience, 0.8);
  assert.equal(parts(job({ level: 'principal', minYears: 1 })).experience, 1);
});

test('location_unknown flag', () => {
  assert.ok(scoreJob(job({ countries: [] }), cand, prefs()).flags.includes('location_unknown'));
  assert.ok(!scoreJob(job({ countries: [], remote: 'remote' }), cand, prefs()).flags.includes('location_unknown'));
  assert.deepEqual(scoreJob(job(), cand, prefs()).flags, []);
});

test('score arithmetic', () => {
  // title .8 (secondary), req 2/3 + .05, exp .7 (senior vs mid): .24 + .4*.71667 + .21 = .73667
  const p = prefs({ roles: [role('r1', 'secondary')] });
  const r = scoreJob(job({ req: ['a', 'b', 'x'], pref: ['a', 'y'], level: 'senior' }), cand, p);
  assert.equal(r.score, 74);
});

test('thin postings the CV does not fully meet cap at thinCap', () => {
  const s = (o) => scoreJob(job({ minYears: 0, ...o }), cand, prefs());
  assert.equal(s({ req: [] }).score, 79); // 92 uncapped
  const lacks = s({ req: ['a', 'x'], pref: ['a'] }); // 88 uncapped
  assert.equal(lacks.score, 79);
  assert.ok(lacks.flags.includes('low_detail'));
  assert.deepEqual([lacks.matched, lacks.missing, lacks.tier], [['a'], ['x'], 'primary']);
  near(lacks.parts.requirements, 0.7);
  assert.equal(s({ req: ['a', 'b'] }).score, 97);
  assert.equal(s({ req: ['a', 'b', 'x'] }).score, 87);
  assert.equal(matchJobs([job({ minYears: 0, req: ['a', 'x'], pref: ['a'] })], cand, prefs({ minScore: 50 }))[0].result.score, 79);
});

test('location filter', () => {
  const js = {
    inOffice: job({ id: 'inOffice', countries: ['IN'] }),
    inRemote: job({ id: 'inRemote', countries: ['IN'], remote: 'remote' }),
    usRemote: job({ id: 'usRemote', countries: ['US'], remote: 'remote' }),
    remoteNoCountry: job({ id: 'remoteNoCountry', countries: [], remote: 'remote' }),
    usOffice: job({ id: 'usOffice', countries: ['US'] }),
    unknown: job({ id: 'unknown', countries: [], remote: 'unknown' }),
  };
  const kept = (p) => Object.keys(js).filter((k) => matchJobs([js[k]], cand, prefs({ minScore: 0, countries: ['IN'], ...p })).length);
  // columns: remoteOk true, true + remoteOnly, false, false + remoteOnly
  const table = {
    inOffice: [1, 0, 1, 0], inRemote: [1, 1, 1, 1], usRemote: [1, 1, 0, 0],
    // no country stated: never taken for the chosen one; a remote one is "from elsewhere", behind its switch
    remoteNoCountry: [1, 1, 0, 0], usOffice: [0, 0, 0, 0], unknown: [0, 0, 0, 0],
  };
  [[true, false], [true, true], [false, false], [false, true]].forEach(([remoteOk, remoteOnly], col) => {
    assert.deepEqual(kept({ remoteOk, remoteOnly }), Object.keys(table).filter((k) => table[k][col]), `remoteOk ${remoteOk}, remoteOnly ${remoteOnly}`);
  });
  const all = (p) => matchJobs(Object.values(js), cand, prefs({ minScore: 0, countries: [], ...p })).map((m) => m.job.id).sort();
  assert.deepEqual(all({}), Object.keys(js).sort());
  assert.deepEqual(all({ remoteOnly: true }), ['inRemote', 'remoteNoCountry', 'usRemote']);
});

test('posted filter', () => {
  const day = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  const js = [job({ id: 'new', posted: day(1) }), job({ id: 'old', posted: day(30) }), job({ id: 'none', posted: null })];
  const ids = (d) => matchJobs(js, cand, prefs({ postedWithinDays: d })).map((m) => m.job.id).sort();
  assert.deepEqual(ids(null), ['new', 'none', 'old']);
  assert.deepEqual(ids(7), ['new', 'none']);
});

test('title filter, minScore, duplicates and sorting', () => {
  const js = [job({ id: 'x', roles: ['other'] }), job({ id: 'lo', req: ['x', 'y', 'z'], minYears: 20 }),
    job({ id: 'a', posted: '2026-01-01' }), job({ id: 'b', posted: '2026-03-01' }), job({ id: 'n', posted: null }),
    job({ id: 'a', posted: '2026-05-05', req: [] })];
  const out = matchJobs(js, cand, prefs());
  assert.deepEqual(out.map((m) => m.job.id), ['b', 'a', 'n']);
  assert.equal(out[1].job.posted, '2026-01-01');
  assert.deepEqual(matchJobs(js, cand, prefs({ minScore: 0 })).map((m) => m.job.id).includes('lo'), true);
  assert.equal(matchJobs([job({ req: ['x', 'y', 'z'], minYears: 20 })], cand, prefs({ minScore: 1 })).length, 1);
});

test('50,000 jobs score in time', () => {
  const sk = Array.from({ length: 60 }, (_, i) => `s${i}`);
  const p = prefs({ roles: [role('r0', 'primary'), role('r1', 'secondary'), role('r2', 'adjacent')], countries: ['GB', 'DE'], remoteOk: true });
  const c = { years: 5, level: 'senior', skills: sk.slice(0, 30) };
  const lv = ['junior', 'mid', 'senior', 'staff', null];
  const js = Array.from({ length: 50000 }, (_, i) => job({
    id: i, roles: [`r${i % 8}`], req: sk.slice(i % 50, (i % 50) + (i % 6)), pref: sk.slice(i % 40, (i % 40) + (i % 4)),
    level: lv[i % 5], minYears: i % 3 ? null : i % 9, countries: i % 7 ? ['GB'] : ['US'], remote: i % 5 ? 'onsite' : 'remote',
    posted: i % 11 ? '2026-02-01' : null,
  }));
  matchJobs(js, c, p);
  const t = performance.now();
  matchJobs(js, c, p);
  const ms = performance.now() - t;
  assert.ok(ms < 1000, `${ms} ms`);
});
