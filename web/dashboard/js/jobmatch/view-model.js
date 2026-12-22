import { matchJobs } from '../../../../src/jobmatch/score.js';
import { fromProfile } from '../../../../src/jobmatch/candidate.js';
import { splitDialCode } from '../../../../src/resumeToProfile.js';
import { COUNTRIES } from '../../../../extension/constants.js';

export const PAGE_SIZE = 20;
export const LEVEL_LABELS = { intern: 'Intern', junior: 'Junior', mid: 'Mid-level', senior: 'Senior', staff: 'Staff', principal: 'Principal', manager: 'Manager' };
export const FLAG_TEXT = { above_band: 'Above your years', low_detail: 'Few requirements listed', location_unknown: 'Location unknown' };

// '4.5 yrs · Mid-level (detected)'
export function experienceLabel(years, level, detected) {
  const y = Number.isFinite(years) ? `${years} ${years === 1 ? 'yr' : 'yrs'}` : 'Years unknown';
  return `${y} · ${LEVEL_LABELS[level] || 'Level unknown'}${detected ? ' (detected)' : ''}`;
}

export const matchTone = (score) => (score >= 80 ? 'ink' : score >= 65 ? 'olive' : undefined);

export function placeOf(job) {
  const loc = typeof job.loc === 'string' ? job.loc.trim() : '';
  return loc || (job.remote === 'remote' ? 'Remote' : 'Location not stated');
}

const norm = (s) => String(s).toLowerCase().trim().replace(/\s+/g, ' ');

// One card per company + title; job/result are the best (first) match of the key.
export function collapseRoles(matches) {
  const cards = new Map();
  for (const m of matches) {
    const key = `${norm(m.job.company)}\n${norm(m.job.title)}`;
    const card = cards.get(key);
    if (card) card.jobs.push(m.job);
    else cards.set(key, { job: m.job, result: m.result, jobs: [m.job] });
  }
  return [...cards.values()];
}

export function placesOf(card) {
  const seen = new Map();
  for (const job of card.jobs) {
    const place = placeOf(job);
    if (!seen.has(place)) seen.set(place, { place, url: job.url });
  }
  return [...seen.values()];
}

export function placesSummary(card) {
  const [first, ...rest] = placesOf(card);
  return rest.length ? `${first.place} + ${rest.length} more` : first.place;
}

export function relatedCounts(jobs, candidate, prefs, related) {
  const counts = new Map();
  for (const r of related) {
    const own = jobs.filter((j) => j.roles.includes(r.id));
    counts.set(r.id, collapseRoles(matchJobs(own, candidate, { ...prefs, roles: [r] })).length);
  }
  return counts;
}

// An international number: "+91 98765 43210", "+1 (510) 555-0147", "0044 20 7946 0000". Never crosses a line.
const PHONE = /(?:\+|\b00)[ \t]*\(?\d[\d \t().-]{6,}\d/g;

// ISO code of the first phone number in the text with a calling code the country picker knows (+1 is the US), else null.
export function phoneCountry(text) {
  for (const [phone] of String(text ?? '').matchAll(PHONE)) {
    const digits = phone.replace(/\D/g, '').length;
    if (digits < 8 || digits > 15) continue;
    const split = splitDialCode(phone);
    const code = split && COUNTRIES.find((c) => c.dial_code === split.dial)?.code;
    if (code) return code;
  }
  return null;
}

// A resume's default countries: the active profile's country once the profile has a name or email,
// else the resume phone's calling code, else anywhere ([]).
export function resumeCountries(profile, resumeText) {
  const a = profile && typeof profile === 'object' ? profile.autofillData ?? profile : {};
  const edited = [a?.firstName, a?.lastName, a?.email].some((v) => typeof v === 'string' && v.trim());
  const code = (edited ? fromProfile(profile).country : null) ?? phoneCountry(resumeText);
  return code ? [code] : [];
}

export function defaultCountries(country, language) {
  if (/^[A-Z]{2}$/.test(country)) return [country];
  try {
    const region = new Intl.Locale(language).maximize().region;
    return /^[A-Z]{2}$/.test(region) ? [region] : [];
  } catch {
    return []; // invalid language tag
  }
}
