// Match scoring for the job feed: config validation and the JS mirror of the
// arithmetic inside match_jobs() (supabase/migrations/011_job_feed_matching.sql).
//
// Config: matching/config/scoring.json. Pure: imports nothing.
//
//   const compiled = compileScoring(config.scoring, { levels, skillIds });
//   rpcParams(compiled)  -> the p_params object match_jobs() takes
//   computeMatch(input, rpcParams(compiled)) -> one candidate's score
//
// The arithmetic, in this order, in doubles (the SQL does the same):
//   semantic = clamp((cosine - sim_low) / (sim_high - sim_low), 0, 1)
//   scored   = the job's skills minus unscored_skills (all of them are kept on
//              jobs in unscored_exempt_families), in the job's order
//   skill    = |scored ∩ profile skills| / |scored|, or `semantic` when fewer
//              than min_job_skills skills are scored (a posting that names
//              too few skills says little about fit, so the text decides)
//   title    = title_same (same level), title_one_level (adjacent level),
//              title_unknown (the job has no seniority); 0 further apart,
//              which the SQL's hard filter never lets through
//   match    = floor(100 * (w_skill*skill + w_semantic*semantic + w_title*title)
//              + 0.5), a plain half-up rounding (never banker's rounding)
// matched_skills / missing_skills split `scored` by the profile, in the job's
// order. computeMatch is used by the unit tests, by calibration, and by the
// opt-in Postgres test that checks it against the SQL.
//
// compileScoring throws Error('scoring.json: <reason>') on a malformed config.

const FILE = 'scoring.json';
const EPS = 1e-6;

function fail(reason) {
  throw new Error(`${FILE}: ${reason}`);
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function unit(value, name) {
  if (!isNum(value) || value < 0 || value > 1) fail(`${name} must be a number from 0 to 1`);
  return value;
}

function intIn(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || (max !== undefined && value > max)) {
    fail(`${name} must be an integer ${max === undefined ? `of at least ${min}` : `from ${min} to ${max}`}`);
  }
  return value;
}

function stringList(value, name) {
  if (!Array.isArray(value)) fail(`${name} must be a list`);
  for (const item of value) {
    if (typeof item !== 'string' || item === '') fail(`${name} must hold non-empty strings`);
  }
  return [...value];
}

/**
 * Validates scoring.json. `levels` is the seniority order (seniority.json),
 * `skillIds` the known skill ids (an array or a Set). Returns a frozen copy.
 */
export function compileScoring(config, { levels, skillIds } = {}) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) fail('must be an object');
  if (!Number.isInteger(config.version) || config.version < 1) fail('version must be a positive integer');
  if (!Array.isArray(levels) || levels.length === 0 || levels.some((l) => typeof l !== 'string' || !l)) {
    fail('levels (from seniority.json) must be a non-empty list of strings');
  }
  const known = skillIds instanceof Set ? skillIds : new Set(Array.isArray(skillIds) ? skillIds : []);

  const simLow = config.sim_low;
  const simHigh = config.sim_high;
  if (!isNum(simLow) || simLow < -1 || simLow > 1) fail('sim_low must be a number from -1 to 1');
  if (!isNum(simHigh) || simHigh < -1 || simHigh > 1) fail('sim_high must be a number from -1 to 1');
  if (!(simLow < simHigh)) fail('sim_low must be less than sim_high');

  const w = config.weights;
  if (!w || typeof w !== 'object' || Array.isArray(w)) fail('weights must be an object');
  for (const k of ['skill', 'semantic', 'title']) {
    if (!isNum(w[k]) || w[k] < 0) fail(`weights.${k} must be a number of at least 0`);
  }
  if (Math.abs(w.skill + w.semantic + w.title - 1) > EPS) fail('weights must sum to 1');

  const t = config.title_scores;
  if (!t || typeof t !== 'object' || Array.isArray(t)) fail('title_scores must be an object');
  for (const k of ['same_level', 'one_level', 'unknown']) unit(t[k], `title_scores.${k}`);

  const minJobSkills = intIn(config.min_job_skills, 'min_job_skills', 0);
  const candidates = intIn(config.candidates, 'candidates', 1, 5000);
  const minScore = intIn(config.min_score, 'min_score', 0, 100);
  const maxPageSize = intIn(config.max_page_size, 'max_page_size', 1, 200);

  if (typeof config.remote_requires_country !== 'boolean') fail('remote_requires_country must be a boolean');

  const unscored = stringList(config.unscored_skills, 'unscored_skills');
  for (const id of unscored) {
    if (!known.has(id)) fail(`unscored_skills names unknown skill "${id}"`);
  }
  const exempt = stringList(config.unscored_exempt_families, 'unscored_exempt_families');
  if (exempt.length === 0) fail('unscored_exempt_families must be a non-empty list');

  return Object.freeze({
    version: config.version,
    sim_low: simLow,
    sim_high: simHigh,
    weights: Object.freeze({ skill: w.skill, semantic: w.semantic, title: w.title }),
    title_scores: Object.freeze({ same_level: t.same_level, one_level: t.one_level, unknown: t.unknown }),
    min_job_skills: minJobSkills,
    candidates,
    min_score: minScore,
    max_page_size: maxPageSize,
    remote_requires_country: config.remote_requires_country,
    unscored_skills: Object.freeze(unscored),
    unscored_exempt_families: Object.freeze(exempt),
    levels: Object.freeze([...levels]),
  });
}

/** The p_params argument of match_jobs(). */
export function rpcParams(compiled) {
  return {
    sim_low: compiled.sim_low,
    sim_high: compiled.sim_high,
    w_skill: compiled.weights.skill,
    w_semantic: compiled.weights.semantic,
    w_title: compiled.weights.title,
    title_same: compiled.title_scores.same_level,
    title_one_level: compiled.title_scores.one_level,
    title_unknown: compiled.title_scores.unknown,
    min_job_skills: compiled.min_job_skills,
    candidates: compiled.candidates,
    levels: [...compiled.levels],
    unscored_skills: [...compiled.unscored_skills],
    unscored_exempt_families: [...compiled.unscored_exempt_families],
    remote_requires_country: compiled.remote_requires_country,
  };
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

function titleScore(jobSeniority, profileSeniority, params) {
  if (jobSeniority == null) return params.title_unknown;
  const a = params.levels.indexOf(jobSeniority);
  const b = params.levels.indexOf(profileSeniority);
  if (b < 0 || a < 0) return params.title_unknown;
  const d = Math.abs(a - b);
  if (d === 0) return params.title_same;
  if (d === 1) return params.title_one_level;
  return 0;
}

/**
 * One candidate's score. `input`: { cosine, jobSkills, jobFamilies,
 * jobSeniority, profileSkills, profileSeniority }; `params`: rpcParams().
 * Returns { match, skill_score, semantic_score, title_score, matched_skills,
 * missing_skills }.
 */
export function computeMatch(input, params) {
  const { cosine, jobSkills = [], jobFamilies = [], jobSeniority = null, profileSkills = [], profileSeniority = null } =
    input;
  const semantic = clamp01((cosine - params.sim_low) / (params.sim_high - params.sim_low));

  const exempt = jobFamilies.some((f) => params.unscored_exempt_families.includes(f));
  const scored = exempt ? [...jobSkills] : jobSkills.filter((s) => !params.unscored_skills.includes(s));
  const have = new Set(profileSkills);
  const matched = scored.filter((s) => have.has(s));
  const missing = scored.filter((s) => !have.has(s));

  const skill = scored.length === 0 || scored.length < params.min_job_skills ? semantic : matched.length / scored.length;
  const title = titleScore(jobSeniority, profileSeniority, params);
  const match = Math.floor(
    100 * (params.w_skill * skill + params.w_semantic * semantic + params.w_title * title) + 0.5,
  );

  return {
    match,
    skill_score: skill,
    semantic_score: semantic,
    title_score: title,
    matched_skills: matched,
    missing_skills: missing,
  };
}
