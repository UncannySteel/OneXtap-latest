// createExtractor / loadMatchingConfig (matching/index.js) end to end, plus a
// sweep over every ATS fixture for valid shapes and no throw.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExtractor, loadMatchingConfig, DEFAULT_CONFIG_DIR } from '../../matching/index.js';
import { SOURCES } from '../../collector/sources/index.js';

const config = loadMatchingConfig();
const x = createExtractor(config);
const LEVELS = ['intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'manager'];
const FAMILIES = Object.keys(config.role_families.families);
const SKILL_IDS = new Set(config.skills.skills.map((s) => s.id));

test('loadMatchingConfig reads the shipped files and createExtractor reports their versions', () => {
  assert.deepEqual(Object.keys(config).sort(), ['embedding', 'role_families', 'scoring', 'seniority', 'skills']);
  assert.equal(x.version, `${config.skills.version}.${config.role_families.version}.${config.seniority.version}`);
  assert.match(x.version, /^\d+\.\d+\.\d+$/);
  assert.ok(DEFAULT_CONFIG_DIR.endsWith('config/'));
});

test('extractJob: skills, role families and seniority from a posting', () => {
  const r = x.extractJob({
    title: 'Senior SDET',
    description_text: 'You will build UI and API automation in Java with Selenium, Playwright and REST Assured. CI/CD on Jenkins. Python is a plus.',
    company: { name: 'Acme', slug: 'acme' },
  });
  assert.deepEqual(r.role_families, ['sdet_qa']);
  assert.equal(r.seniority, 'senior');
  for (const id of ['java', 'selenium', 'playwright', 'rest_assured', 'ci_cd', 'python']) assert.ok(r.skills.includes(id), id);
  assert.deepEqual(Object.keys(r).sort(), ['role_families', 'seniority', 'skills']);
});

test('extractJob reads skills from the title too', () => {
  const r = x.extractJob({ title: 'Python Developer', description_text: 'Build things.', company: null });
  assert.deepEqual(r.skills, ['python']);
  assert.deepEqual(r.role_families, ['backend']);
  assert.equal(r.seniority, 'mid');
});

test('extractJob: no-signal titles default to mid, and non-engineering titles get no family', () => {
  assert.deepEqual(x.extractJob({ title: 'Account Executive', description_text: 'Sell. Salesforce.' }).role_families, []);
  assert.equal(x.extractJob({ title: 'Recruiter', description_text: '' }).seniority, 'mid');
});

test('company self-mention: a Datadog posting that mentions Datadog does not get the datadog skill', () => {
  const text = 'Datadog is a monitoring platform. You will work on observability with Kubernetes.';
  const own = x.extractJob({ title: 'Software Engineer', description_text: text, company: { name: 'Datadog', slug: 'datadog' } });
  assert.ok(!own.skills.includes('datadog'));
  assert.ok(own.skills.includes('kubernetes'));
  const other = x.extractJob({ title: 'Software Engineer', description_text: 'Experience with Datadog and Kubernetes.', company: { name: 'Acme', slug: 'acme' } });
  assert.ok(other.skills.includes('datadog'));
  // no company given: nothing is dropped
  assert.ok(x.extractJob({ title: 'SRE', description_text: 'Datadog' }).skills.includes('datadog'));
});

test('company self-mention blanks the name, not the skill', () => {
  const job = (description_text, company) => x.extractJob({ title: 'Software Engineer', description_text, company });
  // GitLab's posting asks for Git: git stays; the name alone gives nothing.
  assert.ok(job('GitLab is the DevSecOps platform. Strong Git skills.', { name: 'GitLab', slug: 'gitlab' }).skills.includes('git'));
  assert.ok(!job('Join GitLab and help ship GitLab.', { name: 'GitLab', slug: 'gitlab' }).skills.includes('git'));
  // Okta's posting asks for SSO and SAML: iam stays.
  assert.ok(job('At Okta you will build SSO and SAML flows.', { name: 'Okta', slug: 'okta' }).skills.includes('iam'));
  assert.ok(!job('Okta is hiring.', { name: 'Okta', slug: 'okta' }).skills.includes('iam'));
});

test('company self-mention: name, name without a legal suffix, and slug; case and separators', () => {
  const posting = (company) => x.extractJob({ title: 'Engineer', description_text: 'We build with Figma, Snowflake and React Native.', company });
  assert.ok(!posting({ name: 'Figma', slug: 'figma' }).skills.includes('figma'));
  assert.ok(!posting({ name: 'Snowflake Inc.', slug: 'snowflake-inc' }).skills.includes('snowflake'), 'the name without "Inc."');
  assert.ok(!posting({ name: 'Acme', slug: 'snowflake' }).skills.includes('snowflake'), 'the slug');
  assert.ok(!posting({ name: 'react-native', slug: 'x' }).skills.includes('react_native'), 'hyphen matches a space, any case');
  assert.ok(posting({ name: 'Figma', slug: 'figma' }).skills.includes('snowflake'), 'other skills stay');
  assert.ok(posting({ name: 'Fig', slug: 'fig' }).skills.includes('figma'), 'whole words only');
  assert.ok(posting({ name: 42, slug: null }).skills.includes('figma'), 'odd company values are ignored');
  assert.ok(posting('Figma').skills.includes('figma'), 'a string is not a company');
  assert.ok(posting({ name: 'Go', slug: 'go' }).skills.includes('figma'), 'forms under 3 characters are left alone');
});

test('extractResume: skills, seniority and the union of families over the three most recent titles', () => {
  const r = x.extractResume({
    titles: ['Senior Backend Engineer', 'Frontend Developer', 'Data Scientist', 'Product Designer'],
    years: 7,
    text: 'Built services in Java and Spring Boot, React UIs, and models with PyTorch.',
  });
  assert.deepEqual(r.role_families, ['backend', 'data_science_ml', 'frontend']);
  assert.equal(r.seniority, 'senior');
  for (const id of ['java', 'spring_boot', 'react', 'pytorch']) assert.ok(r.skills.includes(id), id);
});

test('extractResume: only three titles count; the generic fallback uses the resume skills', () => {
  const four = x.extractResume({ titles: ['Backend Engineer', 'Backend Engineer', 'Backend Engineer', 'Product Designer'], years: 1, text: '' });
  assert.deepEqual(four.role_families, ['backend']);
  const generic = x.extractResume({ titles: ['Software Engineer'], years: 3, text: 'React, TypeScript, CSS and HTML for years.' });
  assert.deepEqual(generic.role_families, ['frontend']);
  assert.equal(generic.seniority, 'mid');
  const noSkills = x.extractResume({ titles: ['Software Engineer'], years: 3, text: 'I like long walks.' });
  assert.deepEqual(noSkills.role_families, ['backend']);
});

test('extractResume: years ladder and the most recent title', () => {
  assert.equal(x.extractResume({ titles: ['Software Engineer'], years: 1, text: '' }).seniority, 'junior');
  assert.equal(x.extractResume({ titles: ['Software Engineer'], years: 10, text: '' }).seniority, 'staff');
  assert.equal(x.extractResume({ titles: ['Staff Engineer'], years: 1, text: '' }).seniority, 'staff');
  assert.equal(x.extractResume({ titles: [], years: null, text: '' }).seniority, 'mid');
});

test('extract functions never throw on odd input', () => {
  const odd = [undefined, null, 0, 5, '', 'x', [], {}, true, () => 1];
  for (const v of odd) {
    assert.doesNotThrow(() => x.extractJob(v));
    assert.doesNotThrow(() => x.extractResume(v));
    assert.doesNotThrow(() => x.extractJob({ title: v, description_text: v, company: v }));
    assert.doesNotThrow(() => x.extractResume({ titles: v, years: v, text: v }));
  }
  assert.deepEqual(x.extractJob(null), { skills: [], role_families: [], seniority: 'mid' });
  assert.deepEqual(x.extractJob({ title: 5, description_text: {} }), { skills: [], role_families: [], seniority: 'mid' });
  assert.deepEqual(x.extractResume({ titles: [7, null, ''], years: 'ten', text: 7 }), { skills: [], role_families: [], seniority: 'mid' });
  assert.deepEqual(x.extractResume(null), { skills: [], role_families: [], seniority: 'mid' });
});

test('role families are unique, sorted and known; skills are unique and known', () => {
  const r = x.extractJob({ title: 'Full Stack Engineer', description_text: 'React Node.js Postgres React React', company: {} });
  assert.deepEqual(r.role_families, [...new Set(r.role_families)].sort());
  assert.equal(new Set(r.skills).size, r.skills.length);
  assert.equal(r.skills[0], 'react', 'most frequent first');
});

// ------------------------------------------------------------ loading

function withTempConfig(mutate, body) {
  const dir = mkdtempSync(join(tmpdir(), 'matching-config-'));
  try {
    cpSync(DEFAULT_CONFIG_DIR, dir, { recursive: true });
    mutate(dir);
    body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('loadMatchingConfig accepts a directory and reads the same files', () => {
  withTempConfig(() => {}, (dir) => {
    assert.deepEqual(loadMatchingConfig(dir), config);
    assert.deepEqual(loadMatchingConfig(`${dir}/`), config);
  });
});

test('loadMatchingConfig throws naming the file when a file is missing', () => {
  for (const name of ['skills.json', 'role_families.json', 'seniority.json']) {
    withTempConfig((dir) => rmSync(join(dir, name)), (dir) => {
      assert.throws(() => loadMatchingConfig(dir), (err) => err.message.includes(name) && /cannot read/.test(err.message));
    });
  }
  assert.throws(() => loadMatchingConfig(join(tmpdir(), 'no-such-matching-dir-xyz')), /skills\.json/);
});

test('loadMatchingConfig throws naming the file when JSON is malformed', () => {
  for (const name of ['skills.json', 'role_families.json', 'seniority.json']) {
    withTempConfig((dir) => writeFileSync(join(dir, name), '{ "version": 1, '), (dir) => {
      assert.throws(() => loadMatchingConfig(dir), (err) => err.message.includes(name) && /not valid JSON/.test(err.message));
    });
  }
});

test('loadMatchingConfig throws naming the file when a config is invalid', () => {
  const edit = (name, fn) => (dir) => {
    const path = join(dir, name);
    const cfg = JSON.parse(readFileSync(path, 'utf8'));
    fn(cfg);
    writeFileSync(path, JSON.stringify(cfg));
  };
  withTempConfig(edit('skills.json', (c) => c.skills.push({ ...c.skills[0] })), (dir) => {
    assert.throws(() => loadMatchingConfig(dir), /skills\.json: duplicate skill id/);
  });
  withTempConfig(edit('role_families.json', (c) => (c.skill_hints.backend = ['no_such_skill'])), (dir) => {
    assert.throws(() => loadMatchingConfig(dir), /role_families\.json: .*no_such_skill/);
  });
  withTempConfig(edit('role_families.json', (c) => (c.families.fullstack.implies = ['no_such_family'])), (dir) => {
    assert.throws(() => loadMatchingConfig(dir), /role_families\.json: .*no_such_family/);
  });
  withTempConfig(edit('seniority.json', (c) => c.rules.push({ level: 'wizard', title: ['wizard'] })), (dir) => {
    assert.throws(() => loadMatchingConfig(dir), /seniority\.json: .*wizard/);
  });
  withTempConfig(edit('seniority.json', (c) => c.levels.push('director')), (dir) => {
    assert.throws(() => loadMatchingConfig(dir), /seniority\.json: .*levels/);
  });
  withTempConfig(edit('skills.json', (c) => delete c.version), (dir) => {
    assert.throws(() => loadMatchingConfig(dir), /skills\.json: .*version/);
  });
});

test('createExtractor throws on an invalid config object', () => {
  assert.throws(() => createExtractor(null), /skills\.json/);
  assert.throws(() => createExtractor({}), /skills\.json/);
  assert.throws(() => createExtractor({ ...config, seniority: null }), /seniority\.json/);
  const dir = mkdtempSync(join(tmpdir(), 'matching-empty-'));
  try {
    mkdirSync(join(dir, 'nested'));
    assert.throws(() => loadMatchingConfig(join(dir, 'nested')), /skills\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------ fixture sweep

const FIXTURES = new URL('../fixtures/ats/', import.meta.url);

function postingsOf(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.jobs)) return data.jobs;
  // SmartRecruiters: a list page (no descriptions; normalize skips them) or one detail.
  if (data && Array.isArray(data.content)) return data.content;
  if (data && data.jobAd && typeof data.id === 'string') return [{ ...data, _detail: data }];
  return [];
}

test('sweep: every posting in every ATS fixture extracts to valid shapes without throwing', () => {
  let swept = 0;
  let withFamily = 0;
  const files = readdirSync(FIXTURES).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 4);
  for (const file of files) {
    const [ats, ...rest] = file.replace(/\.json$/, '').split('-');
    const source = SOURCES[ats];
    if (!source) continue; // another phase's fixture, no source yet
    const slug = rest.join('-');
    const postings = postingsOf(JSON.parse(readFileSync(new URL(file, FIXTURES), 'utf8')));
    assert.ok(postings.length > 0, file);
    for (const posting of postings) {
      const job = source.normalize(posting, { slug });
      if (!job) continue;
      const label = `${file}: ${job.title}`;
      const r = x.extractJob({ title: job.title, description_text: job.description_text, company: { name: slug, slug } });
      assert.deepEqual(Object.keys(r).sort(), ['role_families', 'seniority', 'skills'], label);
      assert.ok(Array.isArray(r.skills) && r.skills.every((s) => SKILL_IDS.has(s)), label);
      assert.equal(new Set(r.skills).size, r.skills.length, label);
      assert.ok(Array.isArray(r.role_families) && r.role_families.every((f) => FAMILIES.includes(f)), label);
      assert.deepEqual(r.role_families, [...new Set(r.role_families)].sort(), label);
      assert.ok(LEVELS.includes(r.seniority), label);
      swept += 1;
      if (r.role_families.length) withFamily += 1;
    }
  }
  assert.ok(swept >= 30, `swept ${swept} postings`);
  assert.ok(withFamily > 0, 'some posting got a family');
});

test('performance: extractJob averages well under 1 ms per fixture posting', () => {
  const jobs = [];
  for (const file of readdirSync(FIXTURES).filter((f) => f.endsWith('.json'))) {
    const ats = file.split('-')[0];
    const source = SOURCES[ats];
    if (!source) continue;
    for (const p of postingsOf(JSON.parse(readFileSync(new URL(file, FIXTURES), 'utf8')))) {
      const job = source.normalize(p, { slug: 'x' });
      if (job) jobs.push(job);
    }
  }
  for (const j of jobs) x.extractJob(j); // warm up
  const rounds = 10;
  const start = performance.now();
  for (let i = 0; i < rounds; i += 1) for (const j of jobs) x.extractJob(j);
  const avg = (performance.now() - start) / (rounds * jobs.length);
  assert.ok(avg < 3, `average ${avg.toFixed(3)} ms per posting (budget 1 ms; test allows 3 for slow CI)`);
});

test('createExtractor exposes the role picker families in config order, with their target titles', () => {
  assert.deepEqual(x.families.map((f) => f.id), FAMILIES);
  for (const f of x.families) {
    assert.deepEqual(Object.keys(f), ['id', 'label', 'target_title']);
    assert.equal(f.label, config.role_families.families[f.id].label);
    assert.equal(f.target_title, config.role_families.families[f.id].target_title);
  }
});
