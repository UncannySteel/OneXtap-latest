// Job title / resume -> seniority level for the job feed.
//
// Dictionary: matching/config/seniority.json. Pure: imports nothing.
//
// Levels are fixed by the jobs_seniority_check constraint of migration 010:
// intern, junior, mid, senior, staff, principal, manager.
//
// seniorityFromTitle algorithm. A title is normalised (lowercase, accents
// removed, everything but [a-z0-9] becomes one space, so "SDE-2" is "sde 2"
// and "Engineer (III)" is "engineer iii"). Then:
//  1. Role nouns ("product manager", "program manager", "customer success
//     manager", ...) are blanked out, so "Senior Product Manager" reads as
//     "senior" and "Product Manager" carries no signal.
//  2. `rules` run in config order, the first phrase found (whole words) wins:
//     intern, manager, principal, staff, senior, then the level-suffix rule
//     (a `{ "level_suffixes": true }` entry), then junior, then mid. The
//     suffix rule reads "Engineer II", "SDE 2", "SDE-3", "Engineer (III)":
//     a role noun from `level_suffix_after`, optionally "level", then a key
//     of `level_suffixes`.
//  3. No rule matched: null (seniorityFromTitle) or `default` (jobSeniority).
//
// resumeSeniority: the most recent title when it carries a signal, else the
// years ladder (`years`: the highest level whose threshold is <= years), else
// `default`.
//
// None of the extract functions throws on odd input. compileSeniority throws
// an Error naming seniority.json and the reason on a malformed config.

const FILE = 'seniority.json';
// Must equal the set in jobs_seniority_check (supabase/migrations/010_job_feed.sql).
const DB_LEVELS = ['intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'manager'];

const normalize = (s) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function fail(why) {
  throw new Error(`${FILE}: ${why}`);
}

const phrases = (list) => [...new Set(list.map((p) => normalize(p)).filter(Boolean))];

export function compileSeniority(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) fail('top level must be an object');
  if (!Number.isInteger(config.version) || config.version < 1) fail('"version" must be a positive integer');
  const levels = config.levels;
  if (
    !Array.isArray(levels) ||
    levels.length !== DB_LEVELS.length ||
    new Set(levels).size !== levels.length ||
    !DB_LEVELS.every((l) => levels.includes(l))
  ) {
    fail(`"levels" must be exactly ${DB_LEVELS.join(', ')} (the jobs_seniority_check set)`);
  }
  if (config.default !== null && !levels.includes(config.default)) fail('"default" must be a level or null');

  const strings = (v, name) => {
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !normalize(x))) {
      fail(`"${name}" must be an array of non-empty strings`);
    }
    return v;
  };
  const roleNouns = phrases(strings(config.role_nouns, 'role_nouns')).sort((a, b) => b.length - a.length);
  const suffixAfter = phrases(strings(config.level_suffix_after, 'level_suffix_after'));

  if (!Array.isArray(config.rules) || config.rules.length === 0) fail('"rules" must be a non-empty array');
  const rules = [];
  let suffixAt = -1;
  for (const [index, rule] of config.rules.entries()) {
    if (!rule || typeof rule !== 'object') fail(`rules[${index}] must be an object`);
    if (rule.level_suffixes === true) {
      if (suffixAt !== -1) fail('"level_suffixes" rule appears twice');
      suffixAt = rules.length;
      rules.push({ suffix: true });
      continue;
    }
    if (!levels.includes(rule.level)) fail(`rules[${index}] names unknown level ${JSON.stringify(rule.level)}`);
    rules.push({ level: rule.level, titles: phrases(strings(rule.title, `rules[${index}].title`)).map((p) => ` ${p} `) });
  }
  if (suffixAt === -1) rules.push({ suffix: true }); // no marker: the suffix rule runs last

  const suffixes = config.level_suffixes;
  if (!suffixes || typeof suffixes !== 'object' || Array.isArray(suffixes) || Object.keys(suffixes).length === 0) {
    fail('"level_suffixes" must be a non-empty object');
  }
  for (const [k, v] of Object.entries(suffixes)) {
    if (!normalize(k)) fail(`level_suffixes key ${JSON.stringify(k)} is empty`);
    if (!levels.includes(v)) fail(`level_suffixes.${k} names unknown level ${JSON.stringify(v)}`);
  }
  const suffixRe = suffixAfter.length
    ? new RegExp(
        `(?:^| )(?:${suffixAfter.map(escapeRe).join('|')}) ?(?:(?:level|lvl|l) ?)?(${Object.keys(suffixes)
          .map((k) => escapeRe(normalize(k)))
          .sort((a, b) => b.length - a.length)
          .join('|')})(?= |$)`,
      )
    : null;
  const suffixMap = new Map(Object.entries(suffixes).map(([k, v]) => [normalize(k), v]));

  const years = config.years;
  if (!years || typeof years !== 'object' || Array.isArray(years) || Object.keys(years).length === 0) {
    fail('"years" must be a non-empty object');
  }
  const ladder = [];
  for (const [level, min] of Object.entries(years)) {
    if (!levels.includes(level)) fail(`years names unknown level ${JSON.stringify(level)}`);
    if (typeof min !== 'number' || !Number.isFinite(min) || min < 0) fail(`years.${level} must be a number >= 0`);
    ladder.push({ level, min });
  }
  ladder.sort((a, b) => b.min - a.min);

  return {
    version: config.version,
    levels: [...levels],
    default: config.default,
    roleNouns: roleNouns.map((p) => new RegExp(`(?:^| )${escapeRe(p)}(?= |$)`, 'g')),
    rules,
    suffixRe,
    suffixMap,
    ladder,
  };
}

export function seniorityFromTitle(title, compiled) {
  if (typeof title !== 'string' || !title || !compiled) return null;
  let t = normalize(title.slice(0, 500));
  if (!t) return null;
  for (const re of compiled.roleNouns) t = t.replace(re, ' ');
  t = ` ${t.replace(/ +/g, ' ').trim()} `;
  for (const rule of compiled.rules) {
    if (rule.suffix) {
      const m = compiled.suffixRe?.exec(t.trim());
      if (m) return compiled.suffixMap.get(m[1]) ?? null;
    } else if (rule.titles.some((p) => t.includes(p))) {
      return rule.level;
    }
  }
  return null;
}

export function jobSeniority(title, compiled) {
  return seniorityFromTitle(title, compiled) ?? compiled?.default ?? null;
}

export function resumeSeniority(input, compiled) {
  const { titles, years } = input ?? {};
  if (!compiled) return null;
  const recent = Array.isArray(titles) ? titles.find((t) => typeof t === 'string' && t.trim()) : null;
  const fromTitle = recent ? seniorityFromTitle(recent, compiled) : null;
  if (fromTitle) return fromTitle;
  if (typeof years === 'number' && Number.isFinite(years) && years >= 0) {
    const step = compiled.ladder.find((s) => years >= s.min);
    if (step) return step.level;
  }
  return compiled.default;
}
