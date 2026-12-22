// Job description text -> required / preferred skills, minimum years, degree.
// Lines get a kind from the last heading (intro, must, pref, duties, skip); see parseRequirements.

import { findSkills } from './skills.js';
import { SKILLS } from './data/skills.js';

const wrap = (s) => new RegExp(String.raw`^(?:${s})(?:\s*\([^)]*\))?$`, 'i');
const KINDS = [
  ['pref', wrap(String.raw`(?:preferred|desired|desirable|bonus|additional|extra)(?:\s+(?:qualifications?|skills?|experience|requirements?|points?|attributes?|knowledge|credit))*|(?:the\s+)?(?:nice|good)[- ]to[- ]haves?(?:\s+\w+)?|pluses|plus|what will (?:set you apart|make you stand out)|even better if`)],
  ['must', wrap(String.raw`(?:(?:job|key|basic|minimum|core|technical|essential|required|mandatory)\s+)?(?:requirements?|qualifications?|skills?|experience|knowledge)(?:\s+(?:and|&|\/)\s+\w+){0,2}|required|essential|education(?:\s+(?:and|&)\s+\w+)?|must[- ]haves?|what you(?:'ll| will)? (?:need|bring|have)|(?:what|who) we(?:'re| are) looking for|who you are|you have|you are|about you|your (?:profile|background|experience|skills)|what it takes|we'd love to hear from you if|you might be a (?:great )?fit if|(?:the )?ideal candidate|knowledge[,/ ]+skills[,/ ]+(?:and )?abilities`)],
  ['duties', wrap(String.raw`(?:(?:key|main|core|primary|job)\s+)?(?:responsibilit(?:y|ies)|duties)(?:\s+(?:and|&)\s+\w+)?|what you(?:'ll| will) (?:do|be doing)|(?:the|your) role|about the (?:role|job|position|opportunity)|your (?:impact|mission)|day[- ]to[- ]day|in this role.*|the opportunity`)],
  ['skip', wrap(String.raw`about (?:us|the company|the team|[\w&.' -]{1,30})|who we are|our (?:mission|story|values|culture|team|company|benefits|commitment)(?:\s+\w+)?|(?:benefits?|perks?|compensation|salary)(?:[\s&/,-]+\w+){0,3}|pay range|what we offer|what's in it for you|why [\w&.' -]{1,30}|equal opportunity.*|eeo.*|diversity.*|how to apply|(?:interview|hiring|application|recruitment) process|(?:legal|privacy|accommodations?|disclaimer).*|(?:work )?locations?`)],
];
const BULLET = /^\s*[•·▪◦*–-]+\s*/;
const DIRTY = /[#*_\u0080-\uffff]/;
const CLEAN = /[#*_\p{Extended_Pictographic}️]/gu;
const CUT = /[.;](?:\s|$)/g;
const PREF_WORDS = String.raw`preferred|nice[- ]to[- ]haves?|bonus|ideally|desirable|advantageous|a plus|not (?:strictly )?(?:required|necessary)`;
const PREFLINE = new RegExp(String.raw`\b(?:${PREF_WORDS})\b|\(plus\)`, 'i');
const PAREN = new RegExp(String.raw`\([^()]*\b(?:${PREF_WORDS})\b[^()]*\)`, 'gi'); // "(CPA a plus)" demotes only itself
const BUL = /^\s*(?:[•·▪◦]|[-–*]\s)/;
// Loose headings (non-bullet short lines): a keyword anywhere, tested pref, skip, duties, must.
const PREF_L = /prefer|nice (?:to have|if)|\bbonus|desirable|desired|\bplus(?:es)?\b|good to have|even better|great if you|extra credit|stand out|set you apart|would be nice|we'd love it if|not required/i;
const SKIP_L = /\babout (?:us|the company)\b|\babout (?!you\b|the (?:role|job|position|team you))\w+|who we are|\bour (?:mission|values|culture|story|commitment|perks|benefits)|\bbenefits\b|\bperks\b|compensation|salary|pay (?:range|transparency)|equal opportunity|\beeo\b|diversity|privacy|how to apply|(?:hiring|interview|application) process|what we offer|what's in it for you|\bwhy \w+|employment type|\blocations?\b|physical (?:requirements|demands|side)|(?:work|environmental) (?:environment|conditions)|\btravel\b|accommodation|disclaimer|\bvisa\b|fraud|recruiting agencies|how it works|what success looks like|first 90 days/i;
const DUTY_L = /responsibilit|duties|what you'll (?:do|be doing|accomplish|own)|you will be doing|essential functions|\babout the (?:role|job|position|opportunity)|\bthe role\b|your (?:impact|mission)|day[- ]to[- ]day|job description|the opportunity|^(?!.*(?:need|require)).*in this role/i;
const MUST_L = /require|qualifications|must[- ]haves?|\bskills?\b|competenc(?:y|ies)|^experience\b|(?:work|relevant|professional|related|technical|prior|industry|minimum|required) experience$|knowledge|abilities|education|expertise|your (?:profile|background)|looking for|\byou(?:'ll| will)? (?:need|bring|have)|need from you|expect you to|who you are|about you|\byou are\b|ideal candidate|fit if|what excites us|what it takes/i;
const LEAD = /^(?:requirements?|qualifications?|responsibilit\w*|preferred|desired|minimum|required|basic)\b/i;
const looseKind = (h) => PREF_L.test(h) ? 'pref' : SKIP_L.test(h) ? 'skip' : DUTY_L.test(h) ? 'duties' : MUST_L.test(h) ? 'must' : null;
const CLAUSE_ALT = /\bone of\b|\bone or more of\b|\bat least one\b|\bany of\b|\bor (?:similar|comparable|another|equivalent(?!\s+(?:experience|education|work|practical|professional|degree|training)))/i;
const TRIG = /\b(?:such as|e\.g\.?|for example|(?:tools|languages|frameworks|platforms|technologies|systems|software|libraries|databases)[\s,]+(?:like|including))\b|\(\s*like\b/i;
const JOINT = /^\s*(?:[,/|]\s*)?(or\s+)?$/i;

const W = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen'.split(' ');
const N = String.raw`(?:\d{1,2}|${W.join('|')})(?:\s*\(\d+\))?`;
const YEARS = new RegExp(String.raw`(?<![\d.])\b(\d{1,2}|${W.join('|')})(?:\s*\(\d+\))?(?:\s*(?:[-–—]|to)\s*${N})?(?:\s*\+|\s+or more|\s+plus)?\s*(?:years?|yrs?)\b(?!\s*(?:of age|old|ago|running|vesting|degree|contract|term))`, 'gi');
const ALT = /\bor(?:\s+\w+){0,2}\s*$|bachelor|master|ph\.?d|\bdegree|\b[BM]\.?[SA]\b/i;
const YR = /\b(?:years?|yrs?)\b/i;
const AFTER = /^\s*(?:(?:in|of|as|working)\b|\w+ing\b)/i;
const NOT_EXP = /\b(?:last|past|previous|next|over the)\s*$/i;
const SPEC = /^\s*(?:of\s+)?(?:(?:hands-on|hands on|professional|relevant|proven)\s+)*(?:experience\s+)?(?:in|with|using|of|as)\s+/i;
const GENERAL = /\b(?:engineering|development|industry|role|field|sales|marketing|management|design|operations|support|accounting|finance|recruiting|customer|consulting|research|analysis|assurance|related|similar|professional experience|work experience)\b/i;

const LEVELS = ['bachelor', 'master', 'phd'];
const BACH = /\bbachelor|\bb\.?sc\b|\bb\.?tech\b|\bb\.?comm?\b|\bb\.?eng\b|\bundergraduate degree|\bcollege degree|\b(?:4|four)[- ]year (?:college |university )?degree/i;
const MAST = /\bmaster(?:'s|s)\b|\bmaster (?:of|degree)\b|\bm\.?sc\b|\bmba\b|\bm\.?tech\b|\bm\.?comm?\b|\bm\.?eng\b/i;
const PHD = /\bph\.?d\b|\bdoctorate\b|\bdoctoral\b/i;
const TWO = /\b(?:B\.?[SAE]|M\.?[SA]|B(?:BA|CA|FA)|M(?:CA|FA))\.?(?!\w)/g; // uppercase and in context: "MS Office", "MFA" must not match
const TWO_BEFORE = /(?:\/\s*|(?:bachelor'?s?|master'?s?|ph\.?d\.?|\b[BM]\.?(?:[SAE]|BA|CA|FA)\.?)\s*(?:,|or|and|\/)\s*)$/i;
const TWO_AFTER = /^\s*(?:\/|degree\b|in\b|(?:,|or|and)\s+(?:bachelor|master|ph\.?d|doctorate|[BM]\.?(?:[SAE]|BA|CA|FA)\b))/i;

const norm = (t) => t.replace(/[‘’]/g, "'");
const uniq = (a) => [...new Set(a)];
const bounds = (t) => {
  const out = [];
  let s = 0;
  for (const m of t.matchAll(CUT)) {
    const i = m.index;
    if (m[0][0] === '.' && /\b\w$/.test(t.slice(Math.max(0, i - 2), i))) continue; // "e.g. ", "B.S. " are not sentence ends
    out.push([s, i]);
    s = i + m[0].length;
  }
  out.push([s, t.length]);
  return out;
};
// The line without its "preferred" clauses.
function keep(t) {
  if (!PREFLINE.test(t)) return t;
  const u = t.replace(PAREN, '');
  return bounds(u).map(([s, e]) => u.slice(s, e).replace(/,?\s*\bideally\b.*/i, '')).filter((c) => !PREFLINE.test(c)).join('; ');
}

// One line -> { r: required ids, p: ids that are preferred or alternatives }.
function classify(text) {
  const r = [], p = [];
  const ms = findSkills(text);
  if (!ms.length) return { r, p };
  for (const [cs, ce] of bounds(text)) {
    const g = ms.filter((m) => m.start >= cs && m.start < ce);
    if (!g.length) continue;
    const clause = text.slice(cs, ce);
    const id = clause.search(/\bideally\b/i); // "ideally in B2B": what follows is preferred, what precedes is not
    const head = id < 0 ? clause : clause.slice(0, id);
    const pl = PREFLINE.test(head) && PREFLINE.test(head.replace(PAREN, ''));
    const pr = (id < 0 ? [] : [[cs + id, ce]]).concat(pl || !PREFLINE.test(head) ? [] : [...clause.matchAll(PAREN)].map((x) => [cs + x.index, cs + x.index + x[0].length]));
    const all = CLAUSE_ALT.test(clause);
    const t = TRIG.exec(clause);
    let from = Infinity, to = Infinity;
    if (t) {
      from = cs + t.index + t[0].length;
      if (clause.lastIndexOf('(', t.index) > clause.lastIndexOf(')', t.index)) {
        const c = text.indexOf(')', from);
        if (c >= 0 && c < ce) to = c;
      }
    }
    const alt = g.map((m) => all || (m.start >= from && m.start < to));
    for (let a = 0; a < g.length;) { // a run joined by , / or, with an "or" somewhere, is a choice
      let b = a, or = false;
      for (; b + 1 < g.length; b++) {
        const j = JOINT.exec(text.slice(g[b].end, g[b + 1].start));
        if (!j || !j[0].trim()) break;
        or ||= !!j[1];
      }
      if (or) alt.fill(true, a, b + 1);
      a = b + 1;
    }
    const inside = (m) => pr.some(([a, b]) => m.start >= a && m.start < b);
    // "Java (Kubernetes a plus)": a parenthesis with no skill of its own demotes the skill right before it
    const before = (m) => pr.some(([a, b]) => m.end <= a && !text.slice(m.end, a).trim() && !g.some((x) => x.start >= a && x.start < b));
    g.forEach((m, i) => (pl || alt[i] || inside(m) || before(m) ? p : r).push(...m.ids));
  }
  return { r, p };
}

// A year figure whose years are OF a tool ("2+ years of SQL") says nothing about the job.
// shortcut: only these categories count as "a tool"; finance, marketing, data (excel, analytics) are fields. Upgrade if the dictionary gets a tool flag.
const TOOL_IDS = new Set(SKILLS.filter((x) => /^(?:language|frontend|mobile|backend|testing|cloud|devops|database|ml)$/.test(x.category)).map((x) => x.id));
function toolYears(after) {
  const s = SPEC.exec(after);
  if (!s) return false;
  const t = after.slice(s[0].length, s[0].length + 50);
  return findSkills(t).some((m) => m.ids.some((id) => TOOL_IDS.has(id))) && !GENERAL.test(t);
}

// shortcut: "we have 15 years of experience" (company claims) counts, upgrade if real postings show it.
function lineYears(text) {
  const figs = [];
  if (!YR.test(text)) return null;
  for (const [cs, ce] of bounds(text)) {
    const c = text.slice(cs, ce);
    const exp = /experience/i.test(c);
    for (const m of c.matchAll(YEARS)) {
      const n = +m[1] || W.indexOf(m[1].toLowerCase()) + 1;
      const after = c.slice(m.index + m[0].length);
      if (n > 20 || !(exp || AFTER.test(after)) || NOT_EXP.test(c.slice(0, m.index)) || toolYears(after)) continue;
      figs.push({ n, s: cs + m.index, e: cs + m.index + m[0].length });
    }
  }
  if (!figs.length) return null;
  // Several figures: the lowest only when the line offers alternatives ("7 with a BS or 5 with an MS"), else the first.
  const alt = figs.some((f, i) => i && ALT.test(text.slice(figs[i - 1].e, f.s)));
  return alt ? Math.min(...figs.map((f) => f.n)) : figs[0].n;
}

export function degreeLevels(text) {
  if (typeof text !== 'string') return [];
  const t = norm(text);
  const has = [BACH.test(t), MAST.test(t), PHD.test(t)];
  for (const m of t.matchAll(TWO)) {
    const i = m.index;
    if (TWO_BEFORE.test(t.slice(Math.max(0, i - 25), i)) || TWO_AFTER.test(t.slice(i + m[0].length, i + m[0].length + 40))) {
      has[m[0][0] === 'B' ? 0 : 1] = true;
    }
  }
  return LEVELS.filter((_, i) => has[i]);
}

export function parseRequirements(text) {
  const out = { req: [], pref: [], minYears: null, degree: null };
  if (typeof text !== 'string') return out;
  const lines = [];
  let kind = 'intro', sawMust = false;
  const clean = (t) => (DIRTY.test(t) ? t.replace(CLEAN, '') : t).trim(); // the unicode-property replace is slow
  for (const raw of norm(text).split('\n')) {
    const bullet = BUL.test(raw);
    const line = raw.replace(BULLET, '').trim();
    if (!line) continue;
    const i = line.indexOf(':');
    let body = line, k = null, head = '';
    if ((!bullet || line.endsWith(':')) && line.length <= 100) { // loose: no bullet (or a bullet that is only a colon-ended label), short, no sentence end
      head = clean(line).replace(/\.{3}$/, '…');
      if (!/[.!;]$/.test(head)) {
        head = head.replace(/[:…?\s]+$/, '');
        if (head.length <= 80 && head.split(/\s+/).length <= 8 && !head.includes(':') && !YR.test(head)) {
          k = looseKind(head);
          if (k && !line.endsWith(':') && !LEAD.test(head) && findSkills(head).length) k = null; // a line naming a skill, with no colon, is content unless it opens with a heading word
          if (k) body = '';
        }
      }
    }
    if (!k && (i < 0 ? line.length : i) <= 80) { // strict: the whole phrase, or the part before an inline colon
      head = clean(line.slice(0, i < 0 ? line.length : i));
      k = head.length <= 70 && !head.endsWith('.') && KINDS.find(([, re]) => re.test(head))?.[0];
      if (k) body = i < 0 ? '' : line.slice(i + 1).trim();
    }
    let lk = kind;
    if (k) {
      // "Desired ..." lists the requirements, unless an explicit requirements heading came first
      if (k === 'pref' && /\bdesired\b/i.test(head) && !sawMust) k = 'must';
      if (!bullet || !body) { // an inline heading on a bullet applies to that bullet only
        kind = k;
        sawMust ||= k === 'must' && /requir|qualif|must|minimum|basic/i.test(head);
      }
      lk = k;
    }
    if (!body) continue;
    const last = lines.at(-1);
    if (/^or\s/i.test(body) && last?.kind === lk) last.text += ' ' + body;
    else lines.push({ kind: lk, text: body });
  }
  const used = lines.filter((l) => l.kind !== 'skip');
  const sk = (l) => Object.assign(l, classify(l.text));
  const mustHas = used.filter((l) => l.kind === 'must' || l.kind === 'pref').map(sk).some((l) => l.kind === 'must' && l.r.length);
  for (const l of used) if (l.kind !== 'must' && l.kind !== 'pref') mustHas ? Object.assign(l, { r: [], p: [] }) : sk(l); // intro / duties only matter without a must skill
  const main = (l) => l.kind !== 'pref' && (!mustHas || l.kind === 'must');
  out.req = uniq(used.filter(main).flatMap((l) => l.r));
  out.pref = uniq(used.flatMap((l) => (l.kind === 'pref' ? [...l.r, ...l.p] : main(l) ? l.p : []))).filter((id) => !out.req.includes(id));

  const pools = [used.filter((l) => l.kind === 'must'), used.filter((l) => l.kind === 'intro' || l.kind === 'duties')]
    .map((p) => p.map((l) => keep(l.text)));
  for (const pool of pools) {
    const ys = pool.map(lineYears).filter((y) => y !== null);
    if (out.minYears === null && ys.length) out.minYears = Math.max(...ys);
    const ds = pool.map((t) => LEVELS.indexOf(degreeLevels(t)[0])).filter((d) => d >= 0);
    if (out.degree === null && ds.length) out.degree = LEVELS[Math.min(...ds)];
  }
  return out;
}
