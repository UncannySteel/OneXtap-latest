/**
 * Ashby job-board source for the collector.
 *
 *   GET https://api.ashbyhq.com/posting-api/job-board/{slug}   -> { jobs: [...], apiVersion }
 *
 * No query string: `includeCompensation` is left off because pay is out of
 * scope in v1 and is about a third of the payload. An unknown slug is a 404
 * with a plain-text body, which the http client maps to `not_found`.
 *
 * fetchBoard() never throws; normalize() returns null for a posting it cannot
 * use. Neither logs.
 *
 * Why these fields (verified live, 2026-12-05, 1,529 postings on 12 boards;
 * see docs/plans/active/job-feed.md):
 *  - The response has no company name.
 *  - `isListed: false` postings are not on the public board: skipped.
 *  - 121 titles start with a space.
 *  - `isRemote` is true on 592 Hybrid postings, so it is ignored.
 *    `workplaceType` is "Remote" | "Hybrid" | "OnSite" | null; a posting can
 *    also be remote through a listed location ("Remote (Canada)").
 *  - `address.postalAddress.addressCountry` is a country NAME ("USA",
 *    "United States", "European Union"), and parseLocation takes ISO codes
 *    only as hints, so the names are appended to the text parsed (not to
 *    location_raw, which is shown to people).
 *  - `descriptionPlain` is the clean description; descriptionHtml is the
 *    fallback when it is empty.
 */

import { SLUG_RE } from '../detect.js';
import { decodeText, htmlToText } from '../html.js';
import { normalizeWorkplace, parseLocation } from '../location.js';

const HOST = 'api.ashbyhq.com';
const MAX_TITLE = 300;
const MAX_LOCATION = 500;
const SEPARATOR = ' • ';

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

const url = (slug) => `https://${HOST}/posting-api/job-board/${encodeURIComponent(slug)}`;

async function fetchBoard(http, slug) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
    return { ok: false, reason: 'invalid_slug', status: 0, attempts: 0 };
  }
  try {
    const res = await http.getJson(url(slug));
    const attempts = res?.attempts ?? 0;
    if (!res?.ok) {
      return { ok: false, reason: res?.reason ?? 'network', status: res?.status ?? 0, attempts };
    }
    if (!res.data || !Array.isArray(res.data.jobs)) {
      return { ok: false, reason: 'parse', status: res.status ?? 0, attempts };
    }
    return { ok: true, postings: res.data.jobs, attempts };
  } catch {
    // getJson's contract is "never throws"; a stub or a bug must not break it.
    return { ok: false, reason: 'network', status: 0, attempts: 0 };
  }
}

// The "plain" field is not always clean (NBSPs, whitespace-only lines, runs of
// blank lines, literal entities). Entities are decoded and whitespace follows
// htmlToText's rules; tags are not touched (this is already text). Same rules
// as lever.js's tidy(); kept as a copy so lever.js stays as it is.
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
  const plain = typeof posting.descriptionPlain === 'string' ? tidy(posting.descriptionPlain) : '';
  return plain || htmlToText(posting.descriptionHtml).trim();
}

const text = (value) => (typeof value === 'string' ? value.trim() : '');

// Primary location first, then every secondary one; unique, in first-seen order.
function locationList(posting) {
  const secondary = Array.isArray(posting.secondaryLocations) ? posting.secondaryLocations : [];
  const all = [posting.location, ...secondary.map((s) => (s && typeof s === 'object' ? s.location : null))]
    .map(text)
    .filter(Boolean);
  return [...new Set(all)];
}

// Country names from the posting's own address and from each secondary one.
function addressCountries(posting) {
  const secondary = Array.isArray(posting.secondaryLocations) ? posting.secondaryLocations : [];
  return [posting, ...secondary.filter((s) => s && typeof s === 'object')]
    .map((p) => text(p.address?.postalAddress?.addressCountry))
    .filter(Boolean);
}

function normalize(posting) {
  try {
    if (!posting || typeof posting !== 'object' || Array.isArray(posting)) return null;
    if (posting.isListed === false) return null;
    if (posting.id === undefined || posting.id === null || String(posting.id).trim() === '') return null;
    const title = cleanTitle(posting.title);
    if (!title) return null;
    const applyUrl = httpUrl(posting.applyUrl) ?? httpUrl(posting.jobUrl);
    if (!applyUrl) return null;

    const locations = locationList(posting);
    const location_raw = locations.join(SEPARATOR).slice(0, MAX_LOCATION).trim() || null;

    // isRemote is ignored. Remote when workplaceType says so or any one
    // listed location does ("Remote (Canada)"); else workplaceType; else the
    // text decides (workplace null).
    const declared = normalizeWorkplace(posting.workplaceType);
    const remote = declared === 'remote'
      || locations.some((l) => parseLocation({ text: l }).remote_type === 'remote');

    const { countries, remote_type } = parseLocation({
      text: [location_raw, ...addressCountries(posting)].filter(Boolean).join(SEPARATOR),
      title,
      workplace: remote ? 'remote' : declared,
    });

    let posted_at = null;
    if (typeof posting.publishedAt === 'string' && posting.publishedAt.trim()) {
      const date = new Date(posting.publishedAt);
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

/**
 * One posting, live. Ashby has no single-posting endpoint, so this reads the
 * board and finds the id. A board that answered without it, or with it
 * unlisted, is `not_found` (404). Never throws.
 * @returns {Promise<{ ok: true, posting: object } | { ok: false, reason: string, status: number }>}
 */
export async function fetchPosting(http, slug, externalId) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug) || typeof externalId !== 'string' || !POSTING_ID_RE.test(externalId)) {
    return { ok: false, reason: 'invalid_id', status: 0 };
  }
  const board = await fetchBoard(http, slug);
  if (!board.ok) return { ok: false, reason: board.reason, status: board.status };
  const posting = board.postings.find((p) => p && typeof p === 'object' && String(p.id) === externalId);
  if (!posting || posting.isListed === false) return { ok: false, reason: 'not_found', status: 404 };
  return { ok: true, posting };
}

/** The description as HTML: `descriptionHtml`. Not sanitized. */
export function postingHtml(posting) {
  return typeof posting?.descriptionHtml === 'string' ? posting.descriptionHtml : '';
}

export const ashby = {
  ats: 'ashby',
  hosts: [HOST],
  fetchBoard,
  normalize,
};

export default ashby;
