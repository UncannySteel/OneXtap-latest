import test from 'node:test';
import assert from 'node:assert/strict';
import { factGate } from '../../server/lib/factGate.js';
import { CV_TEXT, PARSED } from './fixtures.js';

const src = { cvText: CV_TEXT, parsed: PARSED };
const larkspur = (bullets, title = 'Senior QA Engineer') => ({
  experience: [{ company: 'Larkspur Health', title, bullets }],
});
const bulletsOf = (out) => out.experience[0].bullets;

test('verbatim CV bullet is kept', () => {
  const b = 'Built a Playwright test suite covering 420 end-to-end scenarios for the patient portal.';
  const out = factGate(larkspur([b]), src);
  assert.deepEqual(bulletsOf(out), [b]);
  assert.deepEqual(out.removed, []);
});

test('changed number is removed', () => {
  const b = 'Built a Playwright test suite covering 900 end-to-end scenarios for the patient portal.';
  const out = factGate(larkspur([b]), src);
  assert.deepEqual(bulletsOf(out), []);
  assert.deepEqual(out.removed, [{ text: b, reason: 'Number not in your CV' }]);
});

test('reworded true bullet with its numbers is kept', () => {
  const b = 'Cut regression time from 3 days to 4 hours with parallel test runs on GitHub Actions.';
  const out = factGate(larkspur([b]), src);
  assert.deepEqual(bulletsOf(out), [b]);
  assert.deepEqual(out.removed, []);
});

test('unknown employer drops the entry', () => {
  const out = factGate({ experience: [{ company: 'Globex Corporation', title: 'QA Engineer', bullets: ['Tested REST APIs.'] }] }, src);
  assert.deepEqual(out.experience, []);
  assert.deepEqual(out.removed, [{ text: 'QA Engineer at Globex Corporation', reason: 'Employer not in your CV' }]);
});

test('invented title is replaced by the CV title', () => {
  const out = factGate(larkspur([], 'Head of QA'), src);
  assert.equal(out.experience[0].title, 'Senior QA Engineer');
  assert.deepEqual(out.removed, [{ text: 'Head of QA', reason: 'Job title not in your CV' }]);
});

test('unsupported authorship claim is removed', () => {
  const b = 'Led a team of testers on API testing with Postman.';
  const out = factGate(larkspur([b]), src);
  assert.deepEqual(bulletsOf(out), []);
  assert.deepEqual(out.removed, [{ text: b, reason: 'Claim not supported by your CV' }]);
});

test('summary sentences are gated one by one', () => {
  const bad = 'QA automation engineer with 10 years of experience.';
  const good = 'QA automation engineer with 6 years of experience testing web and mobile apps.';
  assert.equal(factGate({ summary: good }, src).summary, good);
  const out = factGate({ summary: `${bad} ${good}` }, src);
  assert.equal(out.summary, good);
  assert.deepEqual(out.removed, [{ text: bad, reason: 'Number not in your CV' }]);
});

test('skills are filtered and de-duplicated', () => {
  const out = factGate({ skills: ['Playwright', 'Kubernetes', 'playwright'] }, src);
  assert.deepEqual(out.skills, ['Playwright']);
  assert.deepEqual(out.removed, [{ text: 'Kubernetes', reason: 'Skill not in your CV' }]);
});

test('garbage input returns the empty shape', () => {
  assert.deepEqual(factGate(null, src), { summary: '', experience: [], skills: [], removed: [] });
  assert.deepEqual(factGate({ summary: 5, experience: 'x', skills: [1, null] }, src), { summary: '', experience: [], skills: [], removed: [] });
});

const summaryOut = (s) => factGate({ summary: s }, src);
const REMOVED_SUMMARIES = [
  'Senior SDET with deep Playwright experience.',
  'Product manager with 6 years of experience.',
  'QA engineer skilled in Kubernetes and machine learning.',
  'Previously a tester at Google.',
  'Staff QA engineer with strong Selenium skills.',
  'QA automation engineer with ten years of experience.',
  'QA engineer who doubled release speed.',
  "Holds a master's degree in computer science.",
];
const REMOVED_BULLETS = [
  ['Cut regression time by 40%.'],
  ['Spearheaded API testing with Postman.'],
  ['Managed 3 junior testers on API testing with Postman.'],
  ['Wrote Selenium and Java tests for the shipment tracking app.', 'This belongs to another job in your CV'],
  ['Mentored a team of twelve testers on API testing with Postman.'],
];
const KEPT_SUMMARIES = [
  'QA automation engineer with 6 years of experience testing web and mobile apps.',
  'Senior QA engineer skilled in Playwright, Selenium and API testing with Postman.',
  'Experienced QA automation engineer with a strong background in Playwright, TypeScript and SQL.',
];
const KEPT_BULLETS = [
  'Built Playwright test suite covering 420 end-to-end scenarios for the patient portal.',
  'Built Playwright suite of 420 end-to-end scenarios.',
  'Mentored 3 junior testers on Postman API testing.',
  'Reduced regression time from 3 days to 4 hours through parallel GitHub Actions runs.',
  'Developed a Playwright test suite covering 420 end-to-end scenarios for the patient portal.',
];

for (const s of REMOVED_SUMMARIES) {
  test(`summary removed: ${s}`, () => {
    const out = summaryOut(s);
    assert.equal(out.summary, '');
    assert.equal(out.removed.length, 1);
  });
}
for (const [b, reason] of REMOVED_BULLETS) {
  test(`bullet removed: ${b}`, () => {
    const out = factGate(larkspur([b]), src);
    assert.deepEqual(bulletsOf(out), []);
    assert.equal(out.removed.length, 1);
    if (reason) assert.equal(out.removed[0].reason, reason);
  });
}
for (const s of KEPT_SUMMARIES) {
  test(`summary kept: ${s}`, () => {
    const out = summaryOut(s);
    assert.deepEqual(out.removed, []);
    assert.equal(out.summary, s);
  });
}
for (const b of KEPT_BULLETS) {
  test(`bullet kept: ${b}`, () => {
    const out = factGate(larkspur([b], 'Senior QA Engineer'), src);
    assert.deepEqual(out.removed, []);
    assert.deepEqual(bulletsOf(out), [b]);
  });
}

test('title from the other job is corrected, unknown school employer is dropped', () => {
  const out = factGate({ experience: [
    { company: 'Bramblewood Logistics', title: 'Senior QA Engineer', bullets: [] },
    { company: 'Leeds', title: 'QA Engineer', bullets: [] },
  ] }, src);
  assert.deepEqual(out.experience, [{ company: 'Bramblewood Logistics', title: 'QA Engineer', bullets: [] }]);
  assert.deepEqual(out.removed, [
    { text: 'Senior QA Engineer', reason: 'Job title not in your CV' },
    { text: 'QA Engineer at Leeds', reason: 'Employer not in your CV' },
  ]);
});

test('REST API skill is kept; the CV itself passes unchanged', () => {
  assert.deepEqual(factGate({ skills: ['REST API'] }, src).skills, ['REST API']);
  const own = PARSED.experience.map((j) => ({
    company: j.company, title: j.title, bullets: j.description.split('\n'),
  }));
  const out = factGate({ summary: PARSED.summary, experience: own }, src);
  assert.deepEqual(out, { summary: PARSED.summary, experience: own, skills: [], removed: [] });
});

test('title must be in the CV; skill with symbols and number words behave', () => {
  const cv = 'Jo Ng\nSenior SDET, Acme (2020 - Present)\n- Wrote API tests in C# with Selenium.\n- Mentored three junior testers on API testing.\nQA Engineer, Beta (2018 - 2020)\nSkills\nC#, Selenium';
  const parsed = { experience: [
    { company: 'Acme', title: 'Senior SDET', description: 'Wrote API tests in C# with Selenium.\nMentored three junior testers on API testing.' },
    { company: 'Beta', title: 'QA Engineer', description: '' },
    { company: 'Gamma', description: '' },
  ], skills: ['C#', 'Selenium'] };
  const gate = (t) => factGate(t, { cvText: cv, parsed });
  assert.equal(gate({ summary: 'QA Automation Engineer with Selenium skills.' }).summary, '');
  const bad = gate({ summary: 'Principal SDET with Playwright skills.' });
  assert.equal(bad.summary, '');
  assert.equal(bad.removed[0].reason, 'Job title not in your CV');
  const out = gate({ experience: [
    { company: 'Acme', title: 'Senior SDET', bullets: ['Wrote API tests in C# with Selenium.', 'Mentored 3 junior testers on API testing.'] },
    { company: 'Gamma', bullets: [] },
  ] });
  assert.deepEqual(out.experience[0].bullets.length, 2);
  assert.deepEqual(out.experience.length, 1);
});

test('every clause of a claim family needs support', () => {
  const b = 'Built a Playwright test suite for the patient portal, and led the API testing team.';
  assert.deepEqual(bulletsOf(factGate(larkspur([b]), src)), []);
});

test('claim verbs count only as verbs opening a clause', () => {
  const run = (bullet, ...cvBullets) => {
    const cvText = `Jo Ng\nAcme Corp\n${cvBullets.map((b) => `- ${b}`).join('\n')}`;
    const parsed = { experience: [{ company: 'Acme Corp', title: 'Analyst', description: cvBullets.join('\n') }] };
    return factGate({ experience: [{ company: 'Acme Corp', title: 'Analyst', bullets: [bullet] }] }, { cvText, parsed }).experience[0].bullets.length;
  };
  const sf = 'Contributed to the Salesforce clean-up that removed 4,000 duplicate leads.';
  assert.equal(run('Led the Salesforce clean-up that removed 4,000 duplicate leads', sf), 0);
  assert.equal(run('Contributed to a Salesforce clean-up that removed 4,000 duplicate leads', sf), 1);
  assert.equal(run('Generated 300 qualified leads through lead scoring.', 'Generated 300 qualified leads through lead scoring.'), 1);
  assert.equal(run('Led a team of 4 testers.', 'Led a team of 4 testers on API testing.'), 1);
  assert.equal(run('Led a team of 4 testers.', 'Worked in a team of 4 testers on API testing.'), 0);
  assert.equal(run('Found 40 defects in the checkout flow.', 'Found 40 defects in the checkout flow.'), 1);
  assert.equal(run('Founded the QA guild.', 'Found 40 defects in the checkout flow.'), 0);
});

test('two entries for one CV job merge into one', () => {
  const out = factGate({ experience: [
    { company: 'Larkspur Health', title: 'Senior QA Engineer', bullets: ['Mentored 3 junior testers on API testing with Postman.'] },
    { company: 'Larkspur Health', title: 'Head of QA', bullets: ['Mentored 3 junior testers on API testing with Postman.', 'Cut regression time from 3 days to 4 hours by running tests in parallel on GitHub Actions.'] },
  ] }, src);
  assert.equal(out.experience.length, 1);
  assert.equal(out.experience[0].bullets.length, 2);
  assert.deepEqual(out.removed.filter((r) => r.reason === 'Job title not in your CV'), [{ text: 'Head of QA', reason: 'Job title not in your CV' }]);
});

test('responsibility phrases, adverbs and role "lead" are leadership claims', () => {
  const cvBullets = ['Contributed to the Salesforce clean-up that removed 4,000 duplicate leads.', 'Supported the launch of the partner programme in EMEA.', 'Built a lead scoring model in Salesforce.'];
  const cvText = `Jo Ng\nAcme Corp\n${cvBullets.map((b) => `- ${b}`).join('\n')}`;
  const parsed = { experience: [{ company: 'Acme Corp', title: 'Analyst', description: cvBullets.join('\n') }] };
  const kept = (bullet) => factGate({ experience: [{ company: 'Acme Corp', title: 'Analyst', bullets: [bullet] }] }, { cvText, parsed }).experience[0].bullets.length;
  for (const b of [
    'Responsible for leading the Salesforce clean-up that removed 4,000 duplicate leads',
    'Single-handedly launched the partner programme in EMEA',
    'Team lead for the Salesforce clean-up that removed 4,000 duplicate leads',
  ]) assert.equal(kept(b), 0, b);
  for (const b of [
    'Contributed to a Salesforce clean-up that removed 4,000 duplicate leads',
    'Supported the launch of the partner programme in EMEA',
    'Lead scoring model in Salesforce.',
  ]) assert.equal(kept(b), 1, b);
});

import { fromProfile } from '../../src/jobmatch/index.js';
import { DEFAULT_PROFILE, emptyExperience } from '../../src/profileDefaults.js';

const profileSrc = (skills, experience) => {
  const input = fromProfile({ autofillData: { ...structuredClone(DEFAULT_PROFILE), firstName: 'Tess', skills, experience } });
  return { cvText: input.text, parsed: input };
};
const job = (company, title, description = '', isCurrent = false) => ({ ...emptyExperience(), company, title, description, start: '2020-01', isCurrent });

test('a thin profile that names tools keeps the methods they imply', () => {
  const thin = profileSrc(['Selenium', 'Java', 'API testing', 'Postman'], [job('Example Co', 'QA Engineer', '', true)]);
  for (const l of [
    'QA Engineer with hands-on experience in Selenium-based test automation, Java programming, and API testing using Postman.',
    'Proven ability to design and execute automated tests for web applications and services.',
  ]) assert.deepEqual(factGate({ summary: l }, thin).removed, [], l);
  assert.equal(factGate({ summary: 'QA Engineer skilled in Cypress and Kubernetes.' }, thin).summary, '');
  const manual = profileSrc(['Manual testing'], [job('Example Co', 'QA Engineer', '', true)]);
  assert.equal(factGate({ summary: 'Experienced in test automation with Selenium.' }, manual).summary, '');
});

test('a fuller profile keeps its own bullets and drops an invented lead claim', () => {
  const rows = PARSED.experience.map((j) => job(j.company, j.title, j.description));
  const full = profileSrc(PARSED.skills, rows);
  const own = rows.map((r) => ({ company: r.company, title: r.title, bullets: r.description.split('\n') }));
  const out = factGate({ experience: [{ ...own[0], bullets: [...own[0].bullets, 'Led a team of 12 testers.'] }, own[1]] }, full);
  assert.deepEqual(out.experience, own);
  assert.deepEqual(out.removed.map((r) => r.text), ['Led a team of 12 testers.']);
});

// restore: true, what the route asks for: a refused bullet that rewords one of the
// job's own CV lines gives way to that line. The checks themselves are the same.
const [BUILT, CUT, MENTORED] = PARSED.experience[0].description.split('\n');
const [WROTE] = PARSED.experience[1].description.split('\n');
const DESIGNED = 'Designed and built a Playwright test suite covering 420 end-to-end scenarios for the patient portal.';
const REGRESSION = 'Reduced regression testing time from 3 days to 4 hours by running tests in parallel on GitHub Actions.';
const restoring = (tailored, source = src) => factGate(tailored, { ...source, restore: true });

for (const [draft, own, reason] of [[REGRESSION, CUT, 'Skill not in your CV'], [DESIGNED, BUILT, 'Claim not supported by your CV']]) {
  test(`a true line only reworded comes back as the CV wrote it: ${draft}`, () => {
    assert.deepEqual(factGate(larkspur([draft]), src).removed, [{ text: draft, reason }]);
    const out = restoring(larkspur([draft]));
    assert.deepEqual(bulletsOf(out), [own]);
    assert.deepEqual(out.removed, [{ text: draft, reason, restored: own }]);
  });
}

test('a non-breaking hyphen in the draft does not hide which line it rewords', () => {
  const draft = 'Automated end\u2011to\u2011end testing with Playwright, covering 420 scenarios for the patient portal.';
  assert.deepEqual(bulletsOf(restoring(larkspur([draft]))), [BUILT]);
});

test('restoring lets nothing invented through: what comes back is the CV line, word for word', () => {
  const invented = [
    ['Built a Playwright test suite covering 900 end-to-end scenarios for the patient portal.', [BUILT]],
    ['Managed 3 junior testers on API testing with Postman.', [MENTORED]],
    ['Built a Playwright and Kubernetes test suite covering 420 end-to-end scenarios for the patient portal.', [BUILT]],
    ['As Head of QA, cut regression time from 3 days to 4 hours by running tests in parallel on GitHub Actions.', [CUT]],
    ['Led a team of 12 testers.', []],
    ['Tested the patient portal with Kubernetes.', []],
    ['Holds a PhD in software testing.', []],
  ];
  for (const [draft, expected] of invented) {
    const out = restoring(larkspur([draft]));
    assert.deepEqual(bulletsOf(out), expected, draft);
    assert.deepEqual(out.removed.map((r) => [r.text, r.restored]), [[draft, expected[0]]], draft);
  }
  const elsewhere = restoring({
    summary: 'QA engineer skilled in Kubernetes.', skills: ['Kubernetes'],
    experience: [{ company: 'Globex Corporation', title: 'Senior QA Engineer', bullets: [DESIGNED] }],
  });
  assert.deepEqual([elsewhere.summary, elsewhere.skills, elsewhere.experience], ['', [], []]);
});

test('a restored line takes the place of the draft it replaces', () => {
  assert.deepEqual(bulletsOf(restoring(larkspur([MENTORED, REGRESSION, BUILT]))), [MENTORED, CUT, BUILT]);
});

test('a restored line is never a duplicate', () => {
  const reworded = 'Developed a Playwright test suite covering 420 end-to-end scenarios for the patient portal.';
  assert.deepEqual(bulletsOf(restoring(larkspur([BUILT, DESIGNED]))), [BUILT]);
  assert.deepEqual(bulletsOf(restoring(larkspur([DESIGNED, BUILT]))), [BUILT]);
  assert.deepEqual(bulletsOf(restoring(larkspur([DESIGNED, reworded]))), [reworded]);
  assert.deepEqual(bulletsOf(restoring(larkspur([DESIGNED, DESIGNED.replace('420', '900')]))), [BUILT]);
  const twice = restoring({ experience: [DESIGNED, BUILT].map((b) => larkspur([b]).experience[0]) });
  assert.deepEqual(twice.experience.map((e) => e.bullets), [[BUILT]]);
});

test('a line is restored only under the job it belongs to', () => {
  const moved = WROTE.replace('Wrote', 'Designed and wrote');
  assert.deepEqual(bulletsOf(restoring(larkspur([moved]))), []);
  assert.deepEqual(bulletsOf(restoring({ experience: [{ company: 'Bramblewood Logistics', title: 'QA Engineer', bullets: [moved] }] })), [WROTE]);
  // Two jobs at one employer: the line stays with the title it was written under.
  const parsed = { ...PARSED, experience: [PARSED.experience[0], { ...PARSED.experience[1], company: 'Larkspur Health' }] };
  assert.deepEqual(bulletsOf(restoring(larkspur([moved]), { cvText: CV_TEXT, parsed })), []);
  assert.deepEqual(bulletsOf(restoring(larkspur([moved], 'QA Engineer'), { cvText: CV_TEXT, parsed })), [WROTE]);
});
