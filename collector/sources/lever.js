/**
 * Lever job-board source for the collector.
 *
 *   GET https://api.lever.co/v0/postings/{slug}?mode=json   -> [ ...postings ]
 *
 * Boards hosted in Lever's EU region answer 404 on api.lever.co and live on
 * api.eu.lever.co instead, so a `not_found` (and only that) is retried there.
 *
 * fetchBoard() never throws; normalize() returns null for a posting it cannot
 * use. Neither logs.
 *
 * Why these fields (verified live, 2026-12-05; see docs/plans/active/job-feed.md):
 *  - Lever keeps the role's responsibilities and requirements in `lists[]`
 *    (heading `text`, HTML `content`), not in `descriptionPlain`, which is
 *    often just the intro and is empty for some postings. The description is
 *    descriptionPlain + every list + additionalPlain.
 *  - `createdAt` is epoch milliseconds.
 *  - `country` is an ISO alpha-2 code and `workplaceType` is authoritative
 *    when present, so both are handed to parseLocation.
 *  - Multi-location postings put every place in `categories.allLocations`;
 *    `categories.location` is only the first.
 */

import { SLUG_RE } from '../detect.js';
import { decodeText, htmlToText } from '../html.js';
import { normalizeWorkplace, parseLocation } from '../location.js';

const HOSTS = ['api.lever.co', 'api.eu.lever.co'];
const MAX_TITLE = 300;
const MAX_LOCATION = 500;

function cleanTitle(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
}

function httpUrl(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  try {
    const { protocol } = new URL(text);
    return protocol === 'http:' || protocol === 'https:' ? text : null;
  } catch {
    return null;
  }
}

const url = (host, slug) => `https://${host}/v0/postings/${encodeURIComponent(slug)}?mode=json`;

function outcome(res, extraAttempts = 0) {
  const attempts = (res?.attempts ?? 0) + extraAttempts;
  if (!res?.ok) {
    return { ok: false, reason: res?.reason ?? 'network', status: res?.status ?? 0, attempts };
  }
  if (!Array.isArray(res.data)) {
    return { ok: false, reason: 'parse', status: res.status ?? 0, attempts };
  }
  return { ok: true, postings: res.data, attempts };
}

async function fetchBoard(http, slug) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
    return { ok: false, reason: 'invalid_slug', status: 0, attempts: 0 };
  }
  try {
    const us = await http.getJson(url(HOSTS[0], slug));
    if (us?.ok === false && us.reason === 'not_found') {
      const eu = await http.getJson(url(HOSTS[1], slug));
      return outcome(eu, us.attempts ?? 0);
    }
    return outcome(us);
  } catch {
    // getJson's contract is "never throws"; a stub or a bug must not break it.
    return { ok: false, reason: 'network', status: 0, attempts: 0 };
  }
}

function locationText(categories) {
  if (!categories || typeof categories !== 'object') return null;
  const all = Array.isArray(categories.allLocations)
    ? categories.allLocations.filter((l) => typeof l === 'string' && l.trim()).map((l) => l.trim())
    : [];
  const text = all.length > 0 ? all.join(' • ') : typeof categories.location === 'string' ? categories.location : '';
  const trimmed = text.trim().slice(0, MAX_LOCATION).trim();
  return trimmed || null;
}

// The "plain" fields are not clean: live postings carry NBSPs, whitespace-only
// lines, runs of blank lines and even literal "&amp;" (paytm). Entities are
// decoded and whitespace follows htmlToText's rules; tags are not touched
// (this is already text).
function tidy(text) {
  return decodeText(text)
    .replace(/[\u00a0 \t\f\v]+/g, ' ')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function description(posting) {
  const parts = [];
  const plain = typeof posting.descriptionPlain === 'string' ? tidy(posting.descriptionPlain) : '';
  // Some boards (live: paytm, mindtickle, zoox) leave descriptionPlain empty
  // and keep the whole text in the HTML. `description` is opening + body, so
  // take one of them, never both.
  parts.push(plain || htmlToText(posting.descriptionBody) || htmlToText(posting.description));
  if (Array.isArray(posting.lists)) {
    for (const list of posting.lists) {
      if (!list || typeof list !== 'object') continue;
      const heading = typeof list.text === 'string' ? list.text.trim() : '';
      const body = htmlToText(list.content);
      parts.push([heading, body].filter(Boolean).join('\n'));
    }
  }
  if (typeof posting.additionalPlain === 'string') parts.push(tidy(posting.additionalPlain));
  return parts.map((p) => p.trim()).filter(Boolean).join('\n\n');
}

function normalize(posting) {
  try {
    if (!posting || typeof posting !== 'object' || Array.isArray(posting)) return null;
    if (posting.id === undefined || posting.id === null || String(posting.id).trim() === '') return null;
    const title = cleanTitle(posting.text);
    if (!title) return null;
    const applyUrl = httpUrl(posting.applyUrl) ?? httpUrl(posting.hostedUrl);
    if (!applyUrl) return null;

    const location_raw = locationText(posting.categories);
    const { countries, remote_type } = parseLocation({
      text: location_raw ?? '',
      title,
      countryHints: typeof posting.country === 'string' ? [posting.country] : [],
      workplace: normalizeWorkplace(posting.workplaceType),
    });

    let posted_at = null;
    if (typeof posting.createdAt === 'number' && Number.isFinite(posting.createdAt)) {
      const date = new Date(posting.createdAt);
      if (!Number.isNaN(date.getTime())) posted_at = date.toISOString();
    }

    return {
      external_id: String(posting.id),
      title,
      description_text: description(posting),
      location_raw,
      countries,
      remote_type,
      apply_url: applyUrl,
      posted_at,
    };
  } catch {
    return null;
  }
}

const POSTING_ID_RE = /^[A-Za-z0-9-]{1,100}$/;
const postingUrl = (host, slug, id) => `https://${host}/v0/postings/${encodeURIComponent(slug)}/${id}`;

function postingOutcome(res) {
  if (!res?.ok) return { ok: false, reason: res?.reason ?? 'network', status: res?.status ?? 0 };
  const data = res.data;
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.id === undefined) {
    return { ok: false, reason: 'parse', status: res.status ?? 0 };
  }
  return { ok: true, posting: data };
}

/**
 * One posting, live: GET /v0/postings/{slug}/{id}; a not_found is retried on
 * the EU host, as fetchBoard does. Never throws.
 * @returns {Promise<{ ok: true, posting: object } | { ok: false, reason: string, status: number }>}
 */
export async function fetchPosting(http, slug, externalId) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug) || typeof externalId !== 'string' || !POSTING_ID_RE.test(externalId)) {
    return { ok: false, reason: 'invalid_id', status: 0 };
  }
  try {
    const us = await http.getJson(postingUrl(HOSTS[0], slug, externalId));
    if (us?.ok === false && us.reason === 'not_found') {
      return postingOutcome(await http.getJson(postingUrl(HOSTS[1], slug, externalId)));
    }
    return postingOutcome(us);
  } catch {
    return { ok: false, reason: 'network', status: 0 };
  }
}

/**
 * The description as HTML: the opening and body, then each list as
 * `<h3>{text}</h3><ul>{content}</ul>`, then `additional`. Not sanitized.
 */
export function postingHtml(posting) {
  if (!posting || typeof posting !== 'object') return '';
  const str = (v) => (typeof v === 'string' ? v : '');
  const parts = [str(posting.description)];
  if (Array.isArray(posting.lists)) {
    for (const list of posting.lists) {
      if (!list || typeof list !== 'object') continue;
      parts.push(`<h3>${str(list.text)}</h3><ul>${str(list.content)}</ul>`);
    }
  }
  parts.push(str(posting.additional));
  return parts.filter(Boolean).join('\n');
}

export const lever = {
  ats: 'lever',
  hosts: HOSTS,
  fetchBoard,
  normalize,
};

export default lever;
