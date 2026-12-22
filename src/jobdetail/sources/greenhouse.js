/**
 * Greenhouse job board: GET /v1/boards/{slug}/jobs?content=true -> { jobs: [...] }.
 *
 *  - posted is `first_published`, not `updated_at`: `updated_at` moves on every
 *    edit, and "posted within 7 days" needs the publish date.
 *  - `content` is HTML that arrives entity-escaped (`&lt;p&gt;`): decoded once here.
 *  - `absolute_url` can be the company's own domain (stripe.com): any http(s) URL passes.
 *  - `offices[]` is not a location fallback: it names offices, not where the job is.
 */

import { decodeEntities } from '../html.js';
import { cleanText, httpUrl, isoDay } from './fields.js';

async function fetchBoard(http, slug) {
  const res = await http.getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`);
  if (!res.ok) return { ok: false, reason: res.reason };
  return Array.isArray(res.data?.jobs) ? { ok: true, postings: res.data.jobs } : { ok: false, reason: 'parse' };
}

function normalize(posting) {
  if (!posting || typeof posting !== 'object') return null;
  const externalId = String(posting.id ?? '').trim();
  const title = cleanText(posting.title, 300);
  const url = httpUrl(posting.absolute_url);
  if (!externalId || !title || !url) return null;
  return {
    externalId,
    title,
    company: cleanText(posting.company_name, 200) || null,
    url,
    html: typeof posting.content === 'string' ? decodeEntities(posting.content) : '',
    loc: cleanText(posting.location?.name, 200) || null,
    locationRaw: cleanText(posting.location?.name, 1000),
    posted: isoDay(posting.first_published) ?? isoDay(posting.updated_at),
    workplace: null,
    countryHints: [],
  };
}

export const greenhouse = { fetchBoard, normalize };
