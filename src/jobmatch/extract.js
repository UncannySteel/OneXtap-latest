import { classifyWithSkills } from './titles.js';
import { ROLES, GROUPS } from './data/roles.js';
import { levelFromTitle } from './level.js';
import { parseRequirements } from './requirements.js';
import { parseLocation } from './location.js';
import { detectLanguage } from './language.js';

export const EXTRACTOR_VERSION = '1';

const GROUP_OF = new Map(ROLES.map((r) => [r.id, r.group]));
const str = (v) => (typeof v === 'string' ? v : '');

export function extractJob(job) {
  const { title, descriptionText, locationRaw, workplace, countryHints } = job && typeof job === 'object' ? job : {};
  const t = str(title);
  const d = str(descriptionText);
  const { req, pref, minYears, degree } = parseRequirements(d);
  const roles = classifyWithSkills(t, [...req, ...pref]);
  const used = new Set(roles.map((id) => GROUP_OF.get(id)));
  const groups = roles.length ? GROUPS.filter((g) => used.has(g)) : ['other'];
  const { countries, remote } = parseLocation({ text: str(locationRaw), title: t, countryHints, workplace });
  return { roles, groups, level: levelFromTitle(t), req, pref, minYears, degree, countries, remote, lang: detectLanguage(`${t}\n${d}`) };
}
