import { SCORING as S } from './data/scoring.js';
import { compileTitleFilter } from './titles.js';
import { levelDistance } from './level.js';

const RANK = { adjacent: 1, secondary: 2, primary: 3 };
const TIERS = [null, 'adjacent', 'secondary', 'primary'];
const words = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []).filter((w) => !S.genericWords.has(w));

// Everything per-call and per-role is built here once, never per job.
function context(candidate, prefs) {
  const ids = new Map();
  const custom = [];
  const label = new Set();
  for (const r of prefs.roles || []) {
    const rank = RANK[r.tier] || 0;
    if (r.custom) custom.push([rank, compileTitleFilter(r.filter)]);
    else ids.set(r.id, Math.max(rank, ids.get(r.id) || 0));
    for (const w of words(r.label)) label.add(w);
  }
  return { have: new Set(candidate.skills), years: candidate.years, level: candidate.level, ids, custom, label };
}

function titlePart(c, job) {
  let best = 0;
  for (const id of job.roles) best = Math.max(best, c.ids.get(id) || 0);
  for (const [rank, f] of c.custom) if (rank > best && f(job.title)) best = rank;
  if (best) return [S.titleTiers[TIERS[best]], TIERS[best]];
  const shared = job.roles.length === 0 && words(job.title).some((w) => c.label.has(w));
  return [shared ? S.titleTiers.partial : 0, 'partial'];
}

function scoreWith(c, job) {
  const flags = [];
  const [title, tier] = titlePart(c, job);
  const n = job.req.length;
  const matched = job.req.filter((s) => c.have.has(s));
  const missing = job.req.filter((s) => !c.have.has(s));
  if (n < S.minReq) flags.push('low_detail');
  const base = (matched.length + Math.max(0, S.minReq - n) * S.noReq) / Math.max(n, S.minReq);
  const prefShare = job.pref.length ? job.pref.filter((s) => c.have.has(s)).length / job.pref.length : 0;
  const requirements = Math.min(1, base + S.prefBonus * prefShare);
  let experience = S.unknownExperience;
  if (job.minYears != null) {
    const ok = job.minYears <= c.years + S.stretchYears;
    experience = ok ? 1 : S.aboveBand;
    if (!ok) flags.push('above_band');
  } else if (job.level != null && c.level != null) {
    experience = S.levelSteps[Math.min(levelDistance(job.level, c.level), S.levelSteps.length - 1)];
  }
  if (!job.countries.length && job.remote !== 'remote') flags.push('location_unknown');
  const w = S.weights;
  const thin = n < S.minReq && (!n || missing.length);
  const score = Math.min(thin ? S.thinCap : 100, Math.round(100 * (w.title * title + w.requirements * requirements + w.experience * experience)));
  return { score, parts: { title, requirements, experience }, matched, missing, tier, flags };
}

export function scoreJob(job, candidate, prefs) {
  return scoreWith(context(candidate, prefs), job);
}

export function matchJobs(jobs, candidate, prefs) {
  const c = context(candidate, prefs);
  const min = prefs.minScore ?? S.minScore;
  const countries = new Set(prefs.countries || []);
  let cutoff = null;
  if (prefs.postedWithinDays != null) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - prefs.postedWithinDays);
    cutoff = d.toISOString().slice(0, 10);
  }
  const seen = new Set();
  const out = [];
  for (const job of jobs) {
    if (job.id != null) {
      if (seen.has(job.id)) continue;
      seen.add(job.id);
    }
    if (prefs.remoteOnly && job.remote !== 'remote') continue;
    // With a country chosen, only jobs that name it are kept: one that states no country is not known to be there.
    if (countries.size && !job.countries.some((x) => countries.has(x))
      && !(job.remote === 'remote' && prefs.remoteOk)) continue;
    if (cutoff && job.posted && job.posted < cutoff) continue;
    const result = scoreWith(c, job);
    if (result.parts.title > 0 && result.score >= min) out.push({ job, result });
  }
  // null posted sorts last; 'YYYY-MM-DD' strings compare as dates
  return out.sort((a, b) => b.result.score - a.result.score || (b.job.posted || '').localeCompare(a.job.posted || ''));
}
