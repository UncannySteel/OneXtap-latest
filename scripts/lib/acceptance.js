// Pure checks for scripts/feed-acceptance.mjs: where an apply_url points, and
// the owner's end-to-end criteria over match_jobs rows. No I/O.
//
// Spec: "the SDET resume returns at least 20 jobs, all scoring at least 50; at
// least 90% of the top 20 have sdet_qa in role_families; every result's
// apply_url points to an ATS or company domain, never a job board."

/** Hosts of the ATSes the collector reads. A subdomain of one of these is also an ATS host. */
export const ATS_HOSTS = [
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'jobs.lever.co',
  'jobs.eu.lever.co',
  'jobs.ashbyhq.com',
  'jobs.smartrecruiters.com',
];

/** Job boards and aggregators: an apply_url here means the feed leaked a board. */
export const JOB_BOARD_HOSTS = [
  'linkedin.com',
  'indeed.com',
  'glassdoor.com',
  'naukri.com',
  'monster.com',
  'ziprecruiter.com',
  'wellfound.com',
  'angel.co',
  'foundit.in',
  'shine.com',
  'instahyre.com',
  'cutshort.io',
  'hirist.com',
  'iimjobs.com',
  'timesjobs.com',
  'dice.com',
  'simplyhired.com',
  'careerbuilder.com',
];

const onDomain = (host, domain) => host === domain || host.endsWith(`.${domain}`);

/** Lower-case hostname of an http(s) URL, or null. */
export function hostOf(url) {
  if (typeof url !== 'string') return null;
  try {
    const u = new URL(url.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.hostname.toLowerCase().replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}

export const isAtsHost = (host) => ATS_HOSTS.some((d) => host === d);
export const isJobBoardHost = (host) => JOB_BOARD_HOSTS.some((d) => onDomain(host, d));

/**
 * { ok, kind, host }: kind is 'ats', 'company' (any other host that is not a
 * job board), 'job_board' or 'invalid'. Only the last two fail.
 */
export function classifyApplyUrl(url) {
  const host = hostOf(url);
  if (!host) return { ok: false, kind: 'invalid', host: null };
  if (isAtsHost(host)) return { ok: true, kind: 'ats', host };
  if (isJobBoardHost(host)) return { ok: false, kind: 'job_board', host };
  return { ok: true, kind: 'company', host };
}

const check = (name, ok, detail) => ({ name, ok, detail });

/**
 * Per-check report over match_jobs rows (best match first). With `sdet` the
 * spec's SDET checks run too (>= 20 results, >= 90% of the top 20 in
 * sdet_qa); otherwise only the generic ones run. Returns { ok, checks }.
 */
export function evaluateAcceptance(rows, { sdet = true, minScore = 50, minResults = 20, topN = 20, minShare = 0.9 } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const checks = [];

  if (sdet) {
    checks.push(check(`at least ${minResults} results`, list.length >= minResults, `${list.length} results`));
  } else {
    checks.push(check('at least 1 result', list.length >= 1, `${list.length} results`));
  }

  const low = list.filter((r) => !(Number.isFinite(r?.match) && r.match >= minScore));
  checks.push(check(
    `every result scores at least ${minScore}`,
    low.length === 0,
    low.length === 0 ? `lowest ${list.length ? Math.min(...list.map((r) => r.match)) : 'n/a'}` : `${low.length} below ${minScore}`,
  ));

  if (sdet) {
    const top = list.slice(0, topN);
    const sdetCount = top.filter((r) => Array.isArray(r?.role_families) && r.role_families.includes('sdet_qa')).length;
    const share = top.length ? sdetCount / top.length : 0;
    checks.push(check(
      `at least ${Math.round(minShare * 100)}% of the top ${topN} have sdet_qa`,
      top.length > 0 && share >= minShare,
      `${sdetCount} of ${top.length} (${Math.round(share * 100)}%)`,
    ));
  }

  const bad = [];
  const kinds = { ats: 0, company: 0 };
  for (const r of list) {
    const c = classifyApplyUrl(r?.apply_url);
    if (c.ok) kinds[c.kind] += 1;
    else bad.push(c.host ?? '(invalid url)');
  }
  checks.push(check(
    'every apply_url is an ATS or company domain, no job board',
    bad.length === 0,
    bad.length === 0 ? `${kinds.ats} ATS, ${kinds.company} company` : `${bad.length} bad: ${[...new Set(bad)].join(', ')}`,
  ));

  return { ok: checks.every((c) => c.ok), checks };
}
