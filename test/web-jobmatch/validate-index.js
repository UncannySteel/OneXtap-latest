// Checks a written jobs index: manifest, shards and every job row.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { ROLES, LEVELS } from '../../src/jobmatch/index.js';

const KEYS = ['id', 'ats', 'slug', 'externalId', 'company', 'title', 'url', 'loc', 'countries', 'remote', 'posted', 'level', 'roles', 'groups', 'req', 'pref', 'minYears', 'degree', 'hash'];
const GROUP_OF = new Map(ROLES.map((r) => [r.id, r.group]));
const isStr = (v) => typeof v === 'string';
const isIdList = (v) => Array.isArray(v) && v.every((s) => isStr(s) && /^[a-z0-9_]+$/.test(s));

function rowErrors(j) {
  const e = [];
  const bad = (m) => e.push(m);
  if (!j || typeof j !== 'object') return ['row is not an object'];
  if (Object.keys(j).sort().join() !== [...KEYS].sort().join()) bad(`keys: ${Object.keys(j).sort().join(',')}`);
  if (j.id !== `${j.ats}:${j.slug}:${j.externalId}`) bad('id is not ats:slug:externalId');
  if (!['greenhouse', 'lever', 'ashby'].includes(j.ats)) bad('ats');
  if (!isStr(j.slug) || !/^[A-Za-z0-9._-]+$/.test(j.slug)) bad('slug');
  if (!isStr(j.externalId)) bad('externalId');
  if (!isStr(j.url) || !/^https?:\/\//.test(j.url)) bad('url');
  if (!isStr(j.title) || !j.title || j.title.length > 300) bad('title');
  if (!isStr(j.company) || !j.company || j.company.length > 200) bad('company');
  if (j.loc !== null && (!isStr(j.loc) || j.loc.length > 200)) bad('loc');
  if (!Array.isArray(j.countries) || !j.countries.every((c) => /^[A-Z]{2}$/.test(c)) || j.countries.join() !== [...new Set(j.countries)].sort().join()) bad('countries');
  if (!['remote', 'hybrid', 'onsite', 'unknown'].includes(j.remote)) bad('remote');
  if (j.level !== null && ![...LEVELS, 'manager'].includes(j.level)) bad('level');
  if (j.degree !== null && !['bachelor', 'master', 'phd'].includes(j.degree)) bad('degree');
  if (!Array.isArray(j.roles) || !j.roles.every((r) => GROUP_OF.has(r))) bad('roles');
  else {
    const want = j.roles.length ? [...new Set(j.roles.map((r) => GROUP_OF.get(r)))] : ['other'];
    if (!Array.isArray(j.groups) || j.groups.slice().sort().join() !== want.sort().join()) bad('groups do not match roles');
  }
  if (!isIdList(j.req) || !isIdList(j.pref)) bad('req/pref');
  else if (j.req.some((s) => j.pref.includes(s))) bad('skill in both req and pref');
  if (j.minYears !== null && !(typeof j.minYears === 'number' && j.minYears >= 0 && j.minYears <= 50)) bad('minYears');
  if (j.posted !== null && !(isStr(j.posted) && /^\d{4}-\d\d-\d\d$/.test(j.posted))) bad('posted');
  if (!isStr(j.hash) || !/^[0-9a-f]{64}$/.test(j.hash)) bad('hash');
  return e;
}

export function indexErrors(dir) {
  const errors = [];
  let m;
  try {
    m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  } catch (err) {
    return [`manifest.json: ${err.message}`];
  }
  const t = m.totals;
  if (m.version !== 1 || !isStr(m.generatedAt) || Number.isNaN(Date.parse(m.generatedAt)) || !isStr(m.extractorVersion) || typeof m.rolesVersion !== 'number') errors.push('manifest header');
  if (!t || ['jobs', 'boards', 'boardsOk', 'boardsFailed'].some((k) => !Number.isInteger(t[k]))) errors.push('manifest totals');
  if (!m.groups || typeof m.groups !== 'object') return [...errors, 'manifest groups'];
  const ids = new Map();
  const named = new Set();
  for (const [g, info] of Object.entries(m.groups)) {
    named.add(info.file);
    let raw;
    let body;
    try {
      raw = readFileSync(join(dir, info.file));
      body = JSON.parse(gunzipSync(raw));
    } catch (err) {
      errors.push(`${g}: ${err.message}`);
      continue;
    }
    if (info.bytes !== raw.length) errors.push(`${g}: bytes ${info.bytes} != ${raw.length}`);
    if (!Array.isArray(body.jobs) || info.count !== body.jobs.length) errors.push(`${g}: count ${info.count} != ${body.jobs?.length}`);
    if (body.version !== 1 || body.group !== g || !isStr(body.generatedAt)) errors.push(`${g}: shard header`);
    for (const j of body.jobs ?? []) {
      for (const r of rowErrors(j)) errors.push(`${g} ${j?.id}: ${r}`);
      if (!j?.groups?.includes(g)) errors.push(`${g} ${j?.id}: not in its groups`);
      const seen = ids.get(j?.id) ?? ids.set(j?.id, { groups: j?.groups ?? [], found: [] }).get(j?.id);
      seen.found.push(g);
    }
  }
  for (const [id, { groups, found }] of ids) {
    if (groups.slice().sort().join() !== found.sort().join()) errors.push(`${id}: in shards ${found} but groups ${groups}`);
  }
  if (t && t.jobs !== ids.size) errors.push(`totals.jobs ${t.jobs} != unique ids ${ids.size}`);
  for (const f of readdirSync(dir)) if (/^jobs-.*\.json\.gz$/.test(f) && !named.has(f)) errors.push(`stray file ${f}`);
  return errors;
}
