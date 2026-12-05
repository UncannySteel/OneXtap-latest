// Ashby source: normalize() against trimmed live responses (test/fixtures/ats/ashby-*.json)
// and fetchBoard() against a fake http client. No network.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SOURCES, getSource } from '../../collector/sources/index.js';
import ashbyDefault, { ashby } from '../../collector/sources/ashby.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/ats/${name}`, import.meta.url), 'utf8'));
const ramp = fixture('ashby-ramp.json');
const notion = fixture('ashby-notion.json');
const ALL = [...ramp.jobs, ...notion.jobs];

const id = (prefix) => {
  const hit = ALL.find((p) => p.id.startsWith(prefix));
  assert.ok(hit, `fixture has ${prefix}`);
  return hit;
};
const norm = (prefix) => ashby.normalize(id(prefix));

const REMOTE_TYPES = ['remote', 'hybrid', 'onsite', 'unknown'];

test('ashby is registered; default and named exports agree', () => {
  assert.equal(SOURCES.ashby, ashby);
  assert.equal(ashbyDefault, ashby);
  assert.equal(getSource('ashby'), ashby);
  assert.deepEqual(Object.keys(ashby).sort(), ['ats', 'fetchBoard', 'hosts', 'normalize']);
  assert.equal(ashby.ats, 'ashby');
  assert.deepEqual(ashby.hosts, ['api.ashbyhq.com']);
});

test('fixtures: envelope kept, subset small, every posting normalizes with no nulls', () => {
  for (const f of [ramp, notion]) {
    assert.ok(Array.isArray(f.jobs) && f.jobs.length > 0 && f.jobs.length <= 25);
    assert.equal(typeof f.apiVersion, 'string');
  }
  for (const p of ALL) {
    const job = ashby.normalize(p);
    assert.ok(job, p.id);
    assert.deepEqual(
      Object.keys(job).sort(),
      ['apply_url', 'countries', 'description_text', 'external_id', 'location_raw', 'posted_at', 'remote_type', 'title'],
    );
    assert.equal(job.external_id, p.id);
    assert.ok(job.title.length > 0 && job.title === job.title.trim());
    assert.ok(job.description_text.length > 0);
    assert.equal(typeof job.location_raw, 'string');
    assert.ok(job.countries.length > 0, `${p.id} has a country`);
    for (const c of job.countries) assert.match(c, /^[A-Z]{2}$/);
    assert.ok(REMOTE_TYPES.includes(job.remote_type));
    assert.equal(new URL(job.apply_url).host, 'jobs.ashbyhq.com');
    assert.equal(new Date(job.posted_at).toISOString(), job.posted_at);
    assert.doesNotMatch(job.description_text, /<\/?[a-zA-Z][^>]*>/);
    assert.doesNotMatch(job.description_text, /&(#\d+|#x[0-9a-f]+|[a-z]+);/i);
    assert.doesNotMatch(job.description_text, /\xa0|\n{3,}/);
  }
});

test('apply_url is applyUrl, else jobUrl, http(s) only', () => {
  const p = id('d204e136');
  assert.equal(ashby.normalize(p).apply_url, p.applyUrl);
  assert.equal(ashby.normalize({ ...p, applyUrl: null }).apply_url, p.jobUrl);
  assert.equal(ashby.normalize({ ...p, applyUrl: 'javascript:alert(1)' }).apply_url, p.jobUrl);
  assert.equal(ashby.normalize({ ...p, applyUrl: 'ftp://x.test/a', jobUrl: 'mailto:a@b.c' }), null);
  assert.equal(ashby.normalize({ ...p, applyUrl: undefined, jobUrl: undefined }), null);
});

test('remote: isRemote is ignored (Hybrid, isRemote true, no remote location)', () => {
  for (const prefix of ['d204e136', '7cd46077', 'af262319', '96250bac', '0421eae1', 'a9b33d2b']) {
    const p = id(prefix);
    assert.equal(p.isRemote, true, prefix);
    assert.equal(p.workplaceType, 'Hybrid', prefix);
    assert.equal(ashby.normalize(p).remote_type, 'hybrid', prefix);
  }
});

test('remote: workplaceType Remote wins even when no location says remote', () => {
  for (const prefix of ['658e1d19', '43b37ac5']) {
    assert.equal(id(prefix).workplaceType, 'Remote');
    assert.equal(norm(prefix).remote_type, 'remote', prefix);
  }
});

test('remote: a Hybrid posting with a "Remote (...)" secondary location is remote', () => {
  for (const prefix of ['95f450a1', '34413f8d', '6511d68f', 'f7c4de3c']) {
    const p = id(prefix);
    assert.equal(p.workplaceType, 'Hybrid');
    assert.ok(p.secondaryLocations.some((s) => /^Remote/.test(s.location)), prefix);
    assert.equal(ashby.normalize(p).remote_type, 'remote', prefix);
  }
  assert.deepEqual(norm('34413f8d').countries, ['CA', 'US']);
});

test('remote: a remote PRIMARY location makes a Hybrid or OnSite posting remote', () => {
  const p = id('0378cc97');
  assert.equal(ashby.normalize(p).remote_type, 'onsite');
  assert.equal(ashby.normalize({ ...p, location: 'Remote (Canada)' }).remote_type, 'remote');
  assert.equal(ashby.normalize({ ...p, location: 'Remote (Canada)', workplaceType: 'Hybrid' }).remote_type, 'remote');
});

test('remote: OnSite and workplaceType null', () => {
  for (const prefix of ['0378cc97', '1515fe6d', 'acf6b28d']) {
    assert.equal(id(prefix).workplaceType, 'OnSite');
    assert.equal(norm(prefix).remote_type, 'onsite', prefix);
  }
  for (const prefix of ['a31cd66b', 'f14ce537', '0737c717', 'b741addb']) {
    assert.equal(id(prefix).workplaceType, null);
    assert.equal(norm(prefix).remote_type, 'onsite', prefix); // text fallback: a country was found
  }
  // null workplaceType and a place that resolves to nothing: unknown, not onsite
  assert.equal(ashby.normalize({ ...id('b741addb'), location: 'Nowhereville', address: null }).remote_type, 'unknown');
  // null workplaceType, text says hybrid
  assert.equal(ashby.normalize({ ...id('b741addb'), location: 'London (Hybrid)' }).remote_type, 'hybrid');
});

test('isListed false is skipped; true and absent are kept', () => {
  const p = id('d204e136');
  assert.equal(ashby.normalize({ ...p, isListed: false }), null);
  assert.ok(ashby.normalize({ ...p, isListed: true }));
  const { isListed, ...rest } = p;
  assert.ok(ashby.normalize(rest));
});

test('title: leading space trimmed, whitespace collapsed, cut at 300', () => {
  const lead = id('34413f8d');
  assert.match(lead.title, /^ /);
  assert.equal(ashby.normalize(lead).title, 'Software Engineer, Security, Cloud');
  assert.equal(ashby.normalize({ ...lead, title: ' \tA  \n B ' }).title, 'A B');
  assert.equal(ashby.normalize({ ...lead, title: 'x'.repeat(400) }).title.length, 300);
  assert.equal(ashby.normalize({ ...lead, title: '   ' }), null);
  assert.equal(ashby.normalize({ ...lead, title: undefined }), null);
});

test('countries: address country names resolve ("USA", "United Kingdom"), not added to location_raw', () => {
  const p = id('0378cc97');
  assert.equal(p.address.postalAddress.addressCountry, 'USA');
  const base = { ...p, location: 'Somewhere Unknown', secondaryLocations: [] };
  const usa = ashby.normalize(base);
  assert.deepEqual(usa.countries, ['US']);
  assert.equal(usa.location_raw, 'Somewhere Unknown');
  const uk = ashby.normalize({ ...base, address: { postalAddress: { addressCountry: 'United Kingdom' } } });
  assert.deepEqual(uk.countries, ['GB']);
  // secondary address countries count too
  const multi = ashby.normalize({
    ...base,
    secondaryLocations: [{ location: 'Elsewhere', address: { postalAddress: { addressCountry: 'Canada' } } }],
  });
  assert.deepEqual(multi.countries, ['CA', 'US']);
  assert.equal(multi.location_raw, 'Somewhere Unknown • Elsewhere');
  // no address at all
  assert.deepEqual(ashby.normalize({ ...base, address: undefined }).countries, []);
});

test('location_raw: primary + secondaries, trimmed, unique, joined, capped', () => {
  assert.equal(norm('6511d68f').location_raw,
    'New York, NY (HQ) • Remote (Canada) • San Francisco, CA • Remote (US) • Miami, FL');
  const p = id('d204e136');
  const sec = (...locs) => locs.map((location) => ({ location }));
  const job = ashby.normalize({
    ...p,
    location: ' Berlin ',
    secondaryLocations: [...sec('Paris', 'Berlin', '  ', 'Paris '), null, { location: 5 }, ...sec('Rome')],
  });
  assert.equal(job.location_raw, 'Berlin • Paris • Rome');
  assert.equal(ashby.normalize({ ...p, location: '', secondaryLocations: [] }).location_raw, null);
  assert.equal(ashby.normalize({ ...p, location: undefined, secondaryLocations: undefined }).location_raw, null);
  const long = ashby.normalize({ ...p, location: 'x'.repeat(600) });
  assert.equal(long.location_raw.length, 500);
});

test('description: descriptionPlain tidied; descriptionHtml when it is empty', () => {
  const p = id('d204e136');
  const tidy = ashby.normalize({ ...p, descriptionPlain: 'A&amp;B\u00a0 C\r\n \r\n\r\n\r\nD  \n' });
  assert.equal(tidy.description_text, 'A&B C\n\nD');
  const html = '<p>Build &amp; ship</p><ul><li>One</li><li>Two</li></ul>';
  for (const empty of ['', '  \n ', null, undefined]) {
    const job = ashby.normalize({ ...p, descriptionPlain: empty, descriptionHtml: html });
    assert.match(job.description_text, /Build & ship/);
    assert.match(job.description_text, /One/);
    assert.doesNotMatch(job.description_text, /<|&amp;/);
  }
  assert.equal(ashby.normalize({ ...p, descriptionPlain: '', descriptionHtml: '' }).description_text, '');
  assert.ok(ashby.normalize({ ...p, descriptionPlain: 'plain', descriptionHtml: '<p>html</p>' }).description_text === 'plain');
});

test('posted_at: publishedAt as ISO string, else null', () => {
  const p = id('d204e136');
  assert.equal(ashby.normalize(p).posted_at, '2026-01-12T16:46:17.571Z');
  assert.equal(ashby.normalize({ ...p, publishedAt: '2026-03-04' }).posted_at, '2026-03-04T00:00:00.000Z');
  for (const bad of [null, undefined, '', 'nope', 12345]) {
    assert.equal(ashby.normalize({ ...p, publishedAt: bad }).posted_at, null);
  }
});

test('normalize returns null for unusable postings and never throws', () => {
  const p = id('d204e136');
  assert.equal(ashby.normalize({ ...p, id: undefined }), null);
  assert.equal(ashby.normalize({ ...p, id: null }), null);
  assert.equal(ashby.normalize({ ...p, id: '  ' }), null);
  assert.equal(ashby.normalize({ ...p, id: 42 }).external_id, '42');
  for (const g of [null, undefined, 'x', 5, [], {}]) assert.doesNotThrow(() => ashby.normalize(g));
  assert.equal(ashby.normalize({ get id() { throw new Error('boom'); } }), null);
});

// --------------------------------------------------------- fetchBoard

function fakeHttp(table) {
  const calls = [];
  return {
    calls,
    async getJson(url) {
      calls.push(url);
      const answer = table[url];
      if (!answer) throw new Error(`unexpected request ${url}`);
      return typeof answer === 'function' ? answer() : answer;
    },
  };
}

const URL_RAMP = 'https://api.ashbyhq.com/posting-api/job-board/ramp';

test('ashby.fetchBoard: ok envelope, one request, no query string', async () => {
  const http = fakeHttp({ [URL_RAMP]: { ok: true, status: 200, data: ramp, attempts: 2 } });
  const res = await ashby.fetchBoard(http, 'ramp');
  assert.deepEqual(res, { ok: true, postings: ramp.jobs, attempts: 2 });
  assert.deepEqual(http.calls, [URL_RAMP]);
  const empty = await ashby.fetchBoard(
    fakeHttp({ [URL_RAMP]: { ok: true, status: 200, data: { jobs: [], apiVersion: '1' }, attempts: 1 } }), 'ramp');
  assert.deepEqual(empty, { ok: true, postings: [], attempts: 1 });
});

test('ashby.fetchBoard: 404 is not_found, other failures pass through', async () => {
  for (const failure of [
    { ok: false, status: 404, reason: 'not_found', attempts: 1 },
    { ok: false, status: 503, reason: 'server', attempts: 4 },
    { ok: false, status: 0, reason: 'timeout', attempts: 4 },
    { ok: false, status: 429, reason: 'rate_limited', attempts: 4 },
    { ok: false, status: 200, reason: 'parse', attempts: 1 },
  ]) {
    assert.deepEqual(await ashby.fetchBoard(fakeHttp({ [URL_RAMP]: failure }), 'ramp'), failure);
  }
});

test('ashby.fetchBoard: wrong envelope shape is a parse failure', async () => {
  for (const data of [[], {}, { jobs: {} }, { jobs: null }, 'x', null]) {
    const http = fakeHttp({ [URL_RAMP]: { ok: true, status: 200, data, attempts: 1 } });
    assert.deepEqual(await ashby.fetchBoard(http, 'ramp'), { ok: false, reason: 'parse', status: 200, attempts: 1 });
  }
});

test('ashby.fetchBoard: invalid slug makes no request; a throwing client is a network failure', async () => {
  for (const slug of ['', 'a b', '../x', '-x', 'x'.repeat(101), null, undefined, 5]) {
    const http = fakeHttp({});
    assert.deepEqual(await ashby.fetchBoard(http, slug), { ok: false, reason: 'invalid_slug', status: 0, attempts: 0 });
    assert.deepEqual(http.calls, []);
  }
  const throwing = { getJson: async () => { throw new Error('boom'); } };
  assert.deepEqual(await ashby.fetchBoard(throwing, 'ramp'), { ok: false, reason: 'network', status: 0, attempts: 0 });
  assert.deepEqual(await ashby.fetchBoard({ getJson: async () => undefined }, 'ramp'),
    { ok: false, reason: 'network', status: 0, attempts: 0 });
});
