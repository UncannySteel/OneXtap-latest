import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { extractJob, fromResume, buildCandidate, scoreJob, matchJobs } from '../../src/jobmatch/index.js';

mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11') }); // years must not drift
const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const jobs = readdirSync(new URL('../fixtures/jd/', import.meta.url)).filter((f) => f !== 'labels.json').map((f) => {
  const { ats, slug, externalId, title, url, locationRaw, workplace, descriptionText } = read(`../fixtures/jd/${f}`);
  return { id: `${ats}:${slug}:${externalId}`, title, url, posted: null, ...extractJob({ title, descriptionText, locationRaw, workplace }) };
});
const prefs = (roles) => ({ roles, countries: [], remoteOk: true, remoteOnly: false, postedWithinDays: null, minScore: 50 });
const set = (a) => [...new Set(a)].sort();

test('54 real postings are loaded', () => assert.equal(jobs.length, 54));

for (const [resume, group] of [['sdet', 'qa'], ['backend', 'engineering'], ['data', 'data'], ['frontend', 'engineering'], ['sales', 'sales'], ['marketing', 'marketing'], ['finance', 'finance']]) {
  test(`${resume} resume matches ${group} postings`, () => {
    const c = buildCandidate(fromResume(read(`../fixtures/resumes/${resume}.json`)));
    assert.ok(c.roles.primary.length > 0);
    for (const r of c.roles.primary) assert.equal(r.group, group, r.id);
    const matches = matchJobs(jobs, c, prefs(c.roles.primary));
    assert.ok(matches.length >= 1);
    matches.forEach(({ job, result }, n) => {
      assert.ok(job.groups.includes(group), job.id);
      assert.ok(Number.isInteger(result.score) && result.score >= 50 && result.score <= 100, job.id);
      if (n) assert.ok(matches[n - 1].result.score >= result.score);
      assert.deepEqual(set([...result.matched, ...result.missing]), set(job.req), job.id);
      assert.ok(!result.matched.some((s) => result.missing.includes(s)), job.id);
      assert.ok(result.matched.every((s) => c.skills.includes(s)), job.id);
    });
  });
}

test('sdet what-ifs', () => {
  const input = fromResume(read('../fixtures/resumes/sdet.json'));
  const c = buildCandidate(input);
  const zero = buildCandidate(input, { years: 0 });
  const p = prefs(c.roles.primary);
  for (const job of jobs.filter((j) => j.minYears >= 2)) {
    assert.ok(scoreJob(job, zero, p).score <= scoreJob(job, c, p).score, job.id);
  }
  assert.ok(matchJobs(jobs, c, prefs([...c.roles.primary, ...c.roles.related])).length >= matchJobs(jobs, c, p).length);
});
