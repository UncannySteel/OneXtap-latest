import { matchJobs } from '../../../../src/jobmatch/score.js';
import { fromProfile } from '../../../../src/jobmatch/candidate.js';
import { parseLocation } from '../../../../src/jobmatch/location.js';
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

const typed = (v) => (typeof v === 'string' ? v.trim() : '');

// The country a filled-in profile is in, or null. A profile is filled in once it has a name or email.
// The editor starts every profile on "United States" and +1, so those two alone say nothing: the typed
// city, state and postcode decide then, else a calling code that was changed.
export function profileCountry(profile) {
  const a = profile && typeof profile === 'object' ? profile.autofillData ?? profile : null;
  if (![a?.firstName, a?.lastName, a?.email].some(typed)) return null;
  const { country } = fromProfile(profile);
  if (country !== 'US') return country;
  const { city, state, postalCode } = a.address ?? {};
  const { countries } = parseLocation({ text: `${typed(city)}, ${typed(state)} ${typed(postalCode)}` });
  if (countries.length) return countries.includes('US') ? 'US' : countries[0];
  const phone = typed(a.phone);
  return phoneCountry(phone) ?? (phone && typed(a.countryCode) !== '+1' ? phoneCountry(`${typed(a.countryCode)} ${phone}`) : null);
}

// A resume's default countries: the active profile's country, else the resume phone's calling code, else anywhere ([]).
export function resumeCountries(profile, resumeText) {
  const code = profileCountry(profile) ?? phoneCountry(resumeText);
  return code ? [code] : [];
}

// A profile's default countries: its own, else the browser language's region, else anywhere ([]).
// Never the US from the language: browsers are set to en-US the world over.
export function defaultCountries(country, language) {
  if (/^[A-Z]{2}$/.test(country)) return [country];
  try {
    const region = new Intl.Locale(language).maximize().region;
    return /^[A-Z]{2}$/.test(region) && region !== 'US' ? [region] : [];
  } catch {
    return []; // invalid language tag
  }
}

/** The filters kept in the browser, made safe to use: anything missing or malformed is its default.
 *  `countries` is null until the reader has chosen some (or chosen "anywhere", []). */
export function savedFilters(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  return {
    minScore: Number.isInteger(s.minScore) && s.minScore >= 50 && s.minScore <= 100 ? s.minScore : 50,
    countries: Array.isArray(s.countries) ? [...new Set(s.countries.filter((c) => /^[A-Z]{2}$/.test(c)))] : null,
    remoteOnly: s.remoteOnly === true,
    remoteOk: s.remoteOk === true,
    postedWithinDays: s.postedWithinDays === 7 || s.postedWithinDays === 30 ? s.postedWithinDays : null,
  };
}
