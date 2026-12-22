import { ROLES } from './data/roles.js';
import { SKILLS } from './data/skills.js';

// A normalised title holds only letters, digits and + # . & ' besides spaces, so a word character is any other.
const W = "[^ +#.&']";
const norm = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[^\p{L}\p{N}+#.&']+/gu, ' ').trim();

// Term -> RegExp source on a normalised title; null for an empty term, which never matches.
function src(raw) {
  const m = /^(word|stem):(.*)$/s.exec(raw.trim());
  const x = norm(m ? m[2] : raw);
  if (!x) return null;
  const kind = m ? m[1] : /^\p{L}{2,3}$/u.test(x) ? 'word' : 'plain';
  const e = x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return kind === 'plain' ? e : `(?<!${W})${e}${kind === 'word' ? `(?!${W})` : ''}`;
}

// Any of exprs matches; single terms share one alternation, `a + b` entries stay predicates.
function group(exprs) {
  const one = [], many = [];
  for (const e of exprs) {
    const s = e.split(' + ').map(src);
    if (s.length === 1) { if (s[0]) one.push(s[0]); }
    else if (!s.includes(null)) { const rs = s.map((x) => new RegExp(x)); many.push((t) => rs.every((r) => r.test(t))); }
  }
  const rx = one.length && new RegExp(one.join('|'));
  return (t) => (rx && rx.test(t)) || many.some((f) => f(t));
}

function build({ positive = [], negative = [] }) {
  const plain = [], cond = [];
  for (const n of negative) {
    const [block, exc] = n.split(' unless ');
    if (exc === undefined) { plain.push(n); continue; }
    const b = group([block]), x = group(exc.split('|'));
    cond.push((t) => b(t) && !x(t));
  }
  const pos = group(positive), neg = group(plain);
  return (t) => pos(t) && !neg(t) && !cond.some((f) => f(t));
}

export function compileTitleFilter(spec) {
  const f = build(spec);
  return (title) => typeof title === 'string' && title !== '' && f(norm(title));
}

const compiled = ROLES.map((r) => [r.id, build(r.titles)]);

export function classifyTitle(title) {
  if (typeof title !== 'string' || title === '') return [];
  const t = norm(title);
  return compiled.filter(([, f]) => f(t)).map(([id]) => id);
}

const TESTER = compileTitleFilter({ positive: ['test engineer', 'testing engineer', 'quality engineer', 'quality analyst', 'quality assurance'] });
const PERF = compileTitleFilter({ positive: ['performance engineer'] });
// Tools decide: hardware postings name test automation, test plans or bug tracking too. cypress is left out on purpose (also a chip maker and a town).
const TOOLS = new Set(['selenium', 'playwright', 'appium', 'rest_assured', 'testng', 'postman', 'jmeter', 'k6', 'bdd_cucumber']);
const TESTING = new Set(SKILLS.filter((s) => s.category === 'testing').map((s) => s.id));
const GROUP_OF = new Map(ROLES.map((r) => [r.id, r.group]));

// classifyTitle, with the skills settling the titles that are software QA in one company and hardware or quality control in the next.
export function classifyWithSkills(title, skills) {
  const ids = classifyTitle(title);
  const have = Array.isArray(skills) ? skills.filter((s) => typeof s === 'string') : [];
  if (TESTER(title) && (have.some((s) => TOOLS.has(s)) || have.filter((s) => TESTING.has(s)).length >= 3)) {
    const out = ids.filter((id) => id !== 'hardware_engineer' && id !== 'quality_control');
    return out.some((id) => GROUP_OF.get(id) === 'qa') ? out : [...out, 'qa_engineer'];
  }
  if (PERF(title) && have.some((s) => s === 'jmeter' || s === 'k6') && !ids.includes('performance_tester')) return [...ids, 'performance_tester'];
  return ids;
}
