import { detectExperience, rowKind } from './experience.js';
import { classifyWithSkills } from './titles.js';
import { ROLES } from './data/roles.js';
import { extractSkills } from './skills.js';
import { parseLocation } from './location.js';
import { degreeLevels } from './requirements.js';

export { detectExperience };

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const list = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === 'object' ? v : {});
const byId = new Map(ROLES.map((r) => [r.id, r]));

function toRow(r) {
  r = obj(r);
  const bullets = list(r.bullets).filter((b) => typeof b === 'string').join('\n');
  return {
    title: str(r.title), company: str(r.company), start: str(r.start) || str(r.startDate), end: str(r.end) || str(r.endDate),
    current: r.isCurrent === true || r.current === true, type: str(r.type), description: str(r.description) || bullets,
  };
}

function assemble(c) {
  return [c.summary, c.skills.join(', '), ...c.experience.flatMap((r) => [r.title, r.company, r.description])].filter(Boolean).join('\n');
}

function candidate(p, extra) {
  const c = {
    experience: list(p.experience).map(toRow).filter((r) => r.title || r.company || r.description),
    skills: list(p.skills).map((s) => str(typeof s === 'string' ? s : obj(s).name)).filter(Boolean),
    education: list(p.education).map((e) => ({ degree: str(obj(e).degree), field: str(obj(e).field) })),
    summary: str(p.summary), text: '', country: null,
  };
  return { ...c, ...extra?.(c) };
}

const firstCountry = (text) => parseLocation({ text }).countries[0] ?? null;

// The resume's text is never read for a country (a title, subtitle or employer's place would be taken for the CV's own):
// Job Match picks the resume's default country from the profile and the phone's calling code instead.
export function fromResume(storedResume) {
  const rec = obj(storedResume);
  const cvText = str(rec.cvText) || str(obj(rec.parsed).cvText);
  return candidate(obj(rec.parsed ?? rec), (c) => ({ text: cvText || assemble(c) }));
}

export function fromProfile(profile) {
  const p = obj(profile);
  const a = obj(p.autofillData ?? p);
  const job = obj(a.currentJob);
  return candidate(a, (c) => {
    const title = str(job.title);
    if (title && !c.experience.some((r) => r.title === title)) {
      c.experience.unshift({ title, company: str(job.company), start: '', end: '', current: true, type: '', description: '' });
    }
    return { experience: c.experience, text: assemble(c), country: firstCountry(str(obj(a.address).country) || str(a.country)) };
  });
}

const LEVEL_WORDS = new Set(['senior', 'sr', 'junior', 'jr', 'lead', 'principal', 'staff', 'intern', 'trainee', 'head', 'chief', 'entry', 'level', 'mid', 'associate', 'i', 'ii', 'iii', 'iv', '1', '2', '3', '4']);
const GLUE = new Set(['of', 'the', 'and', 'for']);

// shortcut: a title with no Latin letters gets the id 'custom_', upgrade when such CVs matter.
function customRole(title) {
  const all = str(title).split(/[,([|@–—]| - | at /i)[0].toLowerCase().match(/[\p{L}\p{N}+#]+/gu) ?? [];
  const kept = all.filter((w) => !LEVEL_WORDS.has(w) && !GLUE.has(w));
  const words = (kept.length ? kept : all).slice(0, 4);
  if (!words.length) return null;
  return {
    id: `custom_${words.join('_').replace(/[^a-z0-9_]/g, '')}`, label: words.map((w) => w[0].toUpperCase() + w.slice(1)).join(' '),
    group: 'other', tier: 'primary', custom: true, filter: { positive: [words.join(' + ')], negative: [] },
  };
}

const ref = (role, tier) => ({ id: role.id, label: role.label, group: role.group, tier, filter: role.titles });
const running = (r) => r.current || /present|current|now/i.test(r.end);

export function buildCandidate(input, overrides = {}) {
  const i = obj(input);
  const o = obj(overrides);
  const rows = list(i.experience).filter((r) => r && typeof r === 'object');
  const detected = detectExperience(rows);
  const mine = new Set(extractSkills([...list(i.skills).map((s) => `using ${s}`), i.summary, ...rows.flatMap((r) => [r.title, r.description]), i.text].filter((s) => typeof s === 'string').join('\n')));

  const ordered = [...rows.filter(running), ...rows.filter((r) => !running(r))].filter((r) => str(r.title));
  const hit = [];
  const interns = [];
  const clubs = [];
  for (const r of ordered) {
    const kind = rowKind(r);
    const found = kind === 'internship' ? interns : kind === 'volunteer' ? clubs : hit;
    for (const id of classifyWithSkills(r.title, [...mine])) if (!found.includes(id)) found.push(id);
  }
  // Jobs first; internships when no job matches; volunteer and club roles only when neither does.
  const ids = [...(hit.length ? hit : interns.length ? interns : clubs), ...list(obj(o.roles).add).filter((id) => byId.has(id))];
  const customs = list(o.customRoles).map(customRole);
  const overlap = (role) => role.skills.filter((s) => mine.has(s)).length;
  // The CV's own titles matched nothing: its latest title stays a role whatever the overrides add.
  if (ordered.length && !hit.length && !interns.length && !clubs.length) {
    customs.unshift(customRole((ordered.find((r) => rowKind(r) !== 'volunteer') ?? ordered[0]).title));
  }
  if (!ordered.length && !ids.length && !customs.length) {
    const best = ROLES.filter((r) => overlap(r) > 0).sort((a, b) => overlap(b) - overlap(a) || overlap(b) / b.skills.length - overlap(a) / a.skills.length)[0];
    if (best) ids.push(best.id);
  }
  const removed = new Set(list(obj(o.roles).remove));
  const primary = [...new Set(ids)].map((id) => ref(byId.get(id), 'primary')).concat(customs.filter(Boolean))
    .filter((r, n, all) => !removed.has(r.id) && all.findIndex((x) => x.id === r.id) === n);

  const tiers = new Map();
  const offer = (id, tier) => { if (tiers.get(id) !== 'secondary') tiers.set(id, tier); };
  for (const p of primary) for (const l of byId.get(p.id)?.related ?? []) if (byId.has(l.id)) offer(l.id, l.tier);
  for (const role of ROLES) if (role.skills.length && overlap(role) >= 3 && overlap(role) >= 0.6 * role.skills.length) offer(role.id, 'adjacent');
  const taken = new Set(primary.map((p) => p.id));
  const related = [...tiers].filter(([id]) => !taken.has(id) && !removed.has(id)).map(([id, tier]) => ref(byId.get(id), tier))
    .sort((a, b) => (a.tier === 'secondary' ? 0 : 1) - (b.tier === 'secondary' ? 0 : 1));

  const levels = degreeLevels(list(i.education).map((e) => `${str(obj(e).degree)} in ${str(obj(e).field)}`).join('\n'));
  return {
    years: o.years ?? detected.years, level: o.level ?? detected.level, detected: { years: detected.years, level: detected.level },
    skills: [...mine], degree: levels.at(-1) ?? null, country: i.country ?? null, roles: { primary, related },
  };
}
