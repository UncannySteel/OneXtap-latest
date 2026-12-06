// Job title (+ skills) -> role families for the job feed.
//
// Dictionary: matching/config/role_families.json. Pure: imports nothing.
//
// roleFamilies algorithm. The title is normalised (lowercase, accents removed,
// everything but [a-z0-9+#] becomes one space, so "Sr. QA/Test Engineer" is
// "sr qa test engineer" and ".NET" is "net"); config phrases are normalised the
// same way and matched as whole words.
//  1. A family is assigned when one of its `title_include` phrases is in the
//     title and none of its `title_exclude` phrases is.
//  2. No family was assigned (none matched, or every match was vetoed by an
//     exclude): when a `generic_titles` phrase is in the title and no
//     `generic_exclude` phrase is, families come from the posting's skills:
//     every family with at least `min_hint_skills` of its `skill_hints`
//     present, the best `max_hint_families` of them (most hits first, then
//     family id), else `generic_default`. Anything else gets none: non-
//     engineering titles are never matched.
//     A title holding any `exclude_all` phrase (pre-sales, support and other
//     customer-facing engineering roles) gets no family at all, before 1.
//  3. `implies` is applied (fullstack adds backend and frontend), and the
//     result is unique and sorted.
//
// roleFamilies never throws and returns [] for odd input. compileRoles throws
// an Error naming role_families.json and the reason on a malformed config.

const FILE = 'role_families.json';

const normalize = (s) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9+#]+/g, ' ')
    .trim();

function fail(why) {
  throw new Error(`${FILE}: ${why}`);
}

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function phraseList(v, name, { required = false } = {}) {
  if (!Array.isArray(v) || (required && v.length === 0)) fail(`${name} must be ${required ? 'a non-empty' : 'an'} array of phrases`);
  const out = [];
  for (const p of v) {
    const n = typeof p === 'string' ? normalize(p) : '';
    if (!n) fail(`${name} holds an empty or non-string phrase`);
    out.push(` ${n} `);
  }
  return [...new Set(out)];
}

export function compileRoles(config, skillsCompiled) {
  if (!isObject(config)) fail('top level must be an object');
  if (!Number.isInteger(config.version) || config.version < 1) fail('"version" must be a positive integer');
  if (!isObject(config.families) || Object.keys(config.families).length === 0) fail('"families" must be a non-empty object');
  const skillIds = skillsCompiled?.ids;
  if (!(skillIds instanceof Set)) fail('compileRoles needs the compiled skills (second argument)');

  const ids = Object.keys(config.families).sort();
  const families = new Map();
  for (const id of ids) {
    const f = config.families[id];
    if (!/^[a-z][a-z0-9_]*$/.test(id)) fail(`family id "${id}" must be snake_case`);
    if (!isObject(f)) fail(`family "${id}" must be an object`);
    if (typeof f.label !== 'string' || !f.label.trim()) fail(`family "${id}" needs a label`);
    if (typeof f.target_title !== 'string' || !f.target_title.trim() || f.target_title.trim().length > 80) {
      fail(`family "${id}" needs a target_title: a non-empty string of at most 80 characters`);
    }
    families.set(id, {
      id,
      label: f.label.trim(),
      targetTitle: f.target_title.trim(),
      include: phraseList(f.title_include, `family "${id}" title_include`, { required: true }),
      exclude: phraseList(f.title_exclude ?? [], `family "${id}" title_exclude`),
      implies: f.implies ?? [],
    });
  }
  for (const f of families.values()) {
    if (!Array.isArray(f.implies)) fail(`family "${f.id}" implies must be an array`);
    for (const target of f.implies) {
      if (!families.has(target)) fail(`family "${f.id}" implies unknown family "${target}"`);
      if (target === f.id) fail(`family "${f.id}" implies itself`);
    }
  }

  const genericTitles = phraseList(config.generic_titles, '"generic_titles"', { required: true });
  const genericExclude = phraseList(config.generic_exclude ?? [], '"generic_exclude"');
  const excludeAll = phraseList(config.exclude_all ?? [], '"exclude_all"');

  if (!isObject(config.skill_hints)) fail('"skill_hints" must be an object');
  const hints = new Map();
  for (const [family, list] of Object.entries(config.skill_hints)) {
    if (!families.has(family)) fail(`skill_hints names unknown family "${family}"`);
    if (!Array.isArray(list)) fail(`skill_hints.${family} must be an array of skill ids`);
    for (const s of list) {
      if (!skillIds.has(s)) fail(`skill_hints.${family} names unknown skill "${s}"`);
    }
    hints.set(family, new Set(list));
  }
  for (const key of ['min_hint_skills', 'max_hint_families']) {
    if (!Number.isInteger(config[key]) || config[key] < 1) fail(`"${key}" must be an integer >= 1`);
  }
  if (!Array.isArray(config.generic_default)) fail('"generic_default" must be an array of family ids');
  for (const f of config.generic_default) {
    if (!families.has(f)) fail(`generic_default names unknown family "${f}"`);
  }

  // In config order (the compiled map is sorted by id): the role picker's list.
  const picker = Object.keys(config.families).map((id) => ({
    id,
    label: families.get(id).label,
    target_title: families.get(id).targetTitle,
  }));

  return {
    version: config.version,
    families,
    picker,
    genericTitles,
    genericExclude,
    excludeAll,
    hints,
    minHints: config.min_hint_skills,
    maxFamilies: config.max_hint_families,
    genericDefault: [...config.generic_default],
  };
}

const hasAny = (padded, phrases) => phrases.some((p) => padded.includes(p));

export function roleFamilies(input, compiled) {
  const { title, skills } = input ?? {};
  if (typeof title !== 'string' || !title || !compiled) return [];
  const t = normalize(title.slice(0, 500));
  if (!t) return [];
  const padded = ` ${t} `;
  // Customer-facing roles ("Specialist Solutions Architect (Security)",
  // "MLOps Field Engineer") get no family at all, whatever else the title says.
  if (hasAny(padded, compiled.excludeAll)) return [];

  let found = [];
  for (const f of compiled.families.values()) {
    if (hasAny(padded, f.include) && !hasAny(padded, f.exclude)) found.push(f.id);
  }

  // A vetoed match does not block the fallback ("Software Engineer, Security,
  // Privacy" is still a software title); generic_exclude is what keeps
  // "Quality Control Engineer" or "Hardware Test Engineer" out.
  if (found.length === 0 && hasAny(padded, compiled.genericTitles) && !hasAny(padded, compiled.genericExclude)) {
    found = fromSkills(Array.isArray(skills) ? skills : [], compiled);
  }

  const out = new Set(found);
  for (const id of found) for (const implied of compiled.families.get(id).implies) out.add(implied);
  return [...out].sort();
}

function fromSkills(skills, compiled) {
  const have = new Set(skills);
  const scored = [];
  for (const [family, hinted] of compiled.hints) {
    let n = 0;
    for (const s of have) if (hinted.has(s)) n += 1;
    if (n >= compiled.minHints) scored.push({ family, n });
  }
  if (scored.length === 0) return [...compiled.genericDefault];
  scored.sort((a, b) => b.n - a.n || (a.family < b.family ? -1 : 1));
  return scored.slice(0, compiled.maxFamilies).map((s) => s.family);
}
