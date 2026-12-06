/**
 * The job feed's match profile: derived from a parsed resume, validated when
 * it comes back (docs/plans/active/job-feed.md, "Routes", decision D11).
 *
 * STATELESS. buildProfile() derives a profile and returns it; nothing is
 * stored anywhere. The client keeps it on the device (rule 8) and sends it
 * with each match-jobs request. A forged profile only changes the sender's
 * own results, so validateProfile() checks shape and bounds, not provenance.
 *
 * Everything outside is injected so the tests need none of it:
 *   extractor  createExtractor()'s result: extractResume, resumeEmbeddingText,
 *              labels (Map id -> label), embeddingVersion
 *   embed      async (texts: string[]) => number[][]  (embedClient's embed)
 *   scoring    compileScoring()'s result (min_score, max_page_size, levels)
 *   levels     seniority order; defaults to scoring.levels
 *   families   known role family ids
 *
 * RULE 8: resume text only ever passes through here; errors name fields and
 * limits, never the text, and nothing here logs.
 */

export const EMBEDDING_DIMENSIONS = 384;
export const LIMITS = Object.freeze({
  cvTextChars: 60_000,
  titles: 20,
  skills: 300,
  experience: 30,
  countries: 50,
  summaryChars: 5_000,
  titleChars: 200,
  bulletChars: 1_000,
  bullets: 60,
});

/** The most roles a user may choose. */
export const MAX_ROLES = 3;

const ISO2_RE = /^[A-Z]{2}$/;
const POSTED_WITHIN = [7, 30];

/** Thrown by buildProfile() for input that is not a usable resume or edit. */
export class FeedInputError extends Error {
  constructor(errors) {
    super(errors[0] ?? 'Invalid input');
    this.name = 'FeedInputError';
    this.errors = errors;
  }
}

/** Thrown by buildProfile() when the embedding could not be had. `cause` is what embed() threw. */
export class FeedEmbedError extends Error {
  constructor(cause) {
    super('The embedding service did not answer', cause ? { cause } : undefined);
    this.name = 'FeedEmbedError';
  }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const round5 = (n) => Math.round(n * 1e5) / 1e5;

function idSet(source) {
  if (source instanceof Set) return source;
  if (source instanceof Map) return new Set(source.keys());
  if (Array.isArray(source)) return new Set(source);
  if (isObject(source)) return new Set(Object.keys(source));
  return new Set();
}

/** ISO-2 country list: uppercase, de-duplicated. Pushes to `errors` on a bad one. */
function readCountries(value, field, errors) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    errors.push(`${field} must be a list of two-letter country codes`);
    return [];
  }
  if (value.length > LIMITS.countries) {
    errors.push(`${field} may hold at most ${LIMITS.countries} countries`);
    return [];
  }
  const out = new Set();
  for (const item of value) {
    const code = typeof item === 'string' ? item.trim().toUpperCase() : '';
    if (!ISO2_RE.test(code)) {
      errors.push(`${field} must hold two-letter country codes`);
      return [];
    }
    out.add(code);
  }
  return [...out];
}

/** @param {unknown} value @param {number} max @returns {string[]|null} null when not a list of strings */
function stringList(value, max, charsEach) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  if (value.length > max) return null;
  return value
    .filter((v) => typeof v === 'string')
    .map((v) => v.replace(/\s+/g, ' ').trim().slice(0, charsEach))
    .filter(Boolean);
}

export function createFeedProfileService({ extractor, embed, scoring, levels, families } = {}) {
  if (!extractor || typeof extractor.extractResume !== 'function') throw new TypeError('createFeedProfileService: extractor is required');
  if (typeof embed !== 'function') throw new TypeError('createFeedProfileService: embed is required');
  if (!scoring) throw new TypeError('createFeedProfileService: scoring is required');

  const levelList = [...(levels ?? scoring.levels ?? [])];
  const knownLevels = new Set(levelList);
  const knownSkills = idSet(extractor.labels);
  const familySource = families ?? extractor.families;
  const knownFamilies = idSet(Array.isArray(familySource) ? familySource.map((f) => (isObject(f) ? f.id : f)) : familySource);
  // id -> the title the family's jobs are posted under (the lead of the text
  // when the role is chosen). From the injected list of { id, target_title }
  // or a Map id -> target title / { target_title }.
  const targetTitles = new Map();
  if (Array.isArray(familySource)) {
    for (const f of familySource) if (isObject(f) && typeof f.target_title === 'string') targetTitles.set(f.id, f.target_title);
  } else if (familySource instanceof Map) {
    for (const [id, v] of familySource) {
      const title = typeof v === 'string' ? v : v?.target_title;
      if (typeof title === 'string') targetTitles.set(id, title);
    }
  }

  /** Resume input -> a bounded copy, or a FeedInputError. */
  function readResume(input) {
    const errors = [];
    if (!isObject(input)) throw new FeedInputError(['resume must be an object']);

    const cvText = input.cvText === undefined || input.cvText === null ? '' : input.cvText;
    if (typeof cvText !== 'string') errors.push('resume.cvText must be text');
    else if (cvText.length > LIMITS.cvTextChars) errors.push(`resume.cvText is longer than ${LIMITS.cvTextChars} characters`);

    const titles = stringList(input.titles, LIMITS.titles, LIMITS.titleChars);
    if (titles === null) errors.push(`resume.titles must be a list of at most ${LIMITS.titles} titles`);
    const skills = stringList(input.skills, LIMITS.skills, 100);
    if (skills === null) errors.push(`resume.skills must be a list of at most ${LIMITS.skills} skills`);

    let experience = [];
    if (input.experience !== undefined && input.experience !== null) {
      if (!Array.isArray(input.experience) || input.experience.length > LIMITS.experience) {
        errors.push(`resume.experience must be a list of at most ${LIMITS.experience} entries`);
      } else {
        experience = input.experience.filter(isObject);
      }
    }

    const summary = typeof input.summary === 'string' ? input.summary.slice(0, LIMITS.summaryChars) : '';
    let years = null;
    if (Number.isFinite(input.yearsExperience) && input.yearsExperience >= 0) years = Math.min(Math.trunc(input.yearsExperience), 60);

    if (errors.length) throw new FeedInputError(errors);

    // Bullets: each entry's description lines, plus bullets/highlights lists.
    const bullets = [];
    for (const job of experience) {
      const lines = [];
      if (typeof job.description === 'string') lines.push(...job.description.split(/\n+/));
      for (const key of ['bullets', 'highlights']) {
        if (Array.isArray(job[key])) lines.push(...job[key].filter((v) => typeof v === 'string'));
      }
      for (const line of lines) {
        const clean = line.replace(/^[\s\-•*]+/, '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.bulletChars);
        if (clean) bullets.push(clean);
        if (bullets.length >= LIMITS.bullets) break;
      }
      if (bullets.length >= LIMITS.bullets) break;
    }

    const experienceTitles = experience.map((job) => (typeof job.title === 'string' ? job.title.trim().slice(0, LIMITS.titleChars) : '')).filter(Boolean);
    const allTitles = titles.length ? titles : experienceTitles.slice(0, LIMITS.titles);
    const text = cvText.trim() ? cvText : [summary, ...bullets, ...skills].filter(Boolean).join('\n');
    return { titles: allTitles, skills, summary, bullets, years, text };
  }

  function readEdits(input) {
    if (input === undefined || input === null) return {};
    if (!isObject(input)) throw new FeedInputError(['edits must be an object']);
    const errors = [];
    const edits = {};
    for (const key of ['add_skills', 'remove_skills', 'role_families']) {
      const value = input[key];
      if (value === undefined || value === null) continue;
      if (!Array.isArray(value) || value.length > LIMITS.skills || value.some((v) => typeof v !== 'string')) {
        errors.push(`edits.${key} must be a list of ids`);
      } else if (key === 'role_families' && value.length > MAX_ROLES) {
        errors.push(`Choose at most ${MAX_ROLES} roles`);
      } else {
        edits[key] = value;
      }
    }
    if (input.countries !== undefined && input.countries !== null) edits.countries = readCountries(input.countries, 'edits.countries', errors);
    if (input.remote_ok !== undefined && input.remote_ok !== null) {
      if (typeof input.remote_ok !== 'boolean') errors.push('edits.remote_ok must be true or false');
      else edits.remote_ok = input.remote_ok;
    }
    if (typeof input.seniority === 'string') edits.seniority = input.seniority;
    if (errors.length) throw new FeedInputError(errors);
    return edits;
  }

  /**
   * Resume (and edits) -> profile, with its embedding. Throws FeedInputError
   * for bad input and FeedEmbedError (cause: what embed() threw) for a failed call.
   */
  async function buildProfile({ resume, edits } = {}) {
    const r = readResume(resume);
    const e = readEdits(edits);
    if (!r.text.trim() && r.titles.length === 0) throw new FeedInputError(['The resume has no text to match on']);

    const extracted = extractor.extractResume({ titles: r.titles, years: r.years, text: r.text });

    const skills = new Set((extracted.skills ?? []).filter((id) => knownSkills.has(id)));
    for (const id of e.add_skills ?? []) if (knownSkills.has(id)) skills.add(id);
    for (const id of e.remove_skills ?? []) skills.delete(id);
    const skillList = [...skills].sort().slice(0, LIMITS.skills);

    let roleFamilies = (extracted.role_families ?? []).filter((f) => knownFamilies.has(f));
    const wanted = (e.role_families ?? []).filter((f) => knownFamilies.has(f));
    const chosen = [...new Set(wanted)];
    if (chosen.length) roleFamilies = [...chosen].sort();
    const roleSource = chosen.length ? 'chosen' : 'resume';
    // A chosen role leads the text with the title its jobs are posted under.
    const chosenTitles = chosen.map((id) => targetTitles.get(id)).filter((t) => typeof t === 'string' && t);
    const textTitles = chosen.length && chosenTitles.length ? chosenTitles.slice(0, MAX_ROLES) : r.titles;

    let seniority = knownLevels.has(extracted.seniority) ? extracted.seniority : null;
    if (e.seniority && knownLevels.has(e.seniority)) seniority = e.seniority;
    if (!seniority) seniority = knownLevels.has('mid') ? 'mid' : levelList[0];

    const text = extractor.resumeEmbeddingText(
      { titles: textTitles, summary: r.summary, bullets: r.bullets },
      { skills: skillList, role_families: roleFamilies, seniority },
    );
    if (typeof text !== 'string' || !text.trim()) {
      throw new FeedInputError(['The resume has no text to match on']);
    }

    let vector;
    try {
      vector = (await embed([text]))?.[0];
    } catch (err) {
      throw new FeedEmbedError(err);
    }
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS || !vector.every((n) => Number.isFinite(n))) {
      throw new FeedEmbedError(new Error('embed returned an unusable vector'));
    }

    return {
      version: extractor.embeddingVersion,
      skills: skillList,
      role_families: roleFamilies,
      role_source: roleSource,
      seniority,
      countries: e.countries ?? [],
      remote_ok: e.remote_ok ?? true,
      embedding: vector.map(round5),
    };
  }

  /**
   * A profile from the client -> the normalized profile, or errors.
   * @returns {{ ok: true, profile: object } | { ok: false, errors: string[] }}
   */
  function validateProfile(profile) {
    const errors = [];
    if (!isObject(profile)) return { ok: false, errors: ['profile must be an object'] };

    const raw = profile.embedding;
    let embedding = null;
    if (!Array.isArray(raw) || raw.length !== EMBEDDING_DIMENSIONS || !raw.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      errors.push(`profile.embedding must be ${EMBEDDING_DIMENSIONS} finite numbers`);
    } else {
      const norm = Math.sqrt(raw.reduce((sum, n) => sum + n * n, 0));
      if (!(norm > 0)) errors.push('profile.embedding must not be all zeros');
      else embedding = raw.map((n) => n / norm);
    }

    let skills = [];
    if (!Array.isArray(profile.skills) || profile.skills.length > LIMITS.skills || profile.skills.some((s) => typeof s !== 'string')) {
      errors.push(`profile.skills must be a list of at most ${LIMITS.skills} skill ids`);
    } else {
      skills = [...new Set(profile.skills.filter((id) => knownSkills.has(id)))];
    }

    let roleFamilies = [];
    if (!Array.isArray(profile.role_families) || profile.role_families.length > 100 || profile.role_families.some((s) => typeof s !== 'string')) {
      errors.push('profile.role_families must be a list of role family ids');
    } else {
      roleFamilies = [...new Set(profile.role_families.filter((f) => knownFamilies.has(f)))];
      if (roleFamilies.length === 0) errors.push('profile.role_families must hold at least one known role family');
    }

    if (typeof profile.seniority !== 'string' || !knownLevels.has(profile.seniority)) {
      errors.push(`profile.seniority must be one of ${levelList.join(', ')}`);
    }
    const countries = readCountries(profile.countries ?? [], 'profile.countries', errors);
    if (typeof profile.remote_ok !== 'boolean') errors.push('profile.remote_ok must be true or false');

    if (errors.length) return { ok: false, errors };
    return {
      ok: true,
      profile: {
        version: typeof profile.version === 'string' ? profile.version.slice(0, 100) : null,
        skills,
        role_families: roleFamilies,
        seniority: profile.seniority,
        countries,
        remote_ok: profile.remote_ok,
        embedding,
      },
    };
  }

  /**
   * match-jobs filters -> { ok, filters, min_score } or errors.
   * `filters` is the p_filters object; min_score goes to p_min_score.
   */
  function readFilters(filters) {
    return readFeedFilters(filters, scoring);
  }

  return { buildProfile, validateProfile, readFilters, readResume, knownSkills, knownFamilies };
}

/**
 * @param {unknown} filters { min_score, remote_only, countries, posted_within_days }
 * @param {{ min_score: number }} scoring
 * @returns {{ ok: true, min_score: number, filters: object } | { ok: false, errors: string[] }}
 */
export function readFeedFilters(filters, scoring) {
  const source = filters === undefined || filters === null ? {} : filters;
  if (!isObject(source)) return { ok: false, errors: ['filters must be an object'] };
  const errors = [];

  let minScore = scoring?.min_score ?? 50;
  if (source.min_score !== undefined && source.min_score !== null) {
    if (!Number.isInteger(source.min_score) || source.min_score < 50 || source.min_score > 100) {
      errors.push('filters.min_score must be a whole number from 50 to 100');
    } else {
      minScore = source.min_score;
    }
  }

  let remoteOnly = false;
  if (source.remote_only !== undefined && source.remote_only !== null) {
    if (typeof source.remote_only !== 'boolean') errors.push('filters.remote_only must be true or false');
    else remoteOnly = source.remote_only;
  }

  const countries = readCountries(source.countries, 'filters.countries', errors);

  let postedWithin = null;
  if (source.posted_within_days !== undefined && source.posted_within_days !== null) {
    if (!POSTED_WITHIN.includes(source.posted_within_days)) errors.push('filters.posted_within_days must be 7, 30 or null');
    else postedWithin = source.posted_within_days;
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    min_score: minScore,
    filters: { remote_only: remoteOnly, countries, posted_within_days: postedWithin },
  };
}

export default createFeedProfileService;
