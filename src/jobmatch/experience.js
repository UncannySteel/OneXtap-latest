import { levelFromTitle, levelFromYears } from './level.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const PRESENT = /\b(present|current|now|today|ongoing|till date|to date)\b/;

// year*12 + month index, or null with no year; a bare year or season counts as July.
function parseMonth(text) {
  if (typeof text !== 'string') return null;
  const s = text.toLowerCase();
  const y4 = /\b((?:19|20)\d{2})\b/.exec(s)?.[1];
  const y2 = /['’](\d{2})\b/.exec(s)?.[1];
  if (!y4 && !y2) return null;
  const num = /\b\d{4}-(\d{1,2})\b/.exec(s)?.[1] ?? /(?:\b\d{1,2}\/)?\b(\d{1,2})\/\d{4}\b/.exec(s)?.[1];
  const m = +(num ?? 0) || MONTHS.findIndex((n) => new RegExp(`\\b${n}`).test(s)) + 1;
  return (y4 ? +y4 : 2000 + +y2) * 12 + (m >= 1 && m <= 12 ? m : 7) - 1;
}

// Volunteer, club and committee roles, spotted by title: resumes rarely say a row's type.
const VOLUNTEER = /\b(?:volunteer(?:s|ing)?|clubs?|committees?|societ(?:y|ies)|councils?|student (?:union|government|association)s?|fraternit(?:y|ies)|sororit(?:y|ies))\b/i;
const INTERNSHIP_SHARE = 0.5;

// 'job' (jobs and freelance), 'internship' or 'volunteer'. A stated type wins; an intern title is an internship even with no type.
export function rowKind(r) {
  const type = typeof r?.type === 'string' ? r.type : '';
  if (/intern/i.test(type)) return 'internship';
  if (VOLUNTEER.test(type)) return 'volunteer';
  if (levelFromTitle(r?.title) === 'intern') return 'internship';
  if (typeof r?.title === 'string' && VOLUNTEER.test(r.title)) return 'volunteer';
  return 'job';
}

// Calendar months the ranges cover, overlaps counted once.
function span(ranges) {
  let months = 0;
  let covered = -Infinity;
  for (const { start, end } of [...ranges].sort((a, b) => a.start - b.start)) {
    const from = Math.max(start, covered + 1);
    if (end >= from) months += end - from + 1;
    covered = Math.max(covered, end);
  }
  return months;
}

// Jobs count in full, internships at half, volunteer and club roles not at all.
export function detectExperience(experience) {
  const now = new Date();
  const today = now.getFullYear() * 12 + now.getMonth();
  const kept = (Array.isArray(experience) ? experience : [])
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({ r, kind: rowKind(r), title: r.title, start: parseMonth(r.start) }))
    .filter((x) => x.kind !== 'volunteer');
  const isJob = (x) => x.kind === 'job';
  const latestStart = (rows) => Math.max(...rows.map((x) => x.start ?? -Infinity));
  // An internship never cuts short a job whose end is missing.
  const latestJobStart = latestStart(kept.filter(isJob));
  const latestAnyStart = latestStart(kept);
  const dated = [];
  const undated = [];
  for (const row of kept) {
    if (row.start === null) { undated.push(row); continue; }
    const text = typeof row.r.end === 'string' ? row.r.end : '';
    let end = row.r.current === true || PRESENT.test(text.toLowerCase()) ? today : parseMonth(text);
    end ??= row.start === (isJob(row) ? latestJobStart : latestAnyStart) ? today : row.start;
    end = Math.min(end, today);
    if (end >= row.start) dated.push({ ...row, end });
  }
  // A month covered by a job counts in full, a month covered only by an internship at half.
  const jobMonths = span(dated.filter(isJob));
  const months = jobMonths + INTERNSHIP_SHARE * (span(dated) - jobMonths);
  const years = Math.round((months / 12) * 10) / 10;
  // Level reads job titles only. Still running means end = today, which sorts first; ties go to the later start.
  const latest = [...dated.filter(isJob).sort((a, b) => b.end - a.end || b.start - a.start), ...undated.filter(isJob)][0];
  const byTitle = levelFromTitle(latest?.title);
  if (byTitle) return { years, level: byTitle, basis: 'title' };
  if (dated.length) return { years, level: levelFromYears(years), basis: 'years' };
  return { years, level: 'junior', basis: 'none' };
}
