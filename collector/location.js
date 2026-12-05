// Location text -> { countries, remote_type } for the job feed.
//
// Dictionary: matching/config/locations.json (ISO 3166-1 alpha-2 countries
// with aliases, US/CA/IN/AU regions, cities, remote and hybrid words).
//
// parseLocation algorithm. "Normalise" = lowercase, NFD with combining marks
// removed, whitespace collapsed, surrounding punctuation trimmed.
//  1. text is split into places on  • ; | / newline  and the word " or "
//     (never on commas).
//  2. Bracketed text in a place becomes extra segments of that place
//     ("Remote (Canada)" -> "Remote" + "Canada").
//  3. Each place is split on "," and on " - ", " – ", " — " into ordered
//     segments.
//  4. Remote/hybrid words are stripped from each segment; empty segments are
//     dropped; the rest is resolved by the first rule that matches:
//       a. exact country name or alias
//       b. a 2-3 letter token, written in uppercase (US state, Canadian
//          province, Australian state, Indian state, or ISO code), read in
//          context: an ISO code or region code of a country an earlier
//          segment already gave wins ("Toronto, CA" -> CA, "Atlanta, GA" ->
//          US); else after a city or unknown word ("City, XX") US, CA, AU
//          state codes in that order, replacing the city's own country
//          ("Dublin, CA" -> US, "London, ON" -> CA); else an uppercase ISO
//          code. Lowercase short words ("in", "to", "us") never match.
//       c. exact region name ("California", "Karnataka")
//       d. exact city
//       e. otherwise the longest n-gram (<= 4 words) that is a country
//          (>= 4 chars, or an uppercase ISO code / alias), region or city;
//          matched words are consumed and scanning continues.
//     A name that is both a country and a region ("Georgia"), or a city and
//     a region ("Victoria"), is settled by the other segments of the place:
//     the reading whose country is already present wins, else the country
//     (or, for city/region, the city). Unresolved segments are ignored, and
//     broad areas ("EMEA", "Europe", "North America", "Worldwide") name no
//     country.
//  5. countries = parsed codes + valid countryHints, unique, sorted.
//  6. remote_type: a given `workplace` wins; else a remote word in the text,
//     or a delimited remote marker in the title ("(Remote)", "[Remote]",
//     "- Remote", "Remote |", ", Remote") -> remote; else hybrid by the same
//     test; else onsite when any country was found; else unknown. "Remote
//     Sensing Engineer" is not a remote title.
//
// parseLocation never throws on odd input. loadLocationConfig throws on a
// missing or malformed dictionary. The module does not log.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DEFAULT_PATH = fileURLToPath(new URL('../matching/config/locations.json', import.meta.url));
const MAX_TEXT = 5000;
const CODE_RE = /^[A-Z]{2}$/;
// Order in which a bare "City, XX" code is read as a region code.
const REGION_CODE_ORDER = ['US', 'CA', 'AU'];
// Broad areas that contain country aliases ("america") or name no country.
const BROAD = new Set([
  'north america', 'south america', 'latin america', 'central america', 'americas', 'emea', 'apac',
  'latam', 'europe', 'worldwide', 'global', 'asia pacific', 'asia-pacific', 'middle east', 'africa',
  'asia', 'oceania', 'european union', 'nordics', 'benelux',
]);

// ---------------------------------------------------------------- strings

const fold = (s) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
const trimPunct = (s) => s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const norm = (s) => trimPunct(fold(s).toLowerCase());
const isUpper = (s) => /^\p{Lu}+$/u.test(s);

function wordRe(words) {
  const alts = [...new Set(words.map(norm).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'));
  const body = alts.length ? alts.join('|') : '(?!)';
  return { body, word: `(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])` };
}

// A word standing alone in a title: inside ( ) or [ ], or set off by
// - – — | : , / (a dash needs spaces around it, so "Remote-first" is not one).
function titleMarkerRe(body) {
  return new RegExp(
    `(?:^|[(\\[|:,/]\\s*|\\s[-\u2013\u2014]\\s)(?:${body})(?:\\s*[)\\]|:,/(\\[]|\\s[-\u2013\u2014]\\s|[\\s.]*$)`,
    'iu',
  );
}

// ------------------------------------------------------------ config

const fileCache = new Map();

function fail(path, why) {
  throw new Error(`Invalid location config ${path}: ${why}`);
}

function validate(cfg, path) {
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(cfg)) fail(path, 'top level must be an object');
  if (typeof cfg.version !== 'number') fail(path, '"version" must be a number');
  if (!isObj(cfg.countries) || Object.keys(cfg.countries).length === 0) fail(path, '"countries" must be a non-empty object');
  const owner = new Map();
  for (const [code, c] of Object.entries(cfg.countries)) {
    if (!CODE_RE.test(code)) fail(path, `country code "${code}" is not two uppercase letters`);
    if (!isObj(c) || typeof c.name !== 'string' || !c.name.trim()) fail(path, `country ${code} needs a name`);
    if (!Array.isArray(c.aliases) || c.aliases.some((a) => typeof a !== 'string' || !a.trim())) {
      fail(path, `country ${code} aliases must be an array of non-empty strings`);
    }
    for (const s of [c.name, ...c.aliases]) {
      const k = norm(s);
      if (owner.has(k) && owner.get(k) !== code) fail(path, `"${s}" names both ${owner.get(k)} and ${code}`);
      owner.set(k, code);
    }
  }
  if (!isObj(cfg.regions)) fail(path, '"regions" must be an object');
  for (const [code, m] of Object.entries(cfg.regions)) {
    if (!cfg.countries[code]) fail(path, `regions: unknown country ${code}`);
    if (!isObj(m) || Object.values(m).some((v) => typeof v !== 'string' || !v.trim())) {
      fail(path, `regions.${code} must map region codes to names`);
    }
  }
  if (!isObj(cfg.cities)) fail(path, '"cities" must be an object');
  for (const [city, code] of Object.entries(cfg.cities)) {
    if (!cfg.countries[code]) fail(path, `city "${city}" points at unknown country ${String(code)}`);
  }
  for (const key of ['remote_words', 'hybrid_words']) {
    if (!Array.isArray(cfg[key]) || cfg[key].some((w) => typeof w !== 'string' || !w.trim())) {
      fail(path, `"${key}" must be an array of non-empty strings`);
    }
  }
  return cfg;
}

export function loadLocationConfig(path = DEFAULT_PATH) {
  if (fileCache.has(path)) return fileCache.get(path);
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot load location config ${path}: ${err.message}`, { cause: err });
  }
  const cfg = validate(raw, path);
  fileCache.set(path, cfg);
  return cfg;
}

// ------------------------------------------------------------- index

const indexCache = new WeakMap();

function indexFor(config) {
  let idx = indexCache.get(config);
  if (idx) return idx;
  const countryByKey = new Map();
  const iso = new Set();
  for (const [code, c] of Object.entries(config.countries ?? {})) {
    iso.add(code);
    for (const s of [c.name, ...(c.aliases ?? [])]) {
      const k = norm(s);
      if (k && !countryByKey.has(k)) countryByKey.set(k, code);
    }
  }
  const regionByName = new Map();
  const regionCodes = new Map();
  for (const [code, m] of Object.entries(config.regions ?? {})) {
    regionCodes.set(code, new Set(Object.keys(m).map((k) => k.toUpperCase())));
    for (const name of Object.values(m)) {
      const k = norm(name);
      if (k && !regionByName.has(k)) regionByName.set(k, code);
    }
  }
  const cityByKey = new Map();
  for (const [city, code] of Object.entries(config.cities ?? {})) {
    const k = norm(city);
    if (k && !cityByKey.has(k)) cityByKey.set(k, code);
  }
  const remote = wordRe(config.remote_words ?? []);
  const hybrid = wordRe(config.hybrid_words ?? []);
  idx = {
    countryByKey, iso, regionByName, regionCodes, cityByKey,
    remoteRe: new RegExp(remote.word, 'iu'),
    hybridRe: new RegExp(hybrid.word, 'iu'),
    stripRe: new RegExp(wordRe([...(config.remote_words ?? []), ...(config.hybrid_words ?? [])]).word, 'giu'),
    remoteTitleRe: titleMarkerRe(remote.body),
    hybridTitleRe: titleMarkerRe(hybrid.body),
  };
  indexCache.set(config, idx);
  return idx;
}

// ------------------------------------------------------- workplace

export function normalizeWorkplace(value) {
  if (typeof value !== 'string') return null;
  const v = value.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  if (v === 'remote') return 'remote';
  if (v === 'hybrid') return 'hybrid';
  if (v === 'onsite' || v === 'on site' || v === 'in office' || v === 'office') return 'onsite';
  return null;
}

// --------------------------------------------------------- resolving

// Exact lookup of a normalised key as country / city / region. Returns
// { kind, codes, alts } or null. When two readings disagree the other
// segments of the place decide (prior = countries found so far).
function exact(idx, key, prior, allowCountry = true) {
  const country = allowCountry ? idx.countryByKey.get(key) : undefined;
  const region = idx.regionByName.get(key);
  const city = idx.cityByKey.get(key);
  let main;
  let other;
  if (country) {
    main = { kind: 'country', code: country };
    other = region ? { kind: 'region', code: region } : city ? { kind: 'city', code: city } : null;
  } else if (city) {
    main = { kind: 'city', code: city };
    other = region ? { kind: 'region', code: region } : null;
  } else if (region) {
    main = { kind: 'region', code: region };
  } else {
    return null;
  }
  if (other && other.code === main.code) other = null;
  if (other && prior.has(other.code) && !prior.has(main.code)) [main, other] = [other, main];
  return { kind: main.kind, codes: [main.code], alts: other ? [other.code] : [] };
}

// A 2-3 letter token (rules in the header, step 4b).
function shortCode(idx, orig, key, prev, prior) {
  const X = key.toUpperCase();
  if (idx.iso.has(X) && prior.has(X)) return { kind: 'country', codes: [X], alts: [] };
  if (!isUpper(orig)) return null;
  for (const c of prior) {
    if (idx.regionCodes.get(c)?.has(X)) return { kind: 'regioncode', codes: [c], alts: [] };
  }
  if (prev && (prev.kind === 'city' || prev.kind === 'unknown')) {
    for (const c of REGION_CODE_ORDER) {
      if (idx.regionCodes.get(c)?.has(X)) return { kind: 'regioncode', codes: [c], alts: [], dropPrev: true };
    }
  }
  if (idx.iso.has(X)) return { kind: 'country', codes: [X], alts: [] };
  return null;
}

// Longest n-gram scan of a segment that no exact rule matched.
function scan(idx, orig, prior) {
  const toks = orig.split(' ').map((t) => ({ o: trimPunct(t), n: norm(t) })).filter((t) => t.n);
  const found = [];
  const kinds = new Set();
  let i = 0;
  while (i < toks.length) {
    let used = 0;
    for (let len = Math.min(4, toks.length - i); len >= 1 && !used; len--) {
      const slice = toks.slice(i, i + len);
      const key = slice.map((t) => t.n).join(' ');
      if (BROAD.has(key)) {
        used = len;
        break;
      }
      const have = new Set([...prior, ...found]);
      const short = len === 1 && isUpper(slice[0].o);
      let hit = exact(idx, key, have, key.length >= 4 || (short && idx.countryByKey.has(key)));
      if (!hit && short && /^[A-Z]{2,3}$/.test(slice[0].o)) {
        const X = slice[0].o;
        const owner = [...have].find((c) => idx.regionCodes.get(c)?.has(X));
        if (owner) hit = { kind: 'regioncode', codes: [owner] };
        else if (idx.iso.has(X)) hit = { kind: 'country', codes: [X] };
      }
      if (hit) {
        found.push(...hit.codes);
        kinds.add(hit.kind);
        used = len;
      }
    }
    i += used || 1;
  }
  if (!found.length) return { kind: 'unknown', codes: [], alts: [] };
  const kind = kinds.has('country') ? 'country' : kinds.has('region') || kinds.has('regioncode') ? 'region' : 'city';
  return { kind, codes: found, alts: [] };
}

function resolveSegment(idx, orig, prev, prior) {
  const key = norm(orig);
  const ex = exact(idx, key, prior);
  if (ex && ex.kind === 'country') return ex;
  if (/^[a-z]{2,3}$/.test(key)) {
    const b = shortCode(idx, orig, key, prev, prior);
    if (b) return b;
  }
  if (ex) return ex;
  return scan(idx, orig, prior);
}

function parsePlace(idx, place) {
  const extras = [];
  const main = place
    .replace(/[([]([^()[\]]*)[)\]]/g, (_m, inner) => {
      extras.push(inner);
      return ' ';
    })
    .replace(/[()[\]]/g, ' ');
  const segs = [];
  let prev = null;
  for (const raw of [main, ...extras].flatMap((s) => fold(s).split(/,|\s[-\u2013\u2014]\s/))) {
    const orig = trimPunct(fold(raw.replace(idx.stripRe, ' ')));
    if (!orig) continue;
    const prior = new Set(segs.flatMap((s) => s.codes));
    const r = resolveSegment(idx, orig, prev, prior);
    if (r.dropPrev && prev && prev.kind === 'city') prev.codes = [];
    const seg = { kind: r.kind, codes: r.codes, alts: r.alts ?? [] };
    segs.push(seg);
    prev = seg;
  }
  // A later segment can settle an earlier ambiguity ("Georgia, USA").
  for (const seg of segs) {
    if (!seg.alts.length || !seg.codes.length) continue;
    const others = new Set(segs.filter((s) => s !== seg).flatMap((s) => s.codes));
    const alt = seg.alts.find((a) => others.has(a));
    if (alt && !others.has(seg.codes[0])) seg.codes = [alt];
  }
  return segs.flatMap((s) => s.codes);
}

// -------------------------------------------------------------- main

export function parseLocation(input, config = loadLocationConfig()) {
  const { text, title, countryHints, workplace } = input && typeof input === 'object' ? input : {};
  const rawText = typeof text === 'string' ? text.slice(0, MAX_TEXT) : '';
  const rawTitle = typeof title === 'string' ? title.slice(0, MAX_TEXT) : '';
  const idx = indexFor(config);

  const found = new Set();
  for (const place of rawText.split(/[•;|/\n\r\u2028\u2029]|\s+or\s+/i)) {
    for (const code of parsePlace(idx, place)) found.add(code);
  }
  if (Array.isArray(countryHints)) {
    for (const h of countryHints) {
      const code = typeof h === 'string' ? h.trim().toUpperCase() : '';
      if (idx.iso.has(code)) found.add(code);
    }
  }
  const countries = [...found].sort();

  const foldedText = fold(rawText);
  const foldedTitle = fold(rawTitle);
  let remote_type = normalizeWorkplace(workplace);
  if (!remote_type) {
    if (idx.remoteRe.test(foldedText) || idx.remoteTitleRe.test(foldedTitle)) remote_type = 'remote';
    else if (idx.hybridRe.test(foldedText) || idx.hybridTitleRe.test(foldedTitle)) remote_type = 'hybrid';
    else remote_type = countries.length > 0 ? 'onsite' : 'unknown';
  }
  return { countries, remote_type };
}
