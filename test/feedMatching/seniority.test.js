// Seniority from titles and resumes (matching/seniority.js) and seniority.json.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileSeniority, seniorityFromTitle, jobSeniority, resumeSeniority } from '../../matching/seniority.js';

const shipped = JSON.parse(readFileSync(new URL('../../matching/config/seniority.json', import.meta.url), 'utf8'));
const migration = readFileSync(new URL('../../supabase/migrations/010_job_feed.sql', import.meta.url), 'utf8');
const c = compileSeniority(shipped);
const from = (t) => seniorityFromTitle(t, c);

test('levels equal the set allowed by jobs_seniority_check in migration 010', () => {
  const block = /jobs_seniority_check[\s\S]*?\(([^)]*)\)/.exec(migration)[1];
  const db = [...block.matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
  assert.equal(db.length, 7);
  assert.deepEqual([...shipped.levels].sort(), [...db].sort());
  assert.deepEqual([...c.levels].sort(), [...db].sort());
});

test('intern', () => {
  assert.equal(from('Software Engineering Intern'), 'intern');
  assert.equal(from('Intern, Data Science'), 'intern');
  assert.equal(from('Summer 2027 Internship - Backend'), 'intern');
  assert.equal(from('Working Student Frontend'), 'intern');
  assert.equal(from('Senior Internal Tools Engineer'), 'senior', 'internal is not intern');
  assert.equal(from('International Sales'), null);
});

test('junior, associate, "I"', () => {
  assert.equal(from('Junior Developer'), 'junior');
  assert.equal(from('Jr. Engineer'), 'junior');
  assert.equal(from('Associate Software Engineer'), 'junior');
  assert.equal(from('Software Engineer, New Grad'), 'junior');
  assert.equal(from('Graduate Engineer'), 'junior');
  assert.equal(from('Software Engineer I'), 'junior');
  assert.equal(from('Software Engineer 1'), 'junior');
  assert.equal(from('SDE 1'), 'junior');
  assert.equal(from('SDE-I'), 'junior');
  assert.equal(from('Entry Level Analyst'), 'junior');
});

test('level suffixes: II mid, III senior, IV staff', () => {
  for (const t of ['SDE-2', 'SDE 2', 'SDE II', 'SDE2', 'Software Engineer II', 'Software Engineer 2', 'Software Development Engineer 2', 'SDET II', 'Data Analyst II', 'Engineer (II)']) {
    assert.equal(from(t), 'mid', t);
  }
  for (const t of ['SDE-3', 'SDE III', 'Software Engineer III', 'Engineer (III)', 'Data Scientist 3', 'Software Engineer III, Payments']) {
    assert.equal(from(t), 'senior', t);
  }
  for (const t of ['Software Engineer IV', 'SDE 4', 'Engineer (IV)']) assert.equal(from(t), 'staff', t);
  assert.equal(from('Product Designer II'), 'mid');
});

test('senior', () => {
  assert.equal(from('Senior Software Engineer'), 'senior');
  assert.equal(from('Sr. Software Engineer'), 'senior');
  assert.equal(from('Sr Backend Developer'), 'senior');
  assert.equal(from('Software Engineer, Senior'), 'senior');
  assert.equal(from('SENIOR ENGINEER'), 'senior');
  assert.equal(from('Senior Associate Analyst'), 'senior', 'senior outranks junior');
});

test('staff and lead', () => {
  assert.equal(from('Staff Software Engineer'), 'staff');
  assert.equal(from('Lead Engineer'), 'staff');
  assert.equal(from('Tech Lead'), 'staff');
  assert.equal(from('Senior Staff Engineer'), 'staff');
  assert.equal(from('Team Lead, Backend'), 'staff');
  assert.equal(from('Leadership Development Associate'), 'junior', 'leadership is not lead');
});

test('principal', () => {
  assert.equal(from('Principal Engineer'), 'principal');
  assert.equal(from('Principal Software Engineer'), 'principal');
  assert.equal(from('Distinguished Engineer'), 'principal');
  assert.equal(from('Staff Principal Engineer'), 'principal', 'principal outranks staff');
});

test('manager, head, director', () => {
  assert.equal(from('Engineering Manager'), 'manager');
  assert.equal(from('Head of Engineering'), 'manager');
  assert.equal(from('Director of Product'), 'manager');
  assert.equal(from('VP of Engineering'), 'manager');
  assert.equal(from('Senior Engineering Manager'), 'manager', 'manager outranks senior');
  assert.equal(from('Principal Engineering Manager'), 'manager');
  assert.equal(from('Intern Manager'), 'intern', 'intern is checked first');
});

test('role nouns are removed first, so they do not read as the manager level', () => {
  assert.equal(from('Product Manager'), null);
  assert.equal(from('Senior Product Manager'), 'senior');
  assert.equal(from('Staff Product Manager'), 'staff');
  assert.equal(from('Principal Product Manager'), 'principal');
  assert.equal(from('Associate Product Manager'), 'junior');
  assert.equal(from('Technical Program Manager'), null);
  assert.equal(from('Senior Technical Program Manager'), 'senior');
  assert.equal(from('Program Manager'), null);
  assert.equal(from('Project Manager'), null);
  assert.equal(from('Account Manager'), null);
  assert.equal(from('Customer Success Manager'), null);
  assert.equal(from('Partner Manager'), null);
  assert.equal(from('Community Manager'), null);
  assert.equal(from('Product Marketing Manager'), null);
  assert.equal(from('Senior Customer Success Manager'), 'senior');
  assert.equal(from('Director, Product Management'), 'manager', 'a real manager word survives');
  assert.equal(from('Product Manager, Engineering Manager'), 'manager');
  assert.equal(from('Member of Technical Staff'), null, 'staff inside a role noun');
  assert.equal(from('Senior Member of Technical Staff'), 'senior');
});

test('no signal is null from seniorityFromTitle and the default from jobSeniority', () => {
  assert.equal(from('Software Engineer'), null);
  assert.equal(from('Data Scientist'), null);
  assert.equal(jobSeniority('Software Engineer', c), 'mid');
  assert.equal(jobSeniority('Senior Software Engineer', c), 'senior');
  const unknown = compileSeniority({ ...shipped, default: null });
  assert.equal(jobSeniority('Software Engineer', unknown), null);
  assert.equal(jobSeniority('Staff Engineer', unknown), 'staff');
});

test('odd input never throws', () => {
  for (const v of [undefined, null, 3, {}, [], '', '   ', '---', 'éè']) {
    assert.equal(jobSeniority(v, c), 'mid');
    assert.equal(jobSeniority(v, c), v === 'éè' ? 'mid' : 'mid');
  }
  assert.equal(seniorityFromTitle('Senior Engineer', null), null);
  assert.equal(jobSeniority('Senior Engineer', null), null);
  assert.equal(from('SÉNIOR Engineer'), 'senior', 'accents are removed before matching');
  assert.equal(from('Engineer '.repeat(1000)), null);
});

test('resume: the years ladder at 0, 1, 1.5, 2, 4, 5, 8, 9, 15 and null', () => {
  const at = (years) => resumeSeniority({ titles: [], years }, c);
  assert.equal(at(0), 'junior');
  assert.equal(at(1), 'junior');
  assert.equal(at(1.5), 'junior');
  assert.equal(at(1.99), 'junior');
  assert.equal(at(2), 'mid');
  assert.equal(at(4), 'mid');
  assert.equal(at(4.9), 'mid');
  assert.equal(at(5), 'senior');
  assert.equal(at(8), 'senior');
  assert.equal(at(9), 'staff');
  assert.equal(at(15), 'staff');
  assert.equal(at(null), 'mid');
  assert.equal(at(undefined), 'mid');
  assert.equal(at(-3), 'mid');
  assert.equal(at(NaN), 'mid');
  assert.equal(at(Infinity), 'mid', 'not a finite number of years');
  assert.equal(at('7'), 'mid', 'years must be a number');
});

test('resume: the most recent title wins over years', () => {
  assert.equal(resumeSeniority({ titles: ['Senior Engineer', 'Junior Engineer'], years: 1 }, c), 'senior');
  assert.equal(resumeSeniority({ titles: ['Software Engineering Intern'], years: 12 }, c), 'intern');
  assert.equal(resumeSeniority({ titles: ['Engineering Manager'], years: 3 }, c), 'manager');
  assert.equal(resumeSeniority({ titles: ['Staff Engineer', 'Engineer'], years: 0 }, c), 'staff');
});

test('resume: only the most recent title counts; a title with no signal falls to years', () => {
  assert.equal(resumeSeniority({ titles: ['Software Engineer', 'Senior Engineer'], years: 3 }, c), 'mid');
  assert.equal(resumeSeniority({ titles: ['Software Engineer'], years: 10 }, c), 'staff');
  assert.equal(resumeSeniority({ titles: ['', '  ', 'Senior Developer'], years: 0 }, c), 'senior', 'blank entries are skipped');
  assert.equal(resumeSeniority({ titles: ['Product Manager'], years: 6 }, c), 'senior');
  assert.equal(resumeSeniority({ titles: [], years: null }, c), 'mid');
  assert.equal(resumeSeniority({}, c), 'mid');
  assert.equal(resumeSeniority(null, c), 'mid');
  assert.equal(resumeSeniority({ titles: 'Senior', years: 0 }, c), 'junior', 'titles must be an array');
});

test('compileSeniority rejects a malformed config with the file name', () => {
  const bad = (mutate, pattern) => {
    const cfg = structuredClone(shipped);
    mutate(cfg);
    assert.throws(() => compileSeniority(cfg), pattern);
  };
  assert.doesNotThrow(() => compileSeniority(structuredClone(shipped)));
  assert.throws(() => compileSeniority(null), /seniority\.json/);
  bad((x) => delete x.version, /seniority\.json.*version/);
  bad((x) => (x.version = '1'), /version/);
  bad((x) => x.levels.pop(), /levels/);
  bad((x) => (x.levels = [...x.levels, 'director']), /levels/);
  bad((x) => (x.levels[0] = 'trainee'), /levels/);
  bad((x) => (x.levels[1] = 'intern'), /levels/);
  bad((x) => (x.levels = 'intern'), /levels/);
  bad((x) => (x.default = 'guru'), /default/);
  bad((x) => delete x.default, /default/);
  bad((x) => (x.role_nouns = 'product manager'), /role_nouns/);
  bad((x) => (x.role_nouns = [1]), /role_nouns/);
  bad((x) => delete x.level_suffix_after, /level_suffix_after/);
  bad((x) => (x.rules = []), /rules/);
  bad((x) => x.rules.push({ level: 'wizard', title: ['wizard'] }), /unknown level "wizard"/);
  bad((x) => x.rules.push({ level: 'junior' }), /title/);
  bad((x) => x.rules.push({ level_suffixes: true }), /twice/);
  bad((x) => (x.level_suffixes.v = 'wizard'), /unknown level "wizard"/);
  bad((x) => (x.level_suffixes = {}), /level_suffixes/);
  bad((x) => (x.years.wizard = 3), /unknown level "wizard"/);
  bad((x) => (x.years.mid = -1), /years\.mid/);
  bad((x) => (x.years.mid = '2'), /years\.mid/);
  bad((x) => (x.years = {}), /years/);
});

test('a config without the suffix marker still reads suffixes, last', () => {
  const cfg = structuredClone(shipped);
  cfg.rules = cfg.rules.filter((r) => !r.level_suffixes);
  const compiled = compileSeniority(cfg);
  assert.equal(seniorityFromTitle('SDE 2', compiled), 'mid');
  assert.equal(seniorityFromTitle('Associate Engineer II', compiled), 'junior', 'junior now outranks the suffix');
  assert.equal(seniorityFromTitle('Associate Engineer II', c), 'mid');
});
