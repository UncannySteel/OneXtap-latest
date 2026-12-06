import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadMatchingConfig } from '../../matching/index.js';
import { compileScoring, computeMatch, rpcParams } from '../../matching/scoring.js';

const LEVELS = ['intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'manager'];
const SKILLS = ['python', 'sql', 'docker', 'kafka', 'git', 'jira', 'agile'];

const base = () => ({
  version: 1,
  sim_low: 0.75,
  sim_high: 0.95,
  weights: { skill: 0.5, semantic: 0.3, title: 0.2 },
  title_scores: { same_level: 1, one_level: 0.5, unknown: 0.25 },
  min_job_skills: 3,
  candidates: 400,
  min_score: 50,
  max_page_size: 50,
  remote_requires_country: true,
  unscored_skills: ['git', 'jira', 'agile'],
  unscored_exempt_families: ['product_management'],
});
const compile = (patch = {}) => compileScoring({ ...base(), ...patch }, { levels: LEVELS, skillIds: SKILLS });
const params = (patch) => rpcParams(compile(patch));

const job = (extra = {}) => ({
  cosine: 0.85,
  jobSkills: ['python', 'sql', 'docker', 'kafka'],
  jobFamilies: ['backend'],
  jobSeniority: 'mid',
  profileSkills: ['python', 'sql'],
  profileSeniority: 'mid',
  ...extra,
});

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ''} ${a} vs ${b}`);

test('weights: the match is the weighted sum of the three scores, times 100', () => {
  // semantic (0.85-0.75)/0.2 = 0.5; skill 2/4 = 0.5; title same = 1
  const r = computeMatch(job(), params());
  near(r.semantic_score, 0.5);
  near(r.skill_score, 0.5);
  near(r.title_score, 1);
  assert.equal(r.match, Math.round(100 * (0.5 * 0.5 + 0.3 * 0.5 + 0.2 * 1))); // 60
  assert.equal(r.match, 60);
  // Each weight acts on its own score.
  assert.equal(computeMatch(job(), params({ weights: { skill: 1, semantic: 0, title: 0 } })).match, 50);
  assert.equal(computeMatch(job(), params({ weights: { skill: 0, semantic: 1, title: 0 } })).match, 50);
  assert.equal(computeMatch(job(), params({ weights: { skill: 0, semantic: 0, title: 1 } })).match, 100);
  assert.equal(computeMatch(job({ jobSkills: ['python', 'sql', 'docker'] }), params({ weights: { skill: 1, semantic: 0, title: 0 } })).match, 67);
});

test('the cosine is clamped into 0..1 at both ends', () => {
  const p = params();
  assert.equal(computeMatch(job({ cosine: 0.75 }), p).semantic_score, 0);
  assert.equal(computeMatch(job({ cosine: 0.2 }), p).semantic_score, 0);
  assert.equal(computeMatch(job({ cosine: -1 }), p).semantic_score, 0);
  assert.equal(computeMatch(job({ cosine: 0.95 }), p).semantic_score, 1);
  assert.equal(computeMatch(job({ cosine: 1 }), p).semantic_score, 1);
  near(computeMatch(job({ cosine: 0.8 }), p).semantic_score, 0.25);
  // Below the floor the semantic part contributes nothing, above the ceiling no more than its weight.
  const top = computeMatch(job({ cosine: 1, jobSkills: ['python', 'sql', 'docker'], profileSkills: ['python', 'sql', 'docker'] }), p);
  assert.equal(top.match, 100);
});

test('a job with fewer than min_job_skills scored skills uses its semantic score as the skill score', () => {
  const p = params();
  for (const jobSkills of [[], ['python'], ['python', 'sql']]) {
    const r = computeMatch(job({ jobSkills, profileSkills: ['python', 'sql'] }), p);
    near(r.skill_score, r.semantic_score, JSON.stringify(jobSkills));
  }
  // At exactly min_job_skills the ratio is used.
  const three = computeMatch(job({ jobSkills: ['python', 'sql', 'docker'] }), p);
  near(three.skill_score, 2 / 3);
  // min_job_skills 0: only an empty list falls back (no division by zero).
  const zero = params({ min_job_skills: 0 });
  near(computeMatch(job({ jobSkills: ['python'] }), zero).skill_score, 1);
  const empty = computeMatch(job({ jobSkills: [] }), zero);
  assert.ok(Number.isFinite(empty.skill_score));
  near(empty.skill_score, empty.semantic_score);
  // The fallback counts scored skills, not listed ones.
  const generic = computeMatch(job({ jobSkills: ['git', 'jira', 'agile', 'python'] }), p);
  near(generic.skill_score, generic.semantic_score);
});

test('unscored skills are left out, except on jobs in an exempt family', () => {
  const p = params();
  const r = computeMatch(job({ jobSkills: ['git', 'python', 'jira', 'sql', 'docker', 'agile'], profileSkills: ['python'] }), p);
  assert.deepEqual(r.matched_skills, ['python']);
  assert.deepEqual(r.missing_skills, ['sql', 'docker']);
  near(r.skill_score, 1 / 3);

  const pm = computeMatch(
    job({ jobFamilies: ['product_management'], jobSkills: ['jira', 'python', 'agile'], profileSkills: ['jira', 'python'] }),
    p,
  );
  assert.deepEqual(pm.matched_skills, ['jira', 'python']);
  assert.deepEqual(pm.missing_skills, ['agile']);
  near(pm.skill_score, 2 / 3);

  // One exempt family among several is enough.
  const mixed = computeMatch(
    job({ jobFamilies: ['backend', 'product_management'], jobSkills: ['git', 'python', 'sql'], profileSkills: ['python', 'sql'] }),
    p,
  );
  assert.deepEqual(mixed.matched_skills, ['python', 'sql']);
  assert.deepEqual(mixed.missing_skills, ['git']);
});

test('title score: same level, one level apart, unknown, further', () => {
  const p = params();
  const at = (jobSeniority, profileSeniority = 'mid') => computeMatch(job({ jobSeniority, profileSeniority }), p).title_score;
  assert.equal(at('mid'), 1);
  assert.equal(at('senior'), 0.5);
  assert.equal(at('junior'), 0.5);
  assert.equal(at(null), 0.25);
  assert.equal(at(undefined), 0.25);
  assert.equal(at('staff'), 0); // two levels: never reaches here through the SQL filter
  assert.equal(at('principal', 'staff'), 0.5); // distance follows the `levels` order
  assert.equal(at('manager', 'principal'), 0.5);
});

test('matched and missing skills keep the job order', () => {
  const r = computeMatch(
    job({ jobSkills: ['kafka', 'python', 'docker', 'sql'], profileSkills: ['sql', 'python', 'unrelated'] }),
    params(),
  );
  assert.deepEqual(r.matched_skills, ['python', 'sql']);
  assert.deepEqual(r.missing_skills, ['kafka', 'docker']);
});

test('the match is rounded half up, to an integer', () => {
  const p = params({ weights: { skill: 0, semantic: 0, title: 1 }, title_scores: { same_level: 0.505, one_level: 0.5, unknown: 0.25 } });
  assert.equal(computeMatch(job(), p).match, 51); // 50.5
  const q = params({ weights: { skill: 0, semantic: 0, title: 1 }, title_scores: { same_level: 0.504, one_level: 0.5, unknown: 0.25 } });
  assert.equal(computeMatch(job(), q).match, 50);
  assert.ok(Number.isInteger(computeMatch(job({ cosine: 0.8123 }), params()).match));
});

test('rpcParams has exactly the keys match_jobs reads, copied from the compiled config', () => {
  const p = params();
  assert.deepEqual(Object.keys(p).sort(), [
    'candidates', 'levels', 'min_job_skills', 'remote_requires_country', 'sim_high', 'sim_low', 'title_one_level',
    'title_same', 'title_unknown', 'unscored_exempt_families', 'unscored_skills', 'w_semantic', 'w_skill', 'w_title',
  ]);
  assert.deepEqual(p, {
    sim_low: 0.75, sim_high: 0.95, w_skill: 0.5, w_semantic: 0.3, w_title: 0.2,
    title_same: 1, title_one_level: 0.5, title_unknown: 0.25, min_job_skills: 3, candidates: 400,
    levels: LEVELS, unscored_skills: ['git', 'jira', 'agile'], unscored_exempt_families: ['product_management'],
    remote_requires_country: true,
  });
  // JSON-safe and independent of the compiled object.
  assert.deepEqual(JSON.parse(JSON.stringify(p)), p);
  p.levels.push('x');
  assert.equal(compile().levels.length, 7);
});

test('compileScoring rejects every malformed config, naming scoring.json', () => {
  const cases = [
    [null, /must be an object/],
    [[], /must be an object/],
    [{ version: 0 }, /version/],
    [{ version: 'a' }, /version/],
    [{ sim_low: 'x' }, /sim_low must be a number/],
    [{ sim_low: 2 }, /sim_low must be a number/],
    [{ sim_high: NaN }, /sim_high must be a number/],
    [{ sim_high: 1.5 }, /sim_high must be a number/],
    [{ sim_low: 0.9, sim_high: 0.9 }, /sim_low must be less than sim_high/],
    [{ sim_low: 0.95, sim_high: 0.75 }, /sim_low must be less than sim_high/],
    [{ weights: null }, /weights must be an object/],
    [{ weights: { skill: 0.5, semantic: 0.5 } }, /weights\.title/],
    [{ weights: { skill: -0.1, semantic: 0.6, title: 0.5 } }, /weights\.skill/],
    [{ weights: { skill: 0.5, semantic: 0.3, title: 0.3 } }, /weights must sum to 1/],
    [{ weights: { skill: 0.4, semantic: 0.3, title: 0.2 } }, /weights must sum to 1/],
    [{ title_scores: null }, /title_scores must be an object/],
    [{ title_scores: { same_level: 1.2, one_level: 0.5, unknown: 0.5 } }, /title_scores\.same_level/],
    [{ title_scores: { same_level: 1, one_level: -0.5, unknown: 0.5 } }, /title_scores\.one_level/],
    [{ title_scores: { same_level: 1, one_level: 0.5 } }, /title_scores\.unknown/],
    [{ min_job_skills: 1.5 }, /min_job_skills must be an integer/],
    [{ min_job_skills: -1 }, /min_job_skills must be an integer/],
    [{ candidates: 0 }, /candidates must be an integer from 1 to 5000/],
    [{ candidates: 5001 }, /candidates must be an integer from 1 to 5000/],
    [{ candidates: 10.5 }, /candidates must be an integer/],
    [{ min_score: -1 }, /min_score must be an integer from 0 to 100/],
    [{ min_score: 101 }, /min_score must be an integer from 0 to 100/],
    [{ max_page_size: 0 }, /max_page_size must be an integer from 1 to 200/],
    [{ max_page_size: 201 }, /max_page_size must be an integer from 1 to 200/],
    [{ remote_requires_country: 'yes' }, /remote_requires_country must be a boolean/],
    [{ remote_requires_country: undefined }, /remote_requires_country must be a boolean/],
    [{ unscored_skills: 'git' }, /unscored_skills must be a list/],
    [{ unscored_skills: ['git', ''] }, /unscored_skills must hold non-empty strings/],
    [{ unscored_skills: ['git', 'nonesuch'] }, /unknown skill "nonesuch"/],
    [{ unscored_exempt_families: [] }, /unscored_exempt_families must be a non-empty list/],
    [{ unscored_exempt_families: 'product_management' }, /unscored_exempt_families must be a list/],
    [{ unscored_exempt_families: [3] }, /unscored_exempt_families must hold non-empty strings/],
  ];
  for (const [patch, pattern] of cases) {
    const config = Array.isArray(patch) || patch === null ? patch : { ...base(), ...patch };
    assert.throws(() => compileScoring(config, { levels: LEVELS, skillIds: SKILLS }), (err) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /^scoring\.json: /);
      assert.match(err.message, pattern);
      return true;
    }, JSON.stringify(patch));
  }
  assert.throws(() => compileScoring(base(), { levels: [], skillIds: SKILLS }), /scoring\.json: levels/);
  assert.throws(() => compileScoring(base(), { skillIds: SKILLS }), /scoring\.json: levels/);
  // skillIds may be a Set; weights within 1e-6 of 1 pass.
  assert.doesNotThrow(() => compileScoring(base(), { levels: LEVELS, skillIds: new Set(SKILLS) }));
  assert.doesNotThrow(() => compile({ weights: { skill: 0.45, semantic: 0.4, title: 0.15 + 1e-7 } }));
  assert.doesNotThrow(() => compile({ sim_low: -1, sim_high: 1, min_job_skills: 0, candidates: 5000, min_score: 0, max_page_size: 200 }));
});

test('compileScoring returns a frozen copy', () => {
  const config = base();
  const c = compileScoring(config, { levels: LEVELS, skillIds: SKILLS });
  config.unscored_skills.push('kafka');
  assert.equal(c.unscored_skills.length, 3);
  assert.ok(Object.isFrozen(c) && Object.isFrozen(c.weights));
});

test('the shipped scoring.json validates against the shipped skills and seniority', () => {
  const config = loadMatchingConfig();
  const scoring = JSON.parse(readFileSync(fileURLToPath(new URL('../../matching/config/scoring.json', import.meta.url)), 'utf8'));
  const compiled = compileScoring(scoring, {
    levels: config.seniority.levels,
    skillIds: config.skills.skills.map((s) => s.id),
  });
  const p = rpcParams(compiled);
  assert.deepEqual(p.levels, LEVELS);
  assert.equal(p.candidates, 400);
  assert.equal(p.w_skill + p.w_semantic + p.w_title, 1);
  assert.ok(p.unscored_skills.length > 0);
  // The exempt families exist in role_families.json.
  for (const f of p.unscored_exempt_families) assert.ok(f in config.role_families.families, `unknown family ${f}`);
  // And it scores a plausible pair sensibly: a perfect match of everything is 100.
  const perfect = computeMatch(
    { cosine: 1, jobSkills: ['python', 'sql', 'docker'], jobFamilies: ['backend'], jobSeniority: 'mid', profileSkills: ['python', 'sql', 'docker'], profileSeniority: 'mid' },
    p,
  );
  assert.equal(perfect.match, 100);
});
