import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { computeMatch } from '../../matching/scoring.js';
import {
  hashSeed,
  matchFor,
  parseCsv,
  rawSkillScore,
  readLabeledRows,
  sampleRows,
  scoringFragment,
  seededRandom,
  suggestParams,
  toCsv,
} from '../../scripts/lib/calibration.js';

test('CSV round trip keeps commas, quotes, newlines and blanks', () => {
  const columns = ['a', 'b', 'c'];
  const rows = [
    { a: 'plain', b: 'with, comma', c: '' },
    { a: 'say "hi"', b: 'line1\nline2', c: 'crlf\r\nend' },
    { a: '  padded ', b: 0, c: null },
  ];
  const text = toCsv(rows, columns);
  assert.ok(text.startsWith('a,b,c\n'));
  assert.deepEqual(parseCsv(text), [
    { a: 'plain', b: 'with, comma', c: '' },
    { a: 'say "hi"', b: 'line1\nline2', c: 'crlf\r\nend' },
    { a: '  padded ', b: '0', c: '' },
  ]);
});

test('parseCsv reads CRLF, a BOM, a missing final newline and skips blank lines', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b\r\n1,2\r\n\r\n3,"4"'), [{ a: '1', b: '2' }, { a: '3', b: '4' }]);
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv('a,b\n'), []);
  assert.throws(() => parseCsv('a\n"open'), /unterminated/);
});

test('sampleRows is deterministic per seed, distinct, and never mutates the input', () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({ i }));
  const copy = rows.map((r) => ({ ...r }));
  const a = sampleRows(rows, 100, 7);
  const b = sampleRows(rows, 100, 7);
  assert.deepEqual(a, b);
  assert.equal(new Set(a.map((r) => r.i)).size, 100);
  assert.notDeepEqual(a, sampleRows(rows, 100, 8));
  assert.deepEqual(rows, copy);
  assert.equal(sampleRows(rows.slice(0, 5), 100, 1).length, 5);
  assert.deepEqual(sampleRows(rows, 0, 1), []);
  assert.notEqual(hashSeed('sdet', 1), hashSeed('backend', 1));
  const r = seededRandom(3);
  const x = r();
  assert.ok(x >= 0 && x < 1);
});

test('rawSkillScore is null below min_job_skills', () => {
  assert.equal(rawSkillScore(2, 2, 3), 0.5);
  assert.equal(rawSkillScore(1, 1, 3), null);
  assert.equal(rawSkillScore(0, 0, 0), null);
  assert.equal(rawSkillScore(0, 3, 3), 0);
});

test('matchFor agrees with computeMatch', () => {
  const params = {
    sim_low: 0.75, sim_high: 0.92, w_skill: 0.45, w_semantic: 0.4, w_title: 0.15,
    title_same: 1, title_one_level: 0.7, title_unknown: 0.5, min_job_skills: 3,
    levels: ['intern', 'junior', 'mid', 'senior', 'lead'], unscored_skills: ['git'], unscored_exempt_families: ['product_management'],
  };
  const mine = { sim_low: 0.75, sim_high: 0.92, weights: { skill: 0.45, semantic: 0.4, title: 0.15 } };
  const cases = [
    { cosine: 0.85, jobSkills: ['a', 'b', 'c', 'd'], profileSkills: ['a', 'b'], jobSeniority: 'senior', profileSeniority: 'senior' },
    { cosine: 0.95, jobSkills: ['a', 'b', 'c'], profileSkills: ['a'], jobSeniority: 'mid', profileSeniority: 'senior' },
    { cosine: 0.7, jobSkills: ['a', 'git'], profileSkills: ['a'], jobSeniority: null, profileSeniority: 'mid' },
    { cosine: 0.8, jobSkills: [], profileSkills: ['a'], jobSeniority: 'lead', profileSeniority: 'lead' },
    { cosine: 0.9, jobSkills: ['a', 'b', 'c', 'd', 'e'], profileSkills: ['a', 'c', 'e', 'x'], jobSeniority: 'junior', profileSeniority: 'mid' },
  ];
  for (const c of cases) {
    const full = computeMatch({ ...c, jobFamilies: ['sdet_qa'] }, params);
    const scored = c.jobSkills.filter((s) => s !== 'git');
    const matched = scored.filter((s) => c.profileSkills.includes(s)).length;
    const row = {
      cosine: c.cosine,
      skill_score_raw: rawSkillScore(matched, scored.length - matched, params.min_job_skills),
      title_score: full.title_score,
    };
    assert.equal(matchFor(row, mine), full.match, JSON.stringify(c));
  }
});

// A synthetic labeled set generated from a known "truth", so the search has a
// right answer to find. Truth: sim 0.80..0.90, weights .5/.4/.1; label = the
// truth's match (so labels land on both sides of 50).
const TRUTH = { sim_low: 0.8, sim_high: 0.9, weights: { skill: 0.5, semantic: 0.4, title: 0.1 } };
const CURRENT = { sim_low: 0.75, sim_high: 0.92, weights: { skill: 0.45, semantic: 0.4, title: 0.15 } };

function syntheticRows(n, seed = 5) {
  const rnd = seededRandom(seed);
  return Array.from({ length: n }, () => {
    const row = {
      cosine: 0.74 + rnd() * 0.22,
      skill_score_raw: rnd() < 0.2 ? null : Math.round(rnd() * 10) / 10,
      title_score: [1, 0.7, 0.5][Math.floor(rnd() * 3)],
    };
    return { ...row, human_label: matchFor(row, TRUTH) };
  });
}

test('suggestParams finds the generating setting and beats the baseline', () => {
  const rows = syntheticRows(300);
  const result = suggestParams(rows, CURRENT);
  assert.equal(result.n, 300);
  assert.ok(result.accuracy >= result.baseline.accuracy);
  assert.ok(result.accuracy > 0.99, `accuracy ${result.accuracy}`);
  assert.ok(result.mae <= result.baseline.mae);
  assert.ok(result.mae < 0.5, `mae ${result.mae}`);
  assert.deepEqual(result.params, TRUTH);
  const { sim_low: low, sim_high: high, weights: w } = result.params;
  assert.ok(low >= 0.7 && low <= 0.85 && high >= low + 0.05 - 1e-9 && high <= 0.97 + 1e-9);
  assert.ok(Math.abs(w.skill + w.semantic + w.title - 1) < 1e-9 && w.title <= 0.3 + 1e-9);
});

test('suggestParams returns the current setting when it is already the best', () => {
  const rows = syntheticRows(120, 9).map((r) => ({ ...r, human_label: matchFor(r, CURRENT) }));
  const result = suggestParams(rows, CURRENT);
  assert.equal(result.accuracy, 1);
  assert.equal(result.mae, 0);
  assert.deepEqual(result.params, CURRENT);
  assert.deepEqual(result.baseline, { accuracy: 1, mae: 0 });
});

test('suggestParams ignores unusable rows and refuses an empty set', () => {
  const rows = [...syntheticRows(30), { cosine: NaN, skill_score_raw: 0.5, title_score: 1, human_label: 90 }];
  assert.equal(suggestParams(rows, CURRENT).n, 30);
  assert.throws(() => suggestParams([], CURRENT), /no labeled rows/);
});

test('suggestParams on 500 rows stays well under 30 seconds', () => {
  const rows = syntheticRows(500, 11);
  const started = Date.now();
  suggestParams(rows, CURRENT);
  assert.ok(Date.now() - started < 30_000);
});

test('readLabeledRows drops blank and out-of-range labels and parses nulls', () => {
  const csv = parseCsv(toCsv([
    { resume: 'sdet', job_id: 'a', cosine: 0.8, skill_score_raw: '', title_score: 1, match: 60, human_label: '70' },
    { resume: 'sdet', job_id: 'b', cosine: 0.8, skill_score_raw: 0.5, title_score: 1, match: 60, human_label: '' },
    { resume: 'sdet', job_id: 'c', cosine: 0.8, skill_score_raw: 0.5, title_score: 1, match: 60, human_label: '120' },
    { resume: 'sdet', job_id: 'd', cosine: 0.8, skill_score_raw: 0.5, title_score: 0.5, match: 60, human_label: '20' },
  ], ['resume', 'job_id', 'cosine', 'skill_score_raw', 'title_score', 'match', 'human_label']));
  const { rows, dropped } = readLabeledRows(csv);
  assert.equal(dropped, 2);
  assert.deepEqual(rows.map((r) => [r.job_id, r.skill_score_raw, r.human_label]), [['a', null, 70], ['d', 0.5, 20]]);
});

test('scoringFragment is paste-ready JSON', () => {
  const parsed = JSON.parse(scoringFragment({ sim_low: 0.8, sim_high: 0.9, weights: { skill: 0.5, semantic: 0.4, title: 0.1 } }));
  assert.deepEqual(parsed, { sim_low: 0.8, sim_high: 0.9, weights: { skill: 0.5, semantic: 0.4, title: 0.1 } });
});

test('resume fixtures are fictional parsed resumes of 2,500 to 5,000 characters', () => {
  const dir = new URL('../fixtures/resumes/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  for (const name of ['sdet.json', 'backend.json', 'data.json']) assert.ok(files.includes(name), name);
  for (const f of files) {
    const r = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
    assert.ok(r.cvText.length >= 2500 && r.cvText.length <= 5000, `${f} cvText ${r.cvText.length}`);
    assert.ok(Array.isArray(r.skills) && r.skills.length > 5, f);
    assert.deepEqual(r.titles, r.experience.map((e) => e.title), f);
    assert.ok(Number.isFinite(r.yearsExperience), f);
    assert.ok(r.summary && r.education.length, f);
    assert.ok(/@example\.com/.test(r.cvText) && !/@(?!example\.com)[\w.-]+/.test(r.cvText), `${f} email`);
  }
});
