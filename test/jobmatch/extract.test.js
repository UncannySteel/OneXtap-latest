import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { extractJob } from '../../src/jobmatch/extract.js';
import { classifyTitle } from '../../src/jobmatch/titles.js';
import { ROLES, GROUPS } from '../../src/jobmatch/data/roles.js';
import { SKILLS } from '../../src/jobmatch/data/skills.js';

const EMPTY = { roles: [], groups: ['other'], level: null, req: [], pref: [], minYears: null, degree: null, countries: [], remote: 'unknown', lang: 'und' };
const groupsOf = (title) => classifyTitle(title).map((id) => ROLES.find((r) => r.id === id).group);

const POSTING = {
  title: 'Senior QA Automation Engineer',
  locationRaw: 'Austin, TX',
  workplace: 'hybrid',
  descriptionText: `We are building a payments platform and need a Senior QA Automation Engineer to own our test strategy across web and API.

Requirements
- 5+ years of experience in QA
- Strong Python and Selenium skills
- Bachelor's degree in Computer Science or equivalent

Nice to have
- Experience with Kubernetes

We offer a great team, flexible hours and a friendly office in downtown Austin where everyone helps each other ship quality software.`,
};

test('extractJob: full posting', () => {
  assert.deepEqual(extractJob(POSTING), {
    roles: ['qa_automation'],
    groups: ['qa'],
    level: 'senior',
    req: ['python', 'selenium'],
    pref: ['kubernetes'],
    minYears: 5,
    degree: 'bachelor',
    countries: ['US'],
    remote: 'hybrid',
    lang: 'en',
  });
});

test('extractJob: odd input returns the empty shape', () => {
  for (const x of [undefined, {}, null, 42, { title: null, descriptionText: null, locationRaw: null }, { title: 7, descriptionText: 7, countryHints: 7 }]) {
    assert.deepEqual(extractJob(x), EMPTY);
  }
  assert.deepEqual(Object.keys(extractJob()), Object.keys(EMPTY));
});

test('extractJob: workplace, remote, country hints and language', () => {
  assert.equal(extractJob({ title: 'Engineer', workplace: 'remote' }).remote, 'remote');
  assert.equal(extractJob({ title: 'Engineer', workplace: 'hybrid' }).remote, 'hybrid');
  assert.equal(extractJob({ title: 'Engineer', workplace: 'onsite' }).remote, 'onsite');
  assert.deepEqual(extractJob({ title: 'Engineer', countryHints: ['DE'] }).countries, ['DE']);
  const de = 'Wir suchen einen erfahrenen Softwareentwickler für unser Team in Berlin. Sie arbeiten eng mit dem Produktteam zusammen und entwickeln neue Funktionen für unsere Kunden. Wir bieten Ihnen ein attraktives Gehalt und flexible Arbeitszeiten.';
  assert.equal(extractJob({ title: 'Softwareentwickler', descriptionText: de }).lang, 'de');
});

test('audit title regressions', () => {
  for (const t of ['Network Automation Engineer', 'Build Automation Engineer', 'Board Test Engineer']) assert.ok(!groupsOf(t).includes('qa'), t);
  for (const t of ['Dev Tester', 'Performance Testing Lead']) assert.ok(groupsOf(t).includes('qa'), t);
  assert.deepEqual(classifyTitle('Manager, Engineering'), classifyTitle('Engineering Manager'));
  assert.ok(groupsOf('IT Operations Engineer').includes('it'));
  assert.ok(!classifyTitle('IT Operations Engineer').includes('backend'));
  assert.ok(!classifyTitle('Developer Advocate').includes('backend'));
});

test('role catalogue integrity', () => {
  const ids = new Set(ROLES.map((r) => r.id));
  const skills = new Set(SKILLS.map((s) => s.id));
  assert.ok(ROLES.length >= 80, `${ROLES.length} roles`);
  assert.equal(ids.size, ROLES.length, 'unique ids');
  assert.deepEqual(GROUPS.filter((g) => !ROLES.some((r) => r.group === g)), [], 'unused groups');
  for (const r of ROLES) {
    assert.ok(GROUPS.includes(r.group), `${r.id} group`);
    assert.ok(r.titles.positive.length > 0, `${r.id} positive titles`);
    for (const s of r.skills) assert.ok(skills.has(s), `${r.id} skill ${s}`);
    for (const x of r.related) {
      assert.ok(ids.has(x.id) && x.id !== r.id, `${r.id} related ${x.id}`);
      assert.ok(['secondary', 'adjacent'].includes(x.tier), `${r.id} tier ${x.tier}`);
    }
  }
});

const dir = new URL('../fixtures/jd/', import.meta.url);
const labels = JSON.parse(readFileSync(new URL('labels.json', dir), 'utf8'));
const files = readdirSync(dir).filter((f) => f !== 'labels.json' && f.endsWith('.json'));
const postings = files.map((f) => [f, JSON.parse(readFileSync(new URL(f, dir), 'utf8'))]);

test('real postings against hand labels', () => {
  const kinds = { roles: [0, 0, []], req: [0, 0, []], notReq: [0, 0, []], minYears: [0, 0, []], degree: [0, 0, []] };
  const score = (k, f, ok, why) => { const s = kinds[k]; s[1]++; if (ok) s[0]++; else s[2].push(`${f}: ${why}`); };
  for (const [f, p] of postings) {
    const l = labels[f];
    if (!l) continue;
    const x = extractJob(p);
    assert.equal(x.lang, 'en', `${f} lang`);
    if (l.roles) score('roles', f, l.roles.some((r) => x.roles.includes(r)), `want one of ${l.roles}, got ${x.roles}`);
    for (const s of l.req ?? []) score('req', f, x.req.includes(s), `missing ${s}`);
    for (const s of l.notReq ?? []) score('notReq', f, !x.req.includes(s), `unwanted ${s}`);
    if ('minYears' in l) score('minYears', f, x.minYears === l.minYears, `want ${l.minYears}, got ${x.minYears}`);
    if ('degree' in l) score('degree', f, x.degree === l.degree, `want ${l.degree}, got ${x.degree}`);
  }
  const min = { roles: 0.9, req: 0.8, notReq: 0.9, minYears: 0.9, degree: 0.9 };
  for (const [k, [ok, n, misses]] of Object.entries(kinds)) {
    assert.ok(n > 0, `${k} has no labels`);
    assert.ok(ok / n >= min[k], `${k} ${(ok / n).toFixed(3)} < ${min[k]} (${ok}/${n}); misses:\n${misses.join('\n')}`);
  }
});

test('speed: average per posting', (t) => {
  assert.equal(postings.length, 54);
  const passes = 20;
  const start = performance.now();
  for (let i = 0; i < passes; i++) for (const [, p] of postings) extractJob(p);
  const avg = (performance.now() - start) / (passes * postings.length);
  t.diagnostic(`extractJob average ${avg.toFixed(3)} ms per posting`);
  assert.ok(avg < 3, `${avg} ms`);
});

test('skills settle bare tester and quality titles in postings', () => {
  const g = (title, d) => extractJob({ title, descriptionText: d }).groups;
  for (const t of ['Test Engineer', 'Quality Engineer']) assert.deepEqual(g(t, 'Requirements\n• Selenium and Java'), ['qa'], t);
  for (const t of ['Spacecraft Systems Integration & Test Engineer', 'Test Engineer', 'Drivetrain Test Engineer', 'Quality Engineer']) assert.ok(!g(t, 'Requirements\n• Python\n• Experience with test automation and test plans\n• Jira').includes('qa'), t);
  assert.ok(!g('Senior Director, GMP Quality Assurance', 'Requirements\n• API testing and release').includes('qa'));
});
