/**
 * Ashby job board: GET /posting-api/job-board/{slug} -> { jobs: [...] }.
 * No query string: `includeCompensation` is left off (pay is out of scope and
 * is a third of the payload).
 *
 *  - The response has no company name.
 *  - `isListed: false` postings are not on the public board: skipped.
 *  - Some titles start with a space.
 *  - `isRemote` is true on many Hybrid postings, so it is ignored. A posting can
 *    also be remote through a listed location ("Remote (Canada)").
 *  - `address.postalAddress.addressCountry` is a country NAME ("USA", "European
 *    Union"), not an ISO code, so the names go into the parsed text, not into
 *    countryHints and not into `loc` (which people read).
 */

import { cleanText, httpUrl, isoDay } from './fields.js';

async function fetchBoard(http, slug) {
  const res = await http.getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`);
  if (!res.ok) return { ok: false, reason: res.reason };
  return Array.isArray(res.data?.jobs) ? { ok: true, postings: res.data.jobs } : { ok: false, reason: 'parse' };
}

const text = (value) => (typeof value === 'string' ? value.trim() : '');

function normalize(posting) {
  if (!posting || typeof posting !== 'object' || posting.isListed === false) return null;
  const externalId = String(posting.id ?? '').trim();
  const title = cleanText(posting.title, 300);
  const url = httpUrl(posting.applyUrl) ?? httpUrl(posting.jobUrl);
  if (!externalId || !title || !url) return null;
  const places = [posting, ...(Array.isArray(posting.secondaryLocations) ? posting.secondaryLocations : [])]
    .filter((p) => p && typeof p === 'object');
  const locations = [...new Set(places.map((p) => text(p.location)).filter(Boolean))];
  const countries = places.map((p) => text(p.address?.postalAddress?.addressCountry)).filter(Boolean);
  const where = locations.join(' • ');
  return {
    externalId,
    title,
    company: null,
    url,
    html: typeof posting.descriptionHtml === 'string' ? posting.descriptionHtml : '',
    loc: cleanText(where, 200) || null,
    locationRaw: cleanText([...locations, ...countries].join(' • '), 1000),
    posted: isoDay(posting.publishedAt),
    workplace: locations.some((l) => /\bremote\b/i.test(l))
      ? 'remote'
      : typeof posting.workplaceType === 'string' ? posting.workplaceType : null,
    countryHints: [],
  };
}

export const ashby = { fetchBoard, normalize };
