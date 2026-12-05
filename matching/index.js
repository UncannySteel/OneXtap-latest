// Entry point of the job-feed matching dictionaries: reads the three JSON
// configs in matching/config/ and builds the extractor the collector (and,
// later, the server) calls.
//
//   const x = createExtractor(loadMatchingConfig());
//   x.extractJob({ title, description_text, company: { name, slug } })
//     -> { skills, role_families, seniority }
//   x.extractResume({ titles /* most recent first */, years, text })
//     -> { skills, role_families, seniority }
//
// extractJob reads skills from title + "\n" + description after blanking the
// company's own name: every Datadog posting says "Datadog", and requiring it
// would mark every candidate down. Only the name goes, not the skill: an Okta
// posting that asks for SSO still gets `iam`, a GitLab posting that asks for
// Git still gets `git`. The name (also without a trailing "Inc.", "Ltd" ...)
// and the slug are blanked as whole words, case-insensitively, with spaces,
// hyphens and underscores interchangeable; forms shorter than 3 characters
// are left alone. Seniority comes from the title (default "mid" when it
// carries no signal), role families from the title and, for generic titles,
// the skills.
//
// extractResume reads skills from the resume text plus the titles, seniority
// from the most recent title else the years ladder, and role families as the
// union over the three most recent titles (generic titles fall back on the
// resume's skills).
//
// The extract functions never throw on odd input (non-strings give empty
// results). loadMatchingConfig and createExtractor throw, naming the file and
// the reason, on a missing, unparsable or invalid config. This is the only
// file under matching/ that reads the disk; skills.js, roles.js and
// seniority.js are pure.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compileSkills, extractSkills } from './skills.js';
import { compileRoles, roleFamilies } from './roles.js';
import { compileSeniority, jobSeniority, resumeSeniority } from './seniority.js';

export const DEFAULT_CONFIG_DIR = fileURLToPath(new URL('./config/', import.meta.url));
const FILES = { skills: 'skills.json', role_families: 'role_families.json', seniority: 'seniority.json' };
const RECENT_TITLES = 3;

function readJson(dir, name) {
  const path = `${String(dir).replace(/[\\/]+$/, '')}/${name}`;
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`${name}: cannot read ${path}: ${err.code ?? err.message}`, { cause: err });
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`${name}: ${path} is not valid JSON: ${err.message}`, { cause: err });
  }
}

/** Reads and validates the three configs. Returns { skills, role_families, seniority }. */
export function loadMatchingConfig(dir = DEFAULT_CONFIG_DIR) {
  const config = {};
  for (const [key, file] of Object.entries(FILES)) config[key] = readJson(dir, file);
  compileAll(config); // validate now, so a bad file fails at load
  return config;
}

function compileAll(config) {
  const skills = compileSkills(config?.skills);
  return {
    skills,
    roles: compileRoles(config?.role_families, skills),
    seniority: compileSeniority(config?.seniority),
  };
}

const str = (v) => (typeof v === 'string' ? v : '');

const LEGAL_SUFFIX = /[\s,]+(?:inc|incorporated|ltd|limited|llc|plc|gmbh|corp|corporation|co|technologies|pvt)\.?$/i;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// One regex that finds the company's own name in a posting, or null.
function ownNameRe(company) {
  const forms = new Set();
  for (const v of [company?.name, company?.slug]) {
    if (typeof v !== 'string') continue;
    for (const form of [v, v.replace(LEGAL_SUFFIX, '')]) {
      const words = form.trim().split(/[\s_-]+/).filter(Boolean);
      if (words.join('').length >= 3) forms.add(words.map(escapeRe).join('[\\s_-]+'));
    }
  }
  if (forms.size === 0) return null;
  const alternatives = [...forms].sort((a, b) => b.length - a.length).join('|');
  return new RegExp(`(?<![A-Za-z0-9_])(?:${alternatives})(?![A-Za-z0-9_])`, 'gi');
}

export function createExtractor(config) {
  const compiled = compileAll(config);
  const version = `${compiled.skills.version}.${compiled.roles.version}.${compiled.seniority.version}`;

  function extractJob(job) {
    const { title, description_text: description, company } = job ?? {};
    const t = str(title);
    let text = `${t}\n${str(description)}`;
    const own = company && typeof company === 'object' ? ownNameRe(company) : null;
    if (own) text = text.replace(own, ' ');
    const skills = extractSkills(text, compiled.skills);
    return {
      skills,
      role_families: roleFamilies({ title: t, skills }, compiled.roles),
      seniority: jobSeniority(t, compiled.seniority),
    };
  }

  function extractResume(resume) {
    const { titles, years, text } = resume ?? {};
    const list = Array.isArray(titles) ? titles.filter((x) => typeof x === 'string' && x.trim()) : [];
    const skills = extractSkills(`${str(text)}\n${list.join('\n')}`, compiled.skills);
    const families = new Set();
    for (const title of list.slice(0, RECENT_TITLES)) {
      for (const f of roleFamilies({ title, skills }, compiled.roles)) families.add(f);
    }
    return {
      skills,
      role_families: [...families].sort(),
      seniority: resumeSeniority({ titles: list, years }, compiled.seniority),
    };
  }

  return { extractJob, extractResume, version };
}
