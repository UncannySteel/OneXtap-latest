// The text that gets embedded, for jobs and for resumes (docs/plans/active/
// job-feed.md, "Embedding input"). Pure: imports nothing.
//
// Layout, the same for both so the two vectors live in one space:
//   job:    "{title}. Seniority: {seniority}. Skills: {labels, comma-separated}. {description}"
//   resume: "{up to 3 recent titles joined ' / '}. Seniority: {seniority}. Skills: {labels}. {summary, else bullets}"
// Whitespace is collapsed and the result is cut to max_chars at a word
// boundary (gte-small reads at most 512 tokens, so the tail would be lost
// anyway). A job's description starts at the first role-section heading
// ("About the role", "Responsibilities" ...) when one begins within the first
// start_window of the text, so company boilerplate does not crowd out the
// role. A heading counts only where it starts a line or follows sentence
// punctuation, so "...and your role in this" mid-sentence does not.
//
// compileEmbedding(config.embedding) validates matching/config/embedding.json
// and throws 'embedding.json: <reason>'. The text functions never throw: odd
// input (non-strings, missing fields) gives a shorter text, possibly "".
//
// Resume text passes through here on its way to the embed function; nothing
// in this file stores or logs it (CLAUDE.md rule 8).

const RECENT_TITLES = 3;

function fail(reason) {
  throw new Error(`embedding.json: ${reason}`);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function compileEmbedding(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) fail('must be an object');
  const { version, model, max_chars: maxChars, start_window: startWindow } = config;
  if (!Number.isInteger(version) || version < 1) fail('version must be a positive integer');
  if (typeof model !== 'string' || !model.trim()) fail('model must be a non-empty string');
  if (!Number.isInteger(maxChars) || maxChars < 200 || maxChars > 8000) {
    fail('max_chars must be an integer from 200 to 8000');
  }
  if (typeof startWindow !== 'number' || !Number.isFinite(startWindow) || startWindow < 0 || startWindow > 1) {
    fail('start_window must be a number from 0 to 1');
  }
  const list = config.role_section_headings;
  if (!Array.isArray(list)) fail('role_section_headings must be a list');
  const headings = [];
  for (const h of list) {
    if (typeof h !== 'string' || !h.trim()) fail('role_section_headings must hold non-empty strings');
    headings.push(h.trim().replace(/\s+/g, ' ').toLowerCase());
  }
  let headingRe = null;
  if (headings.length > 0) {
    // Longest first; a space matches any whitespace run; ' matches ’ too.
    const alternatives = [...new Set(headings)]
      .sort((a, b) => b.length - a.length)
      .map((h) => escapeRe(h).replace(/ /g, '\\s+').replace(/'/g, "['\u2019]"))
      .join('|');
    headingRe = new RegExp(
      `(?<=^[ \\t]*|[\\r\\n][ \\t]*|[.!?:;][ \\t]+)(?:${alternatives})(?![A-Za-z0-9])`,
      'gi',
    );
  }
  return { version, model: model.trim(), maxChars, startWindow, headings, headingRe };
}

const str = (v) => (typeof v === 'string' ? v : '');
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : []);
const collapse = (s) => s.replace(/\s+/g, ' ').trim();

// Cut to at most `max` characters, at a word boundary when one exists in the
// back half of the cut.
function cut(text, max) {
  if (text.length <= max) return text;
  if (/\s/.test(text[max])) return text.slice(0, max).trimEnd();
  const head = text.slice(0, max);
  const space = head.lastIndexOf(' ');
  return (space > max / 2 ? head.slice(0, space) : head).trimEnd();
}

function roleSection(description, compiled) {
  const { headingRe, startWindow } = compiled;
  if (!headingRe || !description) return description;
  const limit = startWindow * description.length;
  headingRe.lastIndex = 0;
  for (const m of description.matchAll(headingRe)) {
    if (m.index >= limit) break;
    return description.slice(m.index);
  }
  return description;
}

function assemble(lead, body, compiled) {
  const text = collapse([...lead, body].filter(Boolean).join(' '));
  return cut(text, compiled.maxChars);
}

function leadParts(first, seniority, skillLabels) {
  const parts = [];
  if (first) parts.push(`${first.replace(/[.\s]+$/, '')}.`);
  const level = collapse(str(seniority));
  if (level) parts.push(`Seniority: ${level}.`);
  const labels = strings(skillLabels).map(collapse).filter(Boolean);
  if (labels.length > 0) parts.push(`Skills: ${labels.join(', ')}.`);
  return parts;
}

export function jobEmbeddingText(job, compiled) {
  const { title, seniority, skillLabels, description } = job ?? {};
  const lead = leadParts(collapse(str(title)), seniority, skillLabels);
  return assemble(lead, roleSection(str(description), compiled), compiled);
}

export function resumeEmbeddingText(resume, compiled) {
  const { titles, seniority, skillLabels, summary, bullets } = resume ?? {};
  const first = strings(titles).slice(0, RECENT_TITLES).map(collapse).join(' / ');
  const lead = leadParts(first, seniority, skillLabels);
  const s = collapse(str(summary));
  return assemble(lead, s || strings(bullets).map(collapse).join(' '), compiled);
}
