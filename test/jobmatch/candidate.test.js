import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildCandidate, detectExperience, fromProfile, fromResume } from '../../src/jobmatch/candidate.js';
import { compileTitleFilter } from '../../src/jobmatch/titles.js';
import { ROLES } from '../../src/jobmatch/data/roles.js';
import { extractSkills } from '../../src/jobmatch/skills.js';

const fixture = (n) => JSON.parse(readFileSync(new URL(`../fixtures/resumes/${n}.json`, import.meta.url), 'utf8'));
const NAMES = ['sdet', 'backend', 'data', 'frontend', 'sales', 'marketing', 'finance'];
const group = (id) => ROLES.find((r) => r.id === id)?.group;
const empty = { experience: [], skills: [], education: [], summary: '', text: '', country: null };
const now = () => mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11') });

test('re-exports detectExperience', () => assert.equal(typeof detectExperience, 'function'));

test('fromResume maps parsed records and fixtures', () => {
  const rec = fromResume({ cvText: 'Sam Lee\nBengaluru, India | sam@example.com', parsed: {
    skills: ['Java', { name: ' SQL ' }, '', null], summary: 'Hi',
    experience: [{ company: 'A', title: 'QA Engineer', startDate: '2020-01', endDate: 'Present', description: 'tests' }, { title: '', company: '', description: '' }],
    education: [{ degree: 'BSc', field: 'CS' }] } });
  assert.deepEqual(rec.skills, ['Java', 'SQL']);
  assert.deepEqual(rec.experience, [{ title: 'QA Engineer', company: 'A', start: '2020-01', end: 'Present', current: false, type: '', description: 'tests' }]);
  assert.equal(rec.country, null);
  const fx = fromResume(fixture('sdet'));
  assert.match(fx.experience[0].description, /Playwright/);
  assert.equal(fx.experience[0].start, '2023-02');
  assert.equal(fx.text, fixture('sdet').cvText);
  assert.match(fromResume({ parsed: { summary: 'Hello', skills: ['Go'] } }).text, /Hello\nGo/);
});

test('the resume text is never read for a country', () => {
  const c = (cvText) => fromResume({ cvText }).country;
  assert.equal(c('Georgia Smith\nLondon, UK'), null);
  assert.equal(c('Alex\nalex@example.com | linkedin.com/in/alex | Bengaluru, India'), null);
  assert.equal(c('Alex\nMarketing Manager, Acme Toronto, Canada'), null);
  for (const n of NAMES) assert.equal(fromResume(fixture(n)).country, null, n);
});

test('fromProfile maps profiles', () => {
  const blank = { company: '', title: '', start: '', end: '', startDate: '', endDate: '', description: '', type: '', isCurrent: false };
  const p = fromProfile({ autofillData: { experience: [blank, { ...blank, title: 'Dev', company: 'B', startDate: '2021', isCurrent: true, type: 'full' }],
    education: [{ degree: 'MSc', field: 'Math', school: 'X' }], skills: ['Go'], address: { country: 'United States' } } });
  assert.equal(p.experience.length, 1);
  assert.deepEqual(p.experience[0], { title: 'Dev', company: 'B', start: '2021', end: '', current: true, type: 'full', description: '' });
  assert.equal(p.country, 'US');
  assert.deepEqual(p.education, [{ degree: 'MSc', field: 'Math' }]);
  const job = fromProfile({ autofillData: { experience: [], currentJob: { title: 'Nurse', company: 'H' } } });
  assert.equal(job.experience[0].title, 'Nurse');
  assert.equal(job.experience[0].current, true);
  assert.equal(fromProfile({ experience: [{ title: 'Nurse' }], country: 'Canada' }).country, 'CA');
  assert.equal(fromProfile({ autofillData: { experience: [{ title: 'Nurse' }], currentJob: { title: 'Nurse' } } }).experience.length, 1);
});

test('skills: bare Go and R in the skills list are found', () => {
  const want = extractSkills('using Go\nusing R');
  assert.equal(want.length, 2);
  const got = buildCandidate({ ...empty, skills: ['Go', 'R'] }).skills;
  for (const id of want) assert.ok(got.includes(id));
});

test('degree is the highest, else null', () => {
  const deg = (...d) => buildCandidate({ ...empty, education: d.map((degree) => ({ degree, field: 'Physics' })) }).degree;
  assert.equal(deg('Bachelor of Science', 'Master of Science'), 'master');
  assert.equal(deg('PhD', 'Bachelor of Science'), 'phd');
  assert.equal(deg('High school'), null);
  assert.equal(buildCandidate(empty).degree, null);
});

test('overrides', () => {
  mock.timers.reset();
  now();
  const input = fromResume(fixture('sdet'));
  const base = buildCandidate(input);
  assert.ok(base.years > 0);
  const o = buildCandidate(input, { years: 0, level: 'staff' });
  assert.equal(o.years, 0);
  assert.equal(o.level, 'staff');
  assert.deepEqual(o.detected, { years: base.years, level: base.level });
  assert.equal(buildCandidate(input, { level: 'junior' }).years, base.years);
  const custom = buildCandidate(input, { customRoles: ['Senior Falconry Wrangler (Remote)'] });
  assert.ok(custom.roles.primary.some((r) => r.id === 'custom_falconry_wrangler' && r.label === 'Falconry Wrangler' && r.custom));
  const none = buildCandidate(input, { customRoles: ['Zz Qq'], roles: { remove: ['custom_zz_qq'] } });
  assert.ok(!none.roles.primary.some((r) => r.id === 'custom_zz_qq'));
  mock.timers.reset();
});

test('roles overrides add and remove', () => {
  const id = ROLES[0].id;
  const input = { ...empty, experience: [{ title: 'Zz Qq Xx', company: '', start: '', end: '', current: false, type: '', description: '' }] };
  const added = buildCandidate(input, { roles: { add: [id, 'no_such_role'] } });
  assert.deepEqual(added.roles.primary.map((r) => r.id), [id, 'custom_zz_qq_xx']);
  assert.equal(added.roles.primary[0].tier, 'primary');
  const removed = buildCandidate(input, { roles: { add: [id], remove: [id, 'custom_zz_qq_xx'] } });
  assert.equal(removed.roles.primary.length, 0);
  assert.ok(!removed.roles.related.some((r) => r.id === id));
});

test('the fallback custom role survives added roles and can be removed', () => {
  const input = { ...empty, experience: [{ title: 'Falconry Wrangler Zz', company: '', start: '', end: '', current: false, type: '', description: '' }] };
  const ids = (o) => buildCandidate(input, o).roles.primary.map((r) => r.id);
  assert.deepEqual(ids({ roles: { add: ['qa_automation'] } }), ['qa_automation', 'custom_falconry_wrangler_zz']);
  assert.deepEqual(ids({ roles: { add: ['qa_automation'], remove: ['custom_falconry_wrangler_zz'] } }), ['qa_automation']);
});

test('SDET fixture', () => {
  const c = buildCandidate(fromResume(fixture('sdet')));
  assert.ok(c.roles.primary.some((r) => r.id === 'qa_automation'));
  assert.ok(c.roles.related.length > 0);
  assert.equal(c.country, null);
  const ids = [...c.roles.primary, ...c.roles.related].map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
  const tiers = c.roles.related.map((r) => r.tier);
  assert.deepEqual(tiers, [...tiers].sort((a, b) => (a === 'secondary' ? 0 : 1) - (b === 'secondary' ? 0 : 1)));
});

test('business fixtures stay in their group', () => {
  for (const [name, g] of [['sales', 'sales'], ['marketing', 'marketing'], ['finance', 'finance']]) {
    const { primary } = buildCandidate(fromResume(fixture(name))).roles;
    assert.ok(primary.length > 0, name);
    for (const r of primary) assert.ok(!r.custom && group(r.id) === g, `${name}: ${r.id}`);
  }
});

test('every fixture ends with a primary role', () => {
  for (const n of NAMES) assert.ok(buildCandidate(fromResume(fixture(n))).roles.primary.length > 0, n);
});

test('an unmatched title becomes one custom role that accepts that title', () => {
  const title = 'Senior Falconry Wrangler Zz, Acme';
  const c = buildCandidate({ ...empty, experience: [{ title, company: '', start: '', end: '', current: false, type: '', description: '' }] });
  assert.equal(c.roles.primary.length, 1);
  const [r] = c.roles.primary;
  assert.equal(r.custom, true);
  assert.equal(r.group, 'other');
  assert.equal(r.id, 'custom_falconry_wrangler_zz');
  assert.ok(compileTitleFilter(r.filter)(title));
});

test('roles: jobs first, then internships, then volunteer and club titles', () => {
  const ids = (experience) => buildCandidate({ experience, skills: [] }).roles.primary.map((r) => r.id);
  const committee = { title: 'Head of Marketing Committee', start: 'Sep 2024', end: 'Present' };
  const intern = { title: 'Marketing Intern', start: 'Jun 2024', end: 'Aug 2024' };
  assert.deepEqual(ids([committee, intern]), ['marketing_manager']);
  assert.deepEqual(ids([{ title: 'Accountant', start: 'Jan 2023', end: 'May 2024' }, intern, committee]), ['accountant']);
  assert.deepEqual(ids([committee]), ['marketing_leader']);
  // Nothing matched: the custom role comes from the job, not the club.
  const club = { title: 'President, Falconry Wrangler Club', start: 'Sep 2024', end: 'Present' };
  assert.deepEqual(ids([club, { title: 'Falconry Wrangler Zz', start: 'Jan 2023', end: 'May 2024' }]), ['custom_falconry_wrangler_zz']);
  assert.deepEqual(ids([club]), ['custom_president']);
});

test('no rows and odd input never throw', () => {
  const none = buildCandidate(empty);
  assert.equal(none.degree, null);
  assert.deepEqual(none.skills, []);
  assert.ok(Array.isArray(none.roles.primary));
  for (const junk of [null, undefined, 'x', 42, [], [1, null, 'a'], { experience: 'x', skills: 5, education: [null, 3] }, { parsed: 'x' }]) {
    assert.deepEqual(fromResume(junk).experience, []);
    assert.deepEqual(fromProfile(junk).experience, []);
    assert.equal(fromResume(junk).country, null);
    buildCandidate(fromResume(junk), junk);
    buildCandidate(junk, junk);
  }
  assert.deepEqual(fromResume(null), empty);
  assert.deepEqual(fromProfile(undefined), empty);
});

const rolesFor = (title, skills) => buildCandidate({ experience: [{ title, start: '2022-01', current: true }], skills }).roles.primary.map((r) => r.id);
const groupsIn = (ids) => ids.map((id) => group(id));

test('skills settle bare tester and quality titles', () => {
  const tool = ['Selenium', 'Java', 'Postman', 'API testing', 'Jenkins', 'TestNG'];
  for (const t of ['Test Engineer', 'Senior Test Engineer', 'Associate Test Engineer', 'Test Engineer II', 'System Test Engineer', 'Test Engineer - Selenium', 'Quality Engineer', 'Quality Analyst', 'Senior Quality Analyst', 'Quality Assurance Specialist']) {
    const p = rolesFor(t, tool);
    assert.ok(groupsIn(p).includes('qa'), t);
    assert.ok(!p.includes('hardware_engineer') && !p.includes('quality_control') && !p.some((id) => id.startsWith('custom_')), t);
  }
  for (const t of ['Test Engineer', 'Quality Analyst']) assert.ok(groupsIn(rolesFor(t, ['Manual testing', 'Regression testing', 'Bug tracking', 'SQL'])).includes('qa'), t);
  for (const s of [['JMeter'], ['LoadRunner']]) assert.ok(rolesFor('Performance Engineer', s).includes('performance_tester'), String(s));
  const hw = ['PCB design', 'LabVIEW', 'GD&T', 'Six Sigma', 'Test automation'];
  for (const [t, id] of [['Test Engineer', 'hardware_engineer'], ['Senior Test Engineer', 'hardware_engineer'], ['Quality Engineer', 'quality_control'], ['Quality Analyst', 'custom_quality_analyst']]) {
    const p = rolesFor(t, hw);
    assert.ok(p.includes(id) && !groupsIn(p).includes('qa'), t);
  }
  assert.ok(!rolesFor('Performance Engineer', hw).includes('performance_tester'));
});
