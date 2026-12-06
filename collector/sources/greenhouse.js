/**
 * Greenhouse job-board source for the collector.
 *
 *   GET https://boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true
 *   -> { jobs: [...], meta: { total } }
 *
 * fetchBoard() fetches one board through the injected polite HTTP client;
 * normalize() maps one raw posting to the common job shape the sync step
 * stores. Neither throws: callers branch on `ok` / a null result.
 *
 * Why these fields (verified live, 2026-12-05; see docs/plans/active/job-feed.md):
 *  - posted_at is `first_published`, not `updated_at`: `updated_at` moves on
 *    every edit, and "posted within 7 days" needs the publish date.
 *  - `content` is HTML that has been entity-escaped (`&lt;p&gt;`), so it is
 *    decoded before its tags are stripped (see html.js).
 *  - `absolute_url` can point at the company's own domain (stripe.com), not
 *    greenhouse.io; any absolute http(s) URL is accepted.
 *  - Many postings list only offices in `offices[]`; it is the fallback when
 *    `location.name` names no country.
 */

import { SLUG_RE } from '../detect.js';
import { htmlToText } from '../html.js';
import { parseLocation } from '../location.js';

const HOST = 'boards-api.greenhouse.io';
const MAX_TITLE = 300;
const MAX_LOCATION = 500;

function cleanTitle(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
}

function cleanLocation(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().slice(0, MAX_LOCATION).trim();
  return text || null;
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

function isoDate(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

async function fetchBoard(http, slug) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
    return { ok: false, reason: 'invalid_slug', status: 0, attempts: 0 };
  }
  let res;
  try {
    res = await http.getJson(`https://${HOST}/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`);
  } catch {
    // getJson's contract is "never throws"; a stub or a bug must not break it.
    return { ok: false, reason: 'network', status: 0, attempts: 0 };
  }
  if (!res?.ok) {
    return { ok: false, reason: res?.reason ?? 'network', status: res?.status ?? 0, attempts: res?.attempts ?? 0 };
  }
  const attempts = res.attempts ?? 0;
  if (!Array.isArray(res.data?.jobs)) {
    return { ok: false, reason: 'parse', status: res.status ?? 0, attempts };
  }
  const postings = res.data.jobs;
  const named = postings.find((p) => typeof p?.company_name === 'string' && p.company_name.trim());
  const out = { ok: true, postings, attempts };
  if (named) out.companyName = named.company_name.trim();
  return out;
}

function normalize(posting) {
  try {
    if (!posting || typeof posting !== 'object' || Array.isArray(posting)) return null;
    if (posting.id === undefined || posting.id === null || String(posting.id).trim() === '') return null;
    const title = cleanTitle(posting.title);
    if (!title) return null;
    const applyUrl = httpUrl(posting.absolute_url);
    if (!applyUrl) return null;

    const location_raw = cleanLocation(posting.location?.name);
    const parsed = parseLocation({ text: location_raw ?? '', title });
    let { countries, remote_type } = parsed;
    if (countries.length === 0 && Array.isArray(posting.offices)) {
      const offices = posting.offices
        .map((o) => (typeof o?.name === 'string' ? o.name.trim() : ''))
        .filter(Boolean)
        .join(' • ');
      if (offices) {
        const fromOffices = parseLocation({ text: offices, title });
        countries = fromOffices.countries;
        if (remote_type === 'unknown') remote_type = fromOffices.remote_type;
      }
    }

    return {
      external_id: String(posting.id),
      title,
      description_text: htmlToText(posting.content, { escaped: true }),
      location_raw,
      countries,
      remote_type,
      apply_url: applyUrl,
      posted_at: isoDate(posting.first_published) ?? isoDate(posting.updated_at),
    };
  } catch {
    return null;
  }
}

const POSTING_ID_RE = /^\d{1,20}$/;
const ENTITY_ONCE_RE = /&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|lt|gt|amp|quot|apos|nbsp);/g;
const ENTITY_ONCE = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: '\xa0' };

// ONE decode pass over the whole string. `content` is the page's HTML with its
// markup entity-escaped, so a single pass restores the markup; a second pass
// would turn an author's literal `&amp;lt;` text into a real `<`.
function decodeOnce(text) {
  return text.replace(ENTITY_ONCE_RE, (match, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      return valid ? String.fromCodePoint(code) : match;
    }
    return ENTITY_ONCE[body];
  });
}

/**
 * One posting, live: GET /v1/boards/{slug}/jobs/{id} (404 when it is gone).
 * Never throws.
 * @returns {Promise<{ ok: true, posting: object } | { ok: false, reason: string, status: number }>}
 */
export async function fetchPosting(http, slug, externalId) {
  const id = typeof externalId === 'number' ? String(externalId) : externalId;
  if (typeof slug !== 'string' || !SLUG_RE.test(slug) || typeof id !== 'string' || !POSTING_ID_RE.test(id)) {
    return { ok: false, reason: 'invalid_id', status: 0 };
  }
  let res;
  try {
    res = await http.getJson(`https://${HOST}/v1/boards/${encodeURIComponent(slug)}/jobs/${id}`);
  } catch {
    return { ok: false, reason: 'network', status: 0 };
  }
  if (!res?.ok) return { ok: false, reason: res?.reason ?? 'network', status: res?.status ?? 0 };
  const data = res.data;
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.id === undefined) {
    return { ok: false, reason: 'parse', status: res.status ?? 0 };
  }
  return { ok: true, posting: data };
}

/** The description as HTML: `content`, entity-decoded once. '' when there is none. */
export function postingHtml(posting) {
  return typeof posting?.content === 'string' ? decodeOnce(posting.content) : '';
}

export const greenhouse = {
  ats: 'greenhouse',
  hosts: [HOST],
  fetchBoard,
  normalize,
};

export default greenhouse;
