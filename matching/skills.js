// Free text -> skill ids for the job feed.
//
// Dictionary: matching/config/skills.json ({ id, label, category, synonyms,
// exact?, context?, not_before? } per skill). Pure: imports nothing, so a
// later phase can bundle it for the website.
//
// extractSkills algorithm. Compile builds three tries over the vocabulary:
//   synonyms  lowercase, matched against the lowercased text
//   exact     case-sensitive (words that are also English: "React", "Swift")
//   context   case-sensitive one-letter-ish tokens ("Go", "R", "C")
// In a synonym every run of spaces and hyphens is one separator that matches
// any run of whitespace or hyphens ("react native" ~ "React-Native").
//  1. One left-to-right scan. A match may start where the previous character
//     is not [A-Za-z0-9_] and ends where the next is not [A-Za-z0-9_+#], so
//     "Java" is not found in "JavaScript" nor ".NET" in "ASP.NET", and "C++" /
//     "C#" end cleanly. At each start the synonym and exact tries are walked
//     and the longest match wins; the scan resumes after it, so matches never
//     overlap ("React Native" is not also "React"). A literal listed under
//     two skills ("c/c++") yields both. A skill's `not_before` words cancel a
//     match they follow ("Excel in", "React to").
//  2. A context token ("Go") that no longer match covers is held back, and
//     counts only in programming context: (a) next to a language (or
//     framework) skill in a list ("Java, Go or Rust", "Python/R"), (b) followed
//     by a context word ("Go developer", "R packages"), (c) after "in", "with",
//     "using", "written in", "learn" and the like, or (d) alone in parentheses
//     after an engineering word ("Backend Engineer (Go)"). It must not be glued to [A-Za-z0-9_+#&-] on
//     its right, so "Go-to-market", "R&D" and "C-level" never count. Lists
//     chain ("Python, Go, R"), so (a) repeats until nothing changes.
//  3. Result: unique ids, most frequent first, then first position.
//
// extractSkills never throws and returns [] for non-string input. compileSkills
// throws an Error naming skills.json and the reason on a malformed config.

const FILE = 'skills.json';
const MAX_TEXT = 300_000;
const ID_RE = /^[a-z][a-z0-9_]*$/;

// Words that make a following context token a programming one.
const CONTEXT_WORDS = new Set([
  'developer', 'developers', 'engineer', 'engineers', 'engineering', 'programmer', 'programmers',
  'programming', 'language', 'languages', 'lang', 'services', 'service', 'microservices', 'backend',
  'code', 'codebase', 'codebases', 'concurrency', 'goroutines', 'libraries', 'library', 'packages',
  'package', 'studio', 'shiny', 'markdown', 'stack', 'ecosystem', 'runtime', 'applications',
  'application', 'apps', 'projects', 'modules', 'toolchain', 'compiler', 'scripts', 'scripting', 'experience', 'expertise', 'proficiency', 'skills', 'knowledge',
]);
// After one of these a context token is a technology ("experience with Go").
const PREP_RE =
  /(?:\b(?:in|with|using|via|including|like|use|uses|used|on|learn|learning|write|writing|know|knowing)|\bsuch as|\be\.g\.?|\b(?:knowledge|proficiency|understanding|expertise|mastery|command|fluency|usage|use) of|\blanguages?\s*:?|\bstack\s*:?)\s+$/i;
// A context token before one of these is English, not code ("in C suite").
// "(Go)" after one of these words is the language.
const PAREN_RE = /\b(?:engineer|engineers|developer|developers|programmer|language|languages|backend|programming|stack)\b[^()]{0,20}\($/i;
const DENY_AFTER = new Set(['suite', 'level', 'levels', 'round', 'rounds', 'executive', 'executives', 'funding']);
// What may sit between list items: , / | ; & + and "and" / "or".
const SEP_RE = /^\s*(?:(?:,|\/|\||;|&|\+)\s*|(?:,\s*)?(?:and|or|and\/or)\s+)$/i;

// Categories whose skills may sit next to a context token in a list.
const LISTABLE = new Set(['language', 'backend', 'frontend', 'mobile']);

// ---------------------------------------------------------------- chars

const isWord = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const isEndGlue = (c) => isWord(c) || c === 43 || c === 35; // + #
// Also glued to a token: & and any hyphen or dash ("C-level", "C\u2011level").
const isCtxGlue = (c) => isEndGlue(c) || c === 38 || c === 45 || (c >= 0x2010 && c <= 0x2014);
const isSpace = (c) => c === 32 || (c >= 9 && c <= 13) || c === 160;
const isSep = (c) => isSpace(c) || c === 45 || c === 0x2010 || c === 0x2011;
const isStart = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 46;
const SEP = 32;

// ------------------------------------------------------------------ trie

const node = () => ({ next: new Map(), ids: null });

function insert(root, literal, id, keepCase) {
  let s = keepCase ? literal : literal.toLowerCase();
  s = s.trim().replace(/[\s-]+/g, ' ');
  let cur = root;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    let child = cur.next.get(c);
    if (!child) {
      child = node();
      cur.next.set(c, child);
    }
    cur = child;
  }
  if (!cur.ids) cur.ids = [];
  if (!cur.ids.includes(id)) cur.ids.push(id);
}

// Longest match of the trie at s[i...], or null. `end` is exclusive.
function longest(root, s, i, n) {
  const first = root.next.get(s.charCodeAt(i));
  if (!first) return null;
  let cur = root;
  let j = i;
  let best = null;
  while (j < n) {
    const c = s.charCodeAt(j);
    let child;
    if (isSep(c)) {
      child = cur.next.get(SEP);
      if (!child) break;
      while (j < n && isSep(s.charCodeAt(j))) j += 1;
    } else {
      child = cur.next.get(c);
      if (!child) break;
      j += 1;
    }
    cur = child;
    if (cur.ids && (j >= n || !isEndGlue(s.charCodeAt(j)))) best = { end: j, ids: cur.ids };
  }
  return best;
}

// ---------------------------------------------------------------- compile

function fail(why) {
  throw new Error(`${FILE}: ${why}`);
}

const nonEmptyStrings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() !== '');

export function compileSkills(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) fail('top level must be an object');
  if (!Number.isInteger(config.version) || config.version < 1) fail('"version" must be a positive integer');
  if (!Array.isArray(config.skills) || config.skills.length === 0) fail('"skills" must be a non-empty array');

  const ci = node();
  const exact = node();
  const context = new Map(); // token -> ids
  const skills = new Map(); // id -> { id, label, category }
  const notBefore = new Map(); // id -> RegExp (anchored at the text after the match)
  const listable = new Set(); // skills that make a neighbouring "Go" a language

  for (const [index, s] of config.skills.entries()) {
    const at = `skills[${index}]`;
    if (!s || typeof s !== 'object' || Array.isArray(s)) fail(`${at} must be an object`);
    if (typeof s.id !== 'string' || !ID_RE.test(s.id)) fail(`${at} id ${JSON.stringify(s.id)} must be snake_case [a-z0-9_]`);
    if (skills.has(s.id)) fail(`duplicate skill id "${s.id}"`);
    if (typeof s.label !== 'string' || !s.label.trim()) fail(`skill "${s.id}" needs a label`);
    if (typeof s.category !== 'string' || !s.category.trim()) fail(`skill "${s.id}" needs a category`);
    if (!nonEmptyStrings(s.synonyms)) fail(`skill "${s.id}": synonyms must be an array of non-empty strings`);
    for (const key of ['exact', 'context', 'not_before']) {
      if (s[key] !== undefined && !nonEmptyStrings(s[key])) fail(`skill "${s.id}": ${key} must be an array of non-empty strings`);
    }
    const exactForms = s.exact ?? [];
    const contextForms = s.context ?? [];
    if (s.synonyms.length + exactForms.length + contextForms.length === 0) {
      fail(`skill "${s.id}" has no synonyms, exact or context forms`);
    }
    for (const t of contextForms) {
      if (!/^[A-Za-z]{1,6}$/.test(t)) fail(`skill "${s.id}": context token ${JSON.stringify(t)} must be 1-6 letters`);
    }
    skills.set(s.id, { id: s.id, label: s.label, category: s.category });
    if (LISTABLE.has(s.category)) listable.add(s.id);
    for (const syn of s.synonyms) insert(ci, syn, s.id, false);
    for (const syn of exactForms) insert(exact, syn, s.id, true);
    for (const t of contextForms) {
      const ids = context.get(t) ?? [];
      if (!ids.includes(s.id)) ids.push(s.id);
      context.set(t, ids);
    }
    if (s.not_before?.length) {
      const words = s.not_before.map((w) => w.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      notBefore.set(s.id, new RegExp(`^\\s+(?:${words.join('|')})(?![A-Za-z0-9_])`, 'i'));
    }
  }
  return { version: config.version, ids: new Set(skills.keys()), skills, listable, ci, exact, context, notBefore };
}

// ---------------------------------------------------------------- extract

const lowerSameLength = (text) => {
  const low = text.toLowerCase();
  if (low.length === text.length) return low;
  let out = '';
  for (const ch of text) {
    const l = ch.toLowerCase();
    out += l.length === ch.length ? l : ch;
  }
  return out;
};

// Drops the ids whose `not_before` words follow the match.
function allowed(ids, text, end, compiled) {
  if (compiled.notBefore.size === 0) return ids;
  let tail = null;
  let kept = ids;
  for (const id of ids) {
    const re = compiled.notBefore.get(id);
    if (!re) continue;
    tail ??= text.slice(end, end + 40);
    if (re.test(tail)) kept = kept.filter((x) => x !== id);
  }
  return kept;
}

function contextWordAfter(text, end) {
  const m = /^\s+([A-Za-z]+)/.exec(text.slice(end, end + 40));
  return m ? m[1].toLowerCase() : '';
}

export function extractSkills(text, compiled) {
  if (typeof text !== 'string' || !text || !compiled) return [];
  const src = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
  const low = lowerSameLength(src);
  const n = src.length;
  const items = []; // in text order: { start, end, ids, ctx }

  let i = 0;
  while (i < n) {
    const c = src.charCodeAt(i);
    if (!isStart(c) || (i > 0 && isWord(src.charCodeAt(i - 1)))) {
      i += 1;
      continue;
    }
    let best = longest(compiled.ci, low, i, n);
    const e = longest(compiled.exact, src, i, n);
    if (e && (!best || e.end > best.end)) best = e;
    if (best) {
      const ids = allowed(best.ids, src, best.end, compiled);
      if (ids.length) {
        items.push({ start: i, end: best.end, ids, ctx: false });
        i = best.end;
        continue;
      }
    }
    if (compiled.context.size && c >= 65) {
      let k = i;
      while (k < n && k - i < 7) {
        const d = src.charCodeAt(k);
        if (!((d >= 65 && d <= 90) || (d >= 97 && d <= 122))) break;
        k += 1;
      }
      const ids = compiled.context.get(src.slice(i, k));
      const prev = i > 0 ? src.charCodeAt(i - 1) : 0;
      if (ids && (k >= n || !isCtxGlue(src.charCodeAt(k))) && prev !== 46 && prev !== 38) {
        items.push({ start: i, end: k, ids, ctx: true, pending: true });
      }
    }
    i += 1;
  }

  resolveContext(items, src, compiled);

  const stats = new Map(); // id -> { count, first }
  for (const it of items) {
    if (it.pending) continue;
    for (const id of it.ids) {
      const s = stats.get(id);
      if (s) s.count += 1;
      else stats.set(id, { count: 1, first: it.start });
    }
  }
  return [...stats.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].first - b[1].first)
    .map(([id]) => id);
}

function resolveContext(items, src, compiled) {
  if (!items.some((it) => it.pending)) return;
  const isLanguage = (it) => !!it && !it.pending && it.ids.some((id) => compiled.listable.has(id));
  const accept = (it) => {
    it.pending = false;
  };
  // Rules (b) and (c) look only at the text around the token.
  for (const it of items) {
    if (!it.pending) continue;
    const after = contextWordAfter(src, it.end);
    if (CONTEXT_WORDS.has(after)) {
      accept(it);
    } else if (PREP_RE.test(src.slice(Math.max(0, it.start - 30), it.start)) && !DENY_AFTER.has(after)) {
      accept(it);
    } else if (src[it.start - 1] === '(' && PAREN_RE.test(src.slice(Math.max(0, it.start - 45), it.start))) {
      accept(it);
    }
  }
  // Rule (a): next to a language in a list. Repeats while a token is accepted,
  // so "Python, Go, R" resolves in either direction.
  let changed = true;
  while (changed) {
    changed = false;
    for (let k = 0; k < items.length; k += 1) {
      const it = items[k];
      if (!it.pending) continue;
      const prev = items[k - 1];
      const next = items[k + 1];
      if (
        (isLanguage(prev) && SEP_RE.test(src.slice(prev.end, it.start))) ||
        (isLanguage(next) && SEP_RE.test(src.slice(it.end, next.start)))
      ) {
        accept(it);
        changed = true;
      }
    }
  }
}
