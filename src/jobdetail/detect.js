// Careers URL, "ats:slug" pair or bare slug -> { ats, slug }.
//
// Used by `add-boards` (and the boards.extra.csv parser) to turn whatever the
// owner pastes into the pair the sweep stores. Pure string work: no network,
// never throws. A bare slug has no ATS (`ats: null`); the CLI probes every
// source for it. Input that is not recognisably one of the three ATSs is null,
// so a LinkedIn or Indeed link is never mistaken for a board.

export const ATS_IDS = ['greenhouse', 'lever', 'ashby'];

// Case is kept: the slug goes into the API URL as given.
export const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

// host -> where the slug sits. `at` is the index into the non-empty path
// segments; `prefix` are the segments that must precede it. `embed` hosts also
// take `/embed/job_board?for={slug}` (Greenhouse's iframe form).
const HOSTS = new Map();
function add(ats, hosts, rule) {
  for (const host of hosts) HOSTS.set(host, { ats, ...rule });
}
add('greenhouse', [
  'boards.greenhouse.io', 'job-boards.greenhouse.io',
  'boards.eu.greenhouse.io', 'job-boards.eu.greenhouse.io',
], { prefix: [], embed: true });
add('greenhouse', ['boards-api.greenhouse.io'], { prefix: ['v1', 'boards'] });
add('lever', ['jobs.lever.co', 'jobs.eu.lever.co'], { prefix: [] });
add('lever', ['api.lever.co', 'api.eu.lever.co'], { prefix: ['v0', 'postings'] });
add('ashby', ['jobs.ashbyhq.com'], { prefix: [] });
add('ashby', ['api.ashbyhq.com'], { prefix: ['posting-api', 'job-board'] });

function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

function result(ats, rawSlug) {
  const slug = decode(rawSlug);
  return slug !== null && SLUG_RE.test(slug) ? { ats, slug } : null;
}

function fromUrl(text) {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const rule = HOSTS.get(url.hostname.toLowerCase());
  if (!rule) return null;

  const segments = url.pathname.split('/').filter(Boolean);
  if (rule.embed && segments[0]?.toLowerCase() === 'embed') {
    const kind = segments[1]?.toLowerCase();
    if (kind !== 'job_board' && kind !== 'job_app') return null;
    const slug = url.searchParams.get('for'); // already decoded
    return slug !== null && SLUG_RE.test(slug) ? { ats: rule.ats, slug } : null;
  }
  for (let i = 0; i < rule.prefix.length; i += 1) {
    if (segments[i]?.toLowerCase() !== rule.prefix[i]) return null;
  }
  const raw = segments[rule.prefix.length];
  return raw === undefined ? null : result(rule.ats, raw);
}

export function detectAts(input) {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;

  // "lever:spotify". A URL has "://" so it never reaches this branch.
  const pair = /^([A-Za-z]+):([^/:]+)$/.exec(text);
  if (pair) {
    const ats = pair[1].toLowerCase();
    return ATS_IDS.includes(ats) ? result(ats, pair[2]) : null;
  }

  // A bare slug has no slash and no dot-host shape. A dotted slug such as
  // "acme.io" is indistinguishable from a hostname, so it needs "ats:slug".
  if (!text.includes('/') && !text.includes('.')) {
    return SLUG_RE.test(text) ? { ats: null, slug: text } : null;
  }
  return fromUrl(text);
}
