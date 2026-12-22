export const LEVELS = ['intern', 'junior', 'mid', 'senior', 'staff', 'principal'];

// Job names whose words ("manager", "staff", "associate", "lead") are not a level.
const ROLE_NOUNS = [
  'product manager', 'program manager', 'project manager', 'technical program manager',
  'technical project manager', 'technical product manager', 'account manager',
  'customer success manager', 'customer support manager', 'partner manager', 'community manager',
  'product marketing manager', 'marketing manager', 'sales manager', 'delivery manager',
  'release manager', 'engagement manager', 'solutions manager', 'territory manager',
  'category manager', 'brand manager', 'content manager', 'event manager', 'office manager',
  'operations manager', 'business manager', 'relationship manager', 'channel manager',
  'client manager', 'case manager', 'store manager', 'general manager', 'hr manager',
  'recruiting manager', 'talent manager', 'finance manager', 'growth manager',
  'partnerships manager', 'alliance manager', 'vendor manager', 'portfolio manager',
  'service delivery manager', 'technical account manager', 'technical support manager',
  'implementation manager', 'onboarding manager', 'support manager', 'success manager',
  'community support manager', 'trust and safety manager', 'risk manager', 'compliance manager',
  'security program manager', 'program management', 'product management', 'project management',
  'member of technical staff', 'member of data staff', 'member of staff', 'technical staff',
  'support staff', 'lead generation', 'staff accountant', 'staff attorney', 'staff writer',
  'staff nurse', 'chief of staff', 'sales associate', 'warehouse associate', 'retail associate',
  'store associate', 'research associate', 'clinical research associate', 'associate attorney',
];

// Whole-word match on a space-padded, normalised title.
const words = (list) => new RegExp(`(?<= )(?:${list.join('|')})(?= )`);
const ROLE_RE = new RegExp(`(?<= )(?:${[...ROLE_NOUNS].sort((a, b) => b.length - a.length).join('|')})(?= )`, 'g');
const INTERN = words(['intern', 'internship', 'co op', 'coop', 'working student', 'apprentice', 'apprenticeship', 'trainee']);
const MANAGER = words(['manager', 'head', 'director', 'vp', 'vice president', 'svp', 'evp', 'chief', 'cto', 'cio', 'ciso']);
const PRINCIPAL = words(['principal', 'distinguished']);
const STAFF = words(['staff', 'lead']);
const SENIOR = words(['senior', 'sr', 'snr']);
const JUNIOR = words(['junior', 'jr', 'associate', 'graduate', 'new grad', 'entry level', 'early career', 'early in career', 'university grad', 'campus']);
const MID = words(['mid level', 'midlevel', 'intermediate', 'mid career']);

// "Engineer II", "SDE 3", "Engineer (IV)": the number or numeral after a job noun.
const SUFFIX_LEVEL = { 1: 'junior', 2: 'mid', 3: 'senior', 4: 'staff', i: 'junior', ii: 'mid', iii: 'senior', iv: 'staff' };
const SUFFIX = new RegExp(
  '(?<= )(?:engineer|developer|sde|sdet|swe|analyst|scientist|designer|programmer|tester|architect|researcher|administrator|sysadmin)' +
    ' ?(?:(?:level|lvl|l) ?)?(1|2|3|4|iii|ii|iv|i)(?= )',
);

// "Manager, Product Marketing" reads like "Product Marketing Manager", so the role nouns apply.
const LEADING_MANAGER = /^\s*((?:senior|sr\.?|associate)\s+)?manager\s*,\s*([^,\-\u2013\u2014()[\]]+)/i;

export function levelFromTitle(title) {
  if (typeof title !== 'string') return null;
  const raw = title.slice(0, 500).replace(LEADING_MANAGER, (_, pre, x) => `${pre ?? ''}${x.trim()} manager`);
  const t = ` ${raw.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `
    .replace(ROLE_RE, ' ')
    .replace(/ +/g, ' ');
  if (INTERN.test(t)) return 'intern';
  if (MANAGER.test(t)) return 'manager';
  if (PRINCIPAL.test(t)) return 'principal';
  if (STAFF.test(t)) return 'staff';
  if (SENIOR.test(t)) return 'senior';
  const suffix = SUFFIX.exec(t);
  if (suffix) return SUFFIX_LEVEL[suffix[1]];
  if (JUNIOR.test(t)) return 'junior';
  if (MID.test(t)) return 'mid';
  return null;
}

export function levelDistance(a, b) {
  const at = (l) => LEVELS.indexOf(l === 'manager' ? 'staff' : l);
  return Math.abs(at(a) - at(b));
}

export function levelFromYears(years) {
  if (years < 2) return 'junior';
  if (years < 5) return 'mid';
  if (years < 9) return 'senior';
  return 'staff';
}
