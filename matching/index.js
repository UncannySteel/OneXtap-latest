// Entry point of the job-feed matching dictionaries: reads the JSON configs
// in matching/config/ and builds the extractor the collector and the server
// call.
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
// Embedding (matching/embedText.js, config/embedding.json): the extractor also
// returns `labels` (Map skill id -> label), jobEmbeddingText(job, extracted)
// with job = { title, description_text } and extracted = extractJob's result,
// resumeEmbeddingText(resume, extracted) with resume = { titles, summary,
// bullets }, `embeddingVersion` = `s<skills>.l<seniority>.e<embedding versions>:<model>`
// and embeddingKey(contentHash) = `${contentHash}:${embeddingVersion}`, which
// is what jobs.embedding_key stores: change the skills or seniority version,
// the embedding layout or the model and every job is re-embedded (a role
// family edit does not change the text, so it does not). config.scoring
// (scoring.json) is only read here; matching/scoring.js compiles it.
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
import { compileEmbedding, jobEmbeddingText, resumeEmbeddingText } from './embedText.js';
import { compileSeniority, jobSeniority, resumeSeniority } from './seniority.js';

export const DEFAULT_CONFIG_DIR = fileURLToPath(new URL('./config/', import.meta.url));
const FILES = {
  skills: 'skills.json',
  role_families: 'role_families.json',
  seniority: 'seniority.json',
  embedding: 'embedding.json',
  scoring: 'scoring.json',
};
const RECENT_TITLES = 3;

// The default directory is read through `new URL('./config/<name>',
// import.meta.url)`, written out, because that is the form Vercel's file
// tracer (@vercel/nft) follows: the server's feed routes load these files in
// a serverless function, and a path built from a variable would leave them
// out of the bundle. (server/jobs/prompts/index.js does the same.)
function readJson(dir, name) {
  const isDefault = dir === DEFAULT_CONFIG_DIR;
  const path = isDefault
    ? fileURLToPath(new URL(`./config/${name}`, import.meta.url))
    : `${String(dir).replace(/[\\/]+$/, '')}/${name}`;
  let raw;
  try {
    raw = isDefault ? readFileSync(new URL(`./config/${name}`, import.meta.url), 'utf8') : readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`${name}: cannot read ${path}: ${err.code ?? err.message}`, { cause: err });
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`${name}: ${path} is not valid JSON: ${err.message}`, { cause: err });
  }
}

/** Reads and validates the configs. Returns { skills, role_families, seniority, embedding, scoring }. */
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
    embedding: compileEmbedding(config?.embedding),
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

  const labels = new Map([...compiled.skills.skills.values()].map((s) => [s.id, s.label]));
  const labelsOf = (extracted) => {
    const ids = Array.isArray(extracted?.skills) ? extracted.skills : [];
    return ids.map((id) => labels.get(id)).filter((l) => typeof l === 'string');
  };
  // Only what shapes the embedded text: skills (their labels) and seniority go
  // into it, role families do not, so a family-rule edit re-embeds nothing.
  const embeddingVersion = `s${compiled.skills.version}.l${compiled.seniority.version}.e${compiled.embedding.version}:${compiled.embedding.model}`;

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

  return {
    extractJob,
    extractResume,
    version,
    labels,
    // The role picker's families in config order. Role families are in neither
    // the job text nor the embedding key.
    families: compiled.roles.picker.map((f) => ({ ...f })),
    embeddingVersion,
    embeddingKey: (contentHash) => `${contentHash}:${embeddingVersion}`,
    jobEmbeddingText(job, extracted) {
      return jobEmbeddingText({
        title: job?.title,
        seniority: extracted?.seniority,
        skillLabels: labelsOf(extracted),
        description: job?.description_text,
      }, compiled.embedding);
    },
    resumeEmbeddingText(resume, extracted) {
      return resumeEmbeddingText({
        titles: resume?.titles,
        seniority: extracted?.seniority,
        skillLabels: labelsOf(extracted),
        summary: resume?.summary,
        bullets: resume?.bullets,
      }, compiled.embedding);
    },
  };
}
