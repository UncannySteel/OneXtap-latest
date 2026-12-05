// Parser for collector/companies.seed.csv: the boards every collector run
// makes sure exist (`ats,slug,name`).
//
// Kept separate from the run loop so the committed file can be validated in a
// unit test with no database. Parsing never throws on bad content: each
// problem becomes an { line, message } error and the good rows still come
// back, so one typo does not hide the rest. Only an unreadable file throws.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ATS_IDS, SLUG_RE } from './detect.js';

export const SEED_FILE = fileURLToPath(new URL('./companies.seed.csv', import.meta.url));

const HEADER = ['ats', 'slug', 'name'];

// Minimal RFC 4180 for one line: a field may be "quoted" with "" as an escaped
// quote, and may hold commas. Returns null on malformed quoting.
function splitLine(line) {
  const fields = [];
  let i = 0;
  while (i <= line.length) {
    let value = '';
    if (line[i] === '"') {
      i += 1;
      for (;;) {
        if (i >= line.length) return null; // unterminated quote
        if (line[i] === '"') {
          if (line[i + 1] === '"') {
            value += '"';
            i += 2;
          } else {
            i += 1;
            break;
          }
        } else {
          value += line[i];
          i += 1;
        }
      }
      while (line[i] === ' ' || line[i] === '\t') i += 1;
      if (i < line.length && line[i] !== ',') return null; // junk after quote
    } else {
      const end = line.indexOf(',', i);
      const stop = end === -1 ? line.length : end;
      value = line.slice(i, stop);
      i = stop;
    }
    fields.push(value.trim());
    if (i >= line.length) break;
    i += 1; // the comma
  }
  return fields;
}

export function parseSeedCsv(text) {
  const rows = [];
  const errors = [];
  const seen = new Set();
  let headerSeen = false;

  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  for (let n = 0; n < lines.length; n += 1) {
    const line = n + 1;
    const raw = lines[n].trim();
    if (!raw || raw.startsWith('#')) continue;

    const fields = splitLine(raw);
    if (!headerSeen) {
      if (!fields || fields.join(',') !== HEADER.join(',')) {
        errors.push({ line, message: `header must be exactly "${HEADER.join(',')}"` });
        return { rows: [], errors };
      }
      headerSeen = true;
      continue;
    }
    if (!fields) {
      errors.push({ line, message: 'malformed quoting' });
      continue;
    }
    if (fields.length !== HEADER.length) {
      errors.push({ line, message: `expected ${HEADER.length} fields, found ${fields.length}` });
      continue;
    }
    const [ats, slug, name] = fields;
    if (!ATS_IDS.includes(ats)) {
      errors.push({ line, message: `unknown ats "${ats}" (expected ${ATS_IDS.join(', ')})` });
      continue;
    }
    if (!SLUG_RE.test(slug)) {
      errors.push({ line, message: `invalid slug "${slug}"` });
      continue;
    }
    const key = `${ats}:${slug}`;
    if (seen.has(key)) {
      errors.push({ line, message: `duplicate ${key}` });
      continue;
    }
    seen.add(key);
    rows.push({ ats, slug, name: name || null });
  }

  if (!headerSeen && !errors.length) {
    errors.push({ line: 1, message: `missing header "${HEADER.join(',')}"` });
  }
  return { rows, errors };
}

export function loadSeedFile(path = SEED_FILE) {
  return parseSeedCsv(readFileSync(path, 'utf8'));
}
