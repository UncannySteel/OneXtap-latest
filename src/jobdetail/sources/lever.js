/**
 * Lever job board: GET /v0/postings/{slug}?mode=json -> [ ...postings ].
 *
 * Boards in Lever's EU region answer 404 on api.lever.co and live on
 * api.eu.lever.co, so a `not_found` (and only that) is retried there.
 *
 *  - The role's responsibilities and requirements are in `lists[]` (heading
 *    `text`, HTML `content`); the description alone is only the intro.
 *  - `createdAt` is epoch milliseconds; `country` is an ISO alpha-2 code.
 *  - Multi-location postings put every place in `categories.allLocations`;
 *    `categories.location` is only the first.
 */

import { cleanText, httpUrl, isoDay } from './fields.js';

const url = (host, slug) => `https://${host}/v0/postings/${encodeURIComponent(slug)}?mode=json`;

const answer = (res) => {
  if (!res.ok) return { ok: false, reason: res.reason };
  return Array.isArray(res.data) ? { ok: true, postings: res.data } : { ok: false, reason: 'parse' };
};

async function fetchBoard(http, slug) {
  const us = await http.getJson(url('api.lever.co', slug));
  if (us.reason === 'not_found') return answer(await http.getJson(url('api.eu.lever.co', slug)));
  return answer(us);
}

const str = (value) => (typeof value === 'string' ? value : '');

function html(posting) {
  const parts = [str(posting.description) || str(posting.descriptionBody)];
  for (const list of Array.isArray(posting.lists) ? posting.lists : []) {
    if (list && typeof list === 'object') parts.push(`<h3>${str(list.text)}</h3><ul>${str(list.content)}</ul>`);
  }
  parts.push(str(posting.additional));
  return parts.filter(Boolean).join('\n');
}

function normalize(posting) {
  if (!posting || typeof posting !== 'object') return null;
  const externalId = String(posting.id ?? '').trim();
  const title = cleanText(posting.text, 300);
  const link = httpUrl(posting.applyUrl) ?? httpUrl(posting.hostedUrl);
  if (!externalId || !title || !link) return null;
  const { allLocations, location } = posting.categories ?? {};
  const all = Array.isArray(allLocations) ? allLocations.filter((l) => typeof l === 'string' && l.trim()) : [];
  const where = all.length ? all.map((l) => l.trim()).join(' • ') : str(location);
  return {
    externalId,
    title,
    company: null,
    url: link,
    html: html(posting),
    loc: cleanText(where, 200) || null,
    locationRaw: cleanText(where, 1000),
    posted: isoDay(posting.createdAt),
    workplace: typeof posting.workplaceType === 'string' ? posting.workplaceType : null,
    countryHints: typeof posting.country === 'string' ? [posting.country] : [],
  };
}

export const lever = { fetchBoard, normalize };
