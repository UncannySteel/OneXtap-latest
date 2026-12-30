// Location text -> { countries, remote } for the job feed. Dictionary: data/locations.js.
//
// parseLocation({ text, title, countryHints, workplace }):
//  1. text is split into places on  • ; | / newline and " or " (never on commas),
//     then each place into ordered segments on "," and " - "; bracketed text
//     becomes extra segments ("Remote (Canada)").
//  2. Remote/hybrid words are stripped; each segment resolves to the first match of:
//     country name or alias; a 2-3 letter UPPERCASE token (region code or ISO
//     code, read in context of the segments before it); region name; city;
//     else the longest n-gram that is any of these. "NA" is never an ISO code.
//     Names that are both country and region/city are settled by the other segments.
//  3. A region after a city of another country replaces the city's country
//     ("London, Ontario" -> CA). When a place ends in an explicit country name
//     (not also a city) and has two segments or an earlier one agrees with it,
//     city/region readings that disagree are dropped ("London, Ontario, Canada" -> CA).
//     Several explicit countries in one place are all kept.
//  4. A US state code with a ZIP of that state makes the whole place a US address,
//     whatever its words also name ("Fort Wayne, IN 46802" is not India, "Lebanon,
//     NH 03766" not Lebanon). A place that names no country is read by its postcode
//     when the format belongs to one country (UK, Canada, an Indian PIN code).
//  5. countries = parsed codes + valid countryHints, unique, sorted.
//  6. remote: a given `workplace` wins; else a remote/hybrid word in the text or a
//     delimited marker in the title ("(Remote)", "- Remote"); else onsite when a
//     country was found; else unknown.
//
// Never throws on odd input.

import { LOCATIONS } from './data/locations.js';

const MAX_TEXT = 5000;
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
// Between places. "or" before a number is Oregon ("Bend, OR 97701").
const PLACE_BREAK = /[•;|/\n\r\u2028\u2029]|\s+or(?!\s+\d)\s+/i;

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

// ------------------------------------------------------------- index

const countryByKey = new Map();
const iso = new Set();
for (const [code, c] of Object.entries(LOCATIONS.countries)) {
  if (code !== 'NA') iso.add(code); // "NA" in a feed means "not available"; Namibia is still found by name
  for (const s of [c.name, ...c.aliases]) {
    const k = norm(s);
    if (k && !countryByKey.has(k)) countryByKey.set(k, code);
  }
}
const regionByName = new Map();
const regionCodes = new Map();
for (const [code, m] of Object.entries(LOCATIONS.regions)) {
  regionCodes.set(code, new Set(Object.keys(m).map((k) => k.toUpperCase())));
  for (const name of Object.values(m)) {
    const k = norm(name);
    if (k && !regionByName.has(k)) regionByName.set(k, code);
  }
}
const cityByKey = new Map();
for (const [city, code] of Object.entries(LOCATIONS.cities)) {
  const k = norm(city);
  if (k && !cityByKey.has(k)) cityByKey.set(k, code);
}
const remote = wordRe(LOCATIONS.remote_words);
const hybrid = wordRe(LOCATIONS.hybrid_words);
const remoteRe = new RegExp(remote.word, 'iu');
const hybridRe = new RegExp(hybrid.word, 'iu');
const stripRe = new RegExp(wordRe([...LOCATIONS.remote_words, ...LOCATIONS.hybrid_words]).word, 'giu');
const remoteTitleRe = titleMarkerRe(remote.body);
const hybridTitleRe = titleMarkerRe(hybrid.body);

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
function exact(key, prior, allowCountry = true) {
  const country = allowCountry ? countryByKey.get(key) : undefined;
  const region = regionByName.get(key);
  const city = cityByKey.get(key);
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

// A 2-3 letter token (rules in the header, step 2).
function shortCode(orig, key, prev, prior) {
  const X = key.toUpperCase();
  if (iso.has(X) && prior.has(X)) return { kind: 'country', codes: [X], alts: [] };
  if (!isUpper(orig)) return null;
  for (const c of prior) {
    if (regionCodes.get(c)?.has(X)) return { kind: 'regioncode', codes: [c], alts: [] };
  }
  if (prev && (prev.kind === 'city' || prev.kind === 'unknown')) {
    for (const c of REGION_CODE_ORDER) {
      if (regionCodes.get(c)?.has(X)) return { kind: 'regioncode', codes: [c], alts: [], dropPrev: true };
    }
  }
  // A US town with a country's name: "Lebanon, IN", "Cuba, MO". Not after a code ("UK, IN").
  if (prev?.kind === 'country' && prev.key.length > 3 && prior.size === 1 && regionCodes.get('US').has(X)) {
    return { kind: 'regioncode', codes: ['US'], alts: [], dropPrev: true };
  }
  if (iso.has(X)) return { kind: 'country', codes: [X], alts: [] };
  return null;
}

// Longest n-gram scan of a segment that no exact rule matched.
function scan(orig, prior, prev) {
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
      let hit = exact(key, have, key.length >= 4 || (short && countryByKey.has(key)));
      if (!hit && short && /^[A-Z]{2,3}$/.test(slice[0].o)) {
        const X = slice[0].o;
        const owner = [...have].find((c) => regionCodes.get(c)?.has(X));
        // "Evansville IN", "Mooresville, IN. Fort Wayne": a state after a town the dictionary lacks
        const afterTown = !found.length && (i > 0 || prev?.kind === 'unknown');
        if (owner) hit = { kind: 'regioncode', codes: [owner] };
        else if (afterTown && regionCodes.get('US').has(X)) hit = { kind: 'regioncode', codes: ['US'] };
        else if (iso.has(X)) hit = { kind: 'country', codes: [X] };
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

function resolveSegment(orig, prev, prior) {
  const key = norm(orig);
  const ex = exact(key, prior);
  if (ex && ex.kind === 'country') return { ...ex, named: true };
  if (/^[a-z]{2,3}$/.test(key)) {
    const b = shortCode(orig, key, prev, prior);
    if (b) return b;
  }
  if (ex) return ex;
  return scan(orig, prior, prev);
}

function parsePlace(place) {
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
    const orig = trimPunct(fold(raw.replace(stripRe, ' ')));
    if (!orig) continue;
    const prior = new Set(segs.flatMap((s) => s.codes));
    const r = resolveSegment(orig, prev, prior);
    const seg = { kind: r.kind, codes: r.codes, own: r.codes, alts: r.alts ?? [], named: !!r.named, key: norm(orig) };
    // A region of another country replaces the city's country ("London, Ontario").
    const regionMoves = r.kind === 'region' && prev && prev.codes[0] !== r.codes[0];
    if (prev && (r.dropPrev || (regionMoves && prev.kind === 'city'))) prev.codes = [];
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
  // A stated country wins over city/region readings that disagree with it.
  const last = segs[segs.length - 1];
  if (last?.named && !cityByKey.has(last.key)) {
    const c = last.codes[0];
    if (segs.length === 2 || segs.some((s) => s !== last && (s.codes.includes(c) || s.own.includes(c)))) {
      for (const s of segs) if (s.kind !== 'country') s.codes = s.codes.filter((x) => x === c);
    }
  }
  return segs.flatMap((s) => s.codes);
}

// --------------------------------------------------------- postcodes

// "IN 46802", "NJ. 08830", "FL 33431-1234": group 1 the state, group 2 the ZIP's first three digits.
const STATE_ZIP = /(?<![\p{L}\p{N}])([A-Z][A-Za-z])[.,]?\s+(\d{3})\d{2}(?:-\d{4})?(?![\p{L}\p{N}])/gu;

// Formats only one country uses. A bare 5- or 6-digit number is left alone: dozens of countries write those, so
// an Indian PIN code needs its label ("PIN 635109"), its hyphen ("Hosur - 635109") or its space ("635 109").
const POSTCODES = [
  ['GB', /(?<![\p{L}\p{N}])[A-Z]{1,2}\d[A-Z\d]? ?\d[ABD-HJLNP-UW-Z]{2}(?![\p{L}\p{N}])/u],
  ['CA', /(?<![\p{L}\p{N}])[ABCEGHJ-NPRSTVXY]\d[A-Z] ?\d[A-Z]\d(?![\p{L}\p{N}])/u],
  ['IN', /(?:(?<!\p{L})pin(?: ?code)?[\s:.\u2013-]*|\p{L}\)?\s*[\u2013-]\s*)[1-8]\d{2} ?\d{3}(?! ?[\p{L}\p{N}])|(?<![\p{N}.+-] ?)[1-8]\d{2} \d{3}(?! ?[\p{L}\p{N}])/iu],
];

// The ZIP has to be one of that state's: "Berlin, DE 10115" is Germany, not Delaware. Israel's old codes fall
// in Illinois' range, so a city of the country the letters stand for keeps its country ("Tel Aviv, IL 61107").
function isUsAddress(place) {
  for (const m of place.matchAll(STATE_ZIP)) {
    const state = m[1].toUpperCase();
    const zip = Number(m[2]);
    const ranges = LOCATIONS.us_zips[state] ?? [];
    if (!ranges.some((from, i) => i % 2 === 0 && zip >= from && zip <= ranges[i + 1])) continue;
    if (!place.slice(0, m.index).split(',').some((s) => cityByKey.get(norm(s)) === state)) return true;
  }
  return false;
}

function placeCountries(place) {
  if (isUsAddress(place)) return ['US'];
  const codes = parsePlace(place);
  if (codes.length) return codes;
  const byPostcode = POSTCODES.find(([, re]) => re.test(place));
  return byPostcode ? [byPostcode[0]] : [];
}

// -------------------------------------------------------------- main

export function parseLocation(input) {
  const { text, title, countryHints, workplace } = input && typeof input === 'object' ? input : {};
  const rawText = typeof text === 'string' ? text.slice(0, MAX_TEXT) : '';
  const rawTitle = typeof title === 'string' ? title.slice(0, MAX_TEXT) : '';

  const found = new Set();
  for (const place of rawText.split(PLACE_BREAK)) {
    for (const code of placeCountries(place)) found.add(code);
  }
  if (Array.isArray(countryHints)) {
    for (const h of countryHints) {
      const code = typeof h === 'string' ? h.trim().toUpperCase() : '';
      if (iso.has(code)) found.add(code);
    }
  }
  const countries = [...found].sort();

  const foldedText = fold(rawText);
  const foldedTitle = fold(rawTitle);
  let remoteType = normalizeWorkplace(workplace);
  if (!remoteType) {
    if (remoteRe.test(foldedText) || remoteTitleRe.test(foldedTitle)) remoteType = 'remote';
    else if (hybridRe.test(foldedText) || hybridTitleRe.test(foldedTitle)) remoteType = 'hybrid';
    else remoteType = countries.length > 0 ? 'onsite' : 'unknown';
  }
  return { countries, remote: remoteType };
}
