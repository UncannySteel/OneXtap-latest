/**
 * SmartRecruiters job-board source for the collector.
 *
 *   GET https://api.smartrecruiters.com/v1/companies/{slug}/postings?limit=100&offset=N
 *       -> { offset, limit, totalFound, content: [...] }
 *   GET https://api.smartrecruiters.com/v1/companies/{slug}/postings/{id}
 *       -> the list entry plus postingUrl, applyUrl, active and jobAd.sections
 *
 * No key is needed. `limit` is capped at 100 silently and the newest
 * `releasedDate` comes first. An unknown slug is a 200 with `totalFound: 0`
 * (slugs are case-sensitive); an unknown posting id is a 404. The list has no
 * description, so every posting needs a detail call. That is 1 + N requests,
 * so N is kept small (plan: docs/plans/active/job-feed.md, "Phase 4
 * contracts"):
 *   1. A posting whose list fields (title, location, releasedDate) match the
 *      stored row, whose embedding is current and whose apply_url is known is
 *      carried: no detail call, and sync keeps what it stored.
 *   2. A carried posting is refetched anyway about once a week, on the days
 *      where (today + fnv1a32(id)) % 7 === 0.
 *   3. At most `maxDetails` detail calls per board per run: changed known
 *      postings first, then new ones, newest first. Known over the cap are
 *      carried; new over the cap are deferred to a later run.
 *   4. A new posting older than the cap cutoff (or undated, with a cutoff) is
 *      never fetched: sync would skip it.
 *   5. Non-English (`language.code` not starting with "en") and non-PUBLIC
 *      postings are dropped at the list.
 *
 * fetchBoard() never throws and any failed list page fails the board (a
 * partial list would deactivate live jobs). normalize() returns null for a
 * posting it cannot use. Nothing here logs.
 *
 * Verified live, 2026-12-06 (Freshworks, Ubisoft2; test/fixtures/ats/):
 *  - `location.country` is lowercase ISO-2; `fullLocation` can hold empty
 *    parts ("Guarulhos, , Brazil").
 *  - `location.remote` / `hybrid` are booleans; both false means on-site.
 *  - Ubisoft2 lists `fr` and `fr-CA` postings next to `en`.
 *  - A detail's `additionalInformation.text` can be empty.
 */

import { SLUG_RE } from '../detect.js';
import { htmlToText } from '../html.js';
import { parseLocation } from '../location.js';

const HOST = 'api.smartrecruiters.com';
const PAGE_SIZE = 100;
const MAX_PAGES = 50;
const DEFAULT_MAX_DETAILS = 400;
const DEFAULT_REFRESH_DAYS = 7;
const DETAIL_CONCURRENCY = 4;
const MIN_CALLS_FOR_FAILURE_RULE = 4;
const MIN_FAILURES_FOR_EARLY_STOP = 8;
const MAX_TITLE = 300;
const MAX_LOCATION = 500;

// The sections used for the description (companyDescription is about the
// company, not the role) and the order of postingHtml's sections.
const DESCRIPTION_SECTIONS = ['jobDescription', 'qualifications', 'additionalInformation'];
const HTML_SECTIONS = [...DESCRIPTION_SECTIONS, 'companyDescription'];
const SECTION_TITLES = {
  jobDescription: 'Job Description',
  qualifications: 'Qualifications',
  additionalInformation: 'Additional Information',
  companyDescription: 'Company Description',
};

const POSTING_ID_RE = /^[A-Za-z0-9-]{1,100}$/;

const base = (slug) => `https://${HOST}/v1/companies/${encodeURIComponent(slug)}/postings`;
const listUrl = (slug, offset) => `${base(slug)}?limit=${PAGE_SIZE}&offset=${offset}`;
const detailUrl = (slug, id) => `${base(slug)}/${encodeURIComponent(id)}`;
const defaultApplyUrl = (slug, id) => `https://jobs.smartrecruiters.com/${encodeURIComponent(slug)}/${encodeURIComponent(id)}`;

/** FNV-1a, 32 bits, over the UTF-16 code units of `text`. Spreads the weekly refresh over the days. */
export function fnv1a32(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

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

const text = (value) => (typeof value === 'string' ? value.trim() : '');

const entryId = (entry) => {
  const id = entry?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id).trim() : '';
};

// "Guarulhos, , Brazil" -> "Guarulhos, Brazil": empty parts and repeated
// commas go. Built from city, region and country when fullLocation is absent.
function tidyLocation(location) {
  if (!location || typeof location !== 'object') return null;
  let parts = text(location.fullLocation).split(',');
  if (!parts.some((p) => p.trim())) {
    parts = [location.city, location.region, text(location.country).toUpperCase()];
  }
  const joined = parts.map(text).filter(Boolean).join(', ').slice(0, MAX_LOCATION).trim();
  return joined || null;
}

function isoDate(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// remote -> hybrid -> on-site (both false); anything else leaves the text to decide.
function workplaceOf(location) {
  if (!location || typeof location !== 'object') return null;
  if (location.remote === true) return 'remote';
  if (location.hybrid === true) return 'hybrid';
  if (location.remote === false && location.hybrid === false) return 'onsite';
  return null;
}

// ------------------------------------------------------------ list filters

// Dropped at the list: a language that is present and not English, a
// visibility that is present and not PUBLIC.
function skipReason(entry) {
  const lang = entry.language?.code;
  if (typeof lang === 'string' && !/^en(?:[-_]|$)/i.test(lang.trim())) return 'language';
  const visibility = entry.visibility;
  if (typeof visibility === 'string' && visibility.trim().toUpperCase() !== 'PUBLIC') return 'language';
  return null;
}

// One list page: { ok: true, entries, total, attempts } or a failed result.
async function readPage(http, slug, offset) {
  let res;
  try {
    res = await http.getJson(listUrl(slug, offset));
  } catch {
    // getJson's contract is "never throws"; a stub or a bug must not break it.
    return { ok: false, reason: 'network', status: 0, attempts: 0 };
  }
  const attempts = res?.attempts ?? 0;
  if (!res?.ok) return { ok: false, reason: res?.reason ?? 'network', status: res?.status ?? 0, attempts };
  const data = res.data;
  if (!data || typeof data !== 'object' || !Array.isArray(data.content) || !Number.isFinite(data.totalFound)) {
    return { ok: false, reason: 'parse', status: res.status ?? 0, attempts };
  }
  return { ok: true, entries: data.content, total: data.totalFound, attempts };
}

// Reads pages until the end, an empty page or MAX_PAGES. Entries are unique by id.
async function readList(http, slug) {
  const entries = [];
  const seen = new Set();
  let attempts = 0;
  let offset = 0;
  let total = 0;
  let done = false;
  for (let page = 0; page < MAX_PAGES && !done; page += 1) {
    const res = await readPage(http, slug, offset);
    attempts += res.attempts;
    if (!res.ok) return { ok: false, reason: res.reason, status: res.status, attempts };
    total = res.total;
    for (const entry of res.entries) {
      const id = entryId(entry);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      entries.push(entry);
    }
    offset += res.entries.length;
    done = res.entries.length === 0 || offset >= total;
  }
  return { ok: true, entries, total, attempts, truncated: !done };
}

function companyNameOf(entries) {
  for (const entry of entries) {
    const name = text(entry?.company?.name);
    if (name) return name;
  }
  return null;
}

// ------------------------------------------------------------- the carry

const sameInstant = (a, b) => {
  if (!a && !b) return true;
  const x = a ? Date.parse(a) : NaN;
  const y = b ? Date.parse(b) : NaN;
  return !Number.isNaN(x) && x === y;
};

// The stored row still describes the list entry: same title, location and
// release instant (the database writes timestamps in its own format, so
// instants are compared, not strings).
function unchanged(entry, known) {
  return known.title === cleanTitle(entry.name)
    && (known.location_raw ?? null) === tidyLocation(entry.location)
    && sameInstant(known.posted_at, isoDate(entry.releasedDate));
}

const refreshDue = (id, today, refreshDays) =>
  Number.isFinite(today) && refreshDays > 0 && (today + fnv1a32(id)) % refreshDays === 0;

// A carried posting keeps the stored apply_url (the default one if the row has none).
const carryOf = (known, slug, id) => ({ apply_url: httpUrl(known.apply_url) ?? defaultApplyUrl(slug, id) });

const releasedMs = (entry) => {
  const ms = Date.parse(entry.releasedDate);
  return Number.isNaN(ms) ? -Infinity : ms;
};

// Splits the filtered list into what needs a detail call and what is carried.
// Returns { carried: Map(id -> carry), queue: [{ entry, id, known }] } where
// the queue is changed known postings first, then new ones, newest first.
function plan(entries, slug, { known, cutoffMs, today, refreshDays }, stats) {
  const carried = new Map();
  const changed = [];
  const fresh = [];
  for (const entry of entries) {
    const id = entryId(entry);
    const row = known?.get(id);
    if (row) {
      const same = unchanged(entry, row) && row.fresh === true && !refreshDue(id, today, refreshDays);
      if (same) carried.set(id, carryOf(row, slug, id));
      else changed.push({ entry, id, known: row });
      continue;
    }
    const at = Date.parse(entry.releasedDate);
    if (!Number.isNaN(cutoffMs) && (Number.isNaN(at) || at < cutoffMs)) {
      stats.skippedCutoff += 1;
      continue;
    }
    fresh.push({ entry, id, known: null });
  }
  // Array.prototype.sort is stable, so equal dates keep the list order.
  fresh.sort((a, b) => releasedMs(b.entry) - releasedMs(a.entry));
  return { carried, queue: [...changed, ...fresh] };
}

// ------------------------------------------------------------- the details

// One detail call -> { kind: 'ok', data } | { kind: 'gone' } | { kind: 'failed' }, plus attempts.
async function readDetail(http, slug, id) {
  let res;
  try {
    res = await http.getJson(detailUrl(slug, id));
  } catch {
    return { kind: 'failed', attempts: 0 };
  }
  const attempts = res?.attempts ?? 0;
  if (!res?.ok) {
    return { kind: res?.reason === 'not_found' || res?.status === 404 ? 'gone' : 'failed', attempts };
  }
  const data = res.data;
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.id === undefined) {
    return { kind: 'failed', attempts };
  }
  return data.active === false ? { kind: 'gone', attempts } : { kind: 'ok', data, attempts };
}

// Runs fn over items with a few in flight; results keep the items' order.
// Once `stop()` is true no new item is started (in-flight ones settle) and
// the results of the items never started are undefined.
async function pool(items, size, fn, stop = () => false) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      if (stop()) return;
      const at = next;
      next += 1;
      if (at >= items.length) return;
      results[at] = await fn(items[at]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return results;
}

const emptyStats = () => ({
  listed: 0, carried: 0, detailed: 0, detailFailed: 0, skippedLanguage: 0, skippedCutoff: 0, deferred: 0,
});

/**
 * @param {object} http  { getJson(url) } as collector/http.js
 * @param {string} slug
 * @param {object} [options] { known: Map(external_id -> { title, location_raw,
 *   posted_at, apply_url, content_hash, fresh }), cutoff (ISO), today (days
 *   since the epoch), maxDetails, refreshDays }
 */
async function fetchBoard(http, slug, {
  known, cutoff, today, maxDetails = DEFAULT_MAX_DETAILS, refreshDays = DEFAULT_REFRESH_DAYS,
} = {}) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
    return { ok: false, reason: 'invalid_slug', status: 0, attempts: 0 };
  }
  try {
    const list = await readList(http, slug);
    if (!list.ok) return list;
    let attempts = list.attempts;
    const stats = emptyStats();
    stats.listed = list.entries.length;

    const kept = [];
    for (const entry of list.entries) {
      if (skipReason(entry)) stats.skippedLanguage += 1;
      else kept.push(entry);
    }

    const cutoffMs = cutoff ? Date.parse(cutoff) : NaN;
    const { carried, queue } = plan(kept, slug, { known, cutoffMs, today, refreshDays }, stats);
    const cap = typeof maxDetails === 'number' && maxDetails >= 0 ? Math.floor(maxDetails) : DEFAULT_MAX_DETAILS;
    const todo = queue.slice(0, cap);
    // Over the cap: a known posting is carried, a new one waits for a later run.
    for (const { id, known: row } of queue.slice(cap)) {
      if (row) carried.set(id, carryOf(row, slug, id));
      else stats.deferred += 1;
    }

    // During an outage every call retries with back-off, so the half-failed
    // rule cannot wait for the end of the loop: stop starting calls once 8
    // have failed (not 404) and they are half or more of those finished.
    let finished = 0;
    let failedNow = 0;
    const outage = () => failedNow >= MIN_FAILURES_FOR_EARLY_STOP && failedNow * 2 >= finished;
    let stopped = false;
    const details = await pool(todo, DETAIL_CONCURRENCY, async ({ id }) => {
      const result = await readDetail(http, slug, id);
      finished += 1;
      if (result.kind === 'failed') failedNow += 1;
      if (outage()) stopped = true;
      return result;
    }, () => stopped);
    const fetched = new Map();
    let failedHard = 0;
    let made = 0;
    todo.forEach((item, i) => {
      const result = details[i];
      if (!result) return; // never started: the early stop
      made += 1;
      attempts += result.attempts;
      if (result.kind === 'ok') fetched.set(item.id, result.data);
      else if (result.kind === 'failed') {
        failedHard += 1;
        if (item.known) carried.set(item.id, carryOf(item.known, slug, item.id));
        else stats.deferred += 1;
      }
    });
    stats.detailed = made;
    stats.detailFailed = failedHard;
    if (stopped) return { ok: false, reason: 'detail_failures', status: 0, attempts, stats };

    // Most of the details failing means the board (or the host) is in trouble:
    // touch nothing and let the failure streak count it.
    if (stats.detailed >= MIN_CALLS_FOR_FAILURE_RULE && failedHard * 2 >= stats.detailed) {
      return { ok: false, reason: 'detail_failures', status: 0, attempts, stats };
    }

    const postings = [];
    for (const entry of kept) {
      const id = entryId(entry);
      if (fetched.has(id)) postings.push({ ...entry, _detail: fetched.get(id) });
      else if (carried.has(id)) postings.push({ ...entry, _carry: carried.get(id) });
    }
    stats.carried = carried.size;
    return {
      ok: true,
      postings,
      attempts,
      companyName: companyNameOf(list.entries),
      truncated: list.truncated,
      stats,
    };
  } catch {
    // Not expected (every call above is guarded); a bug must not break a run.
    return { ok: false, reason: 'network', status: 0, attempts: 0 };
  }
}

/**
 * First page only, no detail calls: proves the board exists for
 * add-companies. `postings` are the entries that pass the list filters.
 * An unknown slug (totalFound 0) is `no postings`.
 */
async function probeBoard(http, slug) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
    return { ok: false, reason: 'invalid_slug', status: 0, attempts: 0 };
  }
  try {
    const page = await readPage(http, slug, 0);
    if (!page.ok) return page;
    if (page.total === 0) return { ok: false, reason: 'no postings', status: 200, attempts: page.attempts };
    return {
      ok: true,
      postings: page.entries.filter((e) => e && typeof e === 'object' && !skipReason(e)),
      attempts: page.attempts,
      companyName: companyNameOf(page.entries),
    };
  } catch {
    return { ok: false, reason: 'network', status: 0, attempts: 0 };
  }
}

// ---------------------------------------------------------------- normalize

// jobDescription, then qualifications, then additionalInformation, as text.
function description(detail) {
  const sections = detail?.jobAd?.sections;
  if (!sections || typeof sections !== 'object') return '';
  return DESCRIPTION_SECTIONS
    .map((key) => htmlToText(sections[key]?.text).trim())
    .filter(Boolean)
    .join('\n\n');
}

function applyUrlOf(posting, slug, id) {
  const detail = posting._detail ?? {};
  return httpUrl(detail.applyUrl) ?? httpUrl(detail.postingUrl) ?? defaultApplyUrl(slug, id);
}

function normalize(posting, { slug } = {}) {
  try {
    if (!posting || typeof posting !== 'object' || Array.isArray(posting)) return null;
    const id = entryId(posting);
    if (!id) return null;
    const title = cleanTitle(posting.name);
    if (!title) return null;
    const hasDetail = posting._detail && typeof posting._detail === 'object';
    const hasCarry = posting._carry && typeof posting._carry === 'object';
    if (!hasDetail && !hasCarry) return null;

    const board = slug ?? posting.company?.identifier;
    if (typeof board !== 'string' || !board) return null;

    const location_raw = tidyLocation(posting.location);
    const country = text(posting.location?.country).toUpperCase();
    const { countries, remote_type } = parseLocation({
      text: location_raw ?? '',
      title,
      countryHints: country ? [country] : [],
      workplace: workplaceOf(posting.location),
    });

    const job = {
      external_id: id,
      title,
      description_text: null,
      location_raw,
      countries,
      remote_type,
      apply_url: null,
      posted_at: isoDate(posting.releasedDate),
    };
    if (hasDetail) {
      job.description_text = description(posting._detail);
      job.apply_url = applyUrlOf(posting, board, id);
    } else {
      job.apply_url = httpUrl(posting._carry.apply_url) ?? defaultApplyUrl(board, id);
      job.carried = true;
    }
    return job;
  } catch {
    return null;
  }
}

// ----------------------------------------------------------- live posting

/**
 * One posting, live (the detail response). A 404 or an inactive posting is
 * `not_found`. Never throws.
 * @returns {Promise<{ ok: true, posting: object } | { ok: false, reason: string, status: number }>}
 */
export async function fetchPosting(http, slug, externalId) {
  const id = typeof externalId === 'number' ? String(externalId) : externalId;
  if (typeof slug !== 'string' || !SLUG_RE.test(slug) || typeof id !== 'string' || !POSTING_ID_RE.test(id)) {
    return { ok: false, reason: 'invalid_id', status: 0 };
  }
  let res;
  try {
    res = await http.getJson(detailUrl(slug, id));
  } catch {
    return { ok: false, reason: 'network', status: 0 };
  }
  if (!res?.ok) return { ok: false, reason: res?.reason ?? 'network', status: res?.status ?? 0 };
  const data = res.data;
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.id === undefined) {
    return { ok: false, reason: 'parse', status: res.status ?? 0 };
  }
  if (data.active === false) return { ok: false, reason: 'not_found', status: 404 };
  return { ok: true, posting: data };
}

const escapeHtml = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

/**
 * The description as HTML: each non-empty section as `<h3>{title}</h3>{text}`
 * (title escaped; text is the API's HTML, not sanitized).
 */
export function postingHtml(posting) {
  const sections = (posting?._detail ?? posting)?.jobAd?.sections;
  if (!sections || typeof sections !== 'object') return '';
  return HTML_SECTIONS
    .filter((key) => typeof sections[key]?.text === 'string' && sections[key].text.trim())
    .map((key) => `<h3>${escapeHtml(text(sections[key].title) || SECTION_TITLES[key])}</h3>${sections[key].text}`)
    .join('');
}

export const smartrecruiters = {
  ats: 'smartrecruiters',
  hosts: [HOST],
  wantsKnownJobs: true,
  fetchBoard,
  probeBoard,
  normalize,
  fetchPosting,
  postingHtml,
};

export default smartrecruiters;
