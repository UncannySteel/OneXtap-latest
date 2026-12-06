// ATS sources: normalize() against trimmed live responses (test/fixtures/ats)
// and fetchBoard() against a fake http client. No network.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SOURCES, getSource } from '../../collector/sources/index.js';
import greenhouseDefault, { greenhouse } from '../../collector/sources/greenhouse.js';
import leverDefault, { lever } from '../../collector/sources/lever.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/ats/${name}`, import.meta.url), 'utf8'));
const figma = fixture('greenhouse-figma.json');
const stripe = fixture('greenhouse-stripe.json');
const spotify = fixture('lever-spotify.json');
const paytm = fixture('lever-paytm.json');

const REMOTE_TYPES = ['remote', 'hybrid', 'onsite', 'unknown'];

function assertValidJob(job, label) {
  assert.ok(job, `${label}: normalized`);
  assert.deepEqual(
    Object.keys(job).sort(),
    ['apply_url', 'countries', 'description_text', 'external_id', 'location_raw', 'posted_at', 'remote_type', 'title'],
    label,
  );
  assert.equal(typeof job.external_id, 'string', label);
  assert.ok(job.external_id.length > 0, label);
  assert.ok(job.title.length > 0 && job.title.length <= 300, label);
  assert.equal(job.title, job.title.trim(), label);
  assert.equal(typeof job.description_text, 'string', label);
  assert.ok(job.description_text.length > 0, `${label}: has a description`);
  assert.ok(job.location_raw === null || (typeof job.location_raw === 'string' && job.location_raw.length <= 500), label);
  assert.ok(Array.isArray(job.countries), label);
  for (const c of job.countries) assert.match(c, /^[A-Z]{2}$/, label);
  assert.deepEqual(job.countries, [...new Set(job.countries)].sort(), label);
  assert.ok(REMOTE_TYPES.includes(job.remote_type), `${label}: ${job.remote_type}`);
  const url = new URL(job.apply_url);
  assert.ok(url.protocol === 'http:' || url.protocol === 'https:', label);
  assert.ok(job.posted_at === null || new Date(job.posted_at).toISOString() === job.posted_at, label);
  assert.doesNotMatch(job.description_text, /<\/?[a-zA-Z][^>]*>/, `${label}: no tags`);
  assert.doesNotMatch(job.description_text, /&(#\d+|#x[0-9a-f]+|[a-z]+);/i, `${label}: no entities`);
  assert.doesNotMatch(job.description_text, /\xa0|\n{3,}/, label);
}

function find(list, id, key = 'id') {
  const hit = list.find((p) => String(p[key]) === id);
  assert.ok(hit, `fixture has ${id}`);
  return hit;
}

// ------------------------------------------------------------ registry

test('SOURCES holds greenhouse, lever, ashby and smartrecruiters; default and named exports agree', () => {
  assert.deepEqual(Object.keys(SOURCES).sort(), ['ashby', 'greenhouse', 'lever', 'smartrecruiters']);
  assert.equal(SOURCES.greenhouse, greenhouse);
  assert.equal(SOURCES.lever, lever);
  assert.equal(greenhouseDefault, greenhouse);
  assert.equal(leverDefault, lever);
  assert.deepEqual(Object.keys(greenhouse).sort(), ['ats', 'fetchBoard', 'hosts', 'normalize']);
  assert.deepEqual(Object.keys(lever).sort(), ['ats', 'fetchBoard', 'hosts', 'normalize']);
  assert.deepEqual(greenhouse.hosts, ['boards-api.greenhouse.io']);
  assert.deepEqual(lever.hosts, ['api.lever.co', 'api.eu.lever.co']);
});

test('getSource returns a source or null, never an inherited property', () => {
  assert.equal(getSource('greenhouse'), greenhouse);
  assert.equal(getSource('lever'), lever);
  for (const bad of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'workday', '', undefined, null, 5, {}]) {
    assert.equal(getSource(bad), null, String(bad));
  }
});

// --------------------------------------------------------- greenhouse

test('greenhouse fixtures: every posting normalizes to a valid CommonJob', () => {
  assert.ok(figma.jobs.length >= 6 && stripe.jobs.length >= 6);
  for (const [name, fx, slug] of [['figma', figma, 'figma'], ['stripe', stripe, 'stripe']]) {
    for (const posting of fx.jobs) {
      assertValidJob(greenhouse.normalize(posting, { slug }), `${name} ${posting.id}`);
    }
  }
});

test('greenhouse: Figma multi-location posting with a "•" list', () => {
  const job = greenhouse.normalize(find(figma.jobs, '6224661004'), { slug: 'figma' });
  assert.equal(job.external_id, '6224661004');
  assert.equal(job.title, 'Manager, Software Engineering - External Platform');
  assert.equal(job.location_raw, 'New York, NY • United States');
  assert.equal(job.apply_url, 'https://boards.greenhouse.io/figma/jobs/6224661004?gh_jid=6224661004');
  // first_published, not updated_at (2026-10-27)
  assert.equal(job.posted_at, '2026-10-19T21:44:06.000Z');
  assert.deepEqual(job.countries, ['US']);
  assert.equal(job.remote_type, 'onsite');
  assert.match(job.description_text, /Figma is growing our team of passionate creatives and builders/);
});

test('greenhouse: Figma "; "-separated locations and an HTML-escaped body', () => {
  const posting = find(figma.jobs, '5564202004');
  assert.match(posting.content, /&lt;/);
  const job = greenhouse.normalize(posting, { slug: 'figma' });
  assert.equal(job.location_raw, 'New York, NY; San Francisco, CA');
  assert.equal(job.posted_at, '2025-06-12T23:51:03.000Z');
  assert.deepEqual(job.countries, ['US']);
  assert.doesNotMatch(job.description_text, /&lt;|&gt;|&amp;/);
});

test('greenhouse: Stripe apply URLs stay on the company domain', () => {
  const job = greenhouse.normalize(find(stripe.jobs, '8201690'), { slug: 'stripe' });
  assert.equal(job.apply_url, 'https://stripe.com/jobs/search?gh_jid=8201690');
  assert.equal(job.title, 'Account Executive, DACH, Commercial (Existing Business)');
  assert.equal(job.location_raw, 'Dublin or Germany (Berlin or Remote)');
  assert.deepEqual(job.countries, ['DE', 'IE']);
  assert.equal(job.remote_type, 'remote');
  assert.equal(job.posted_at, '2026-09-14T17:14:36.000Z');
  assert.match(job.description_text, /Stripe is a financial infrastructure platform for businesses/);
  for (const p of stripe.jobs) {
    assert.equal(new URL(greenhouse.normalize(p).apply_url).hostname, 'stripe.com');
  }
});

test('greenhouse: Stripe engineering postings, remote and Canada/US', () => {
  const remote = greenhouse.normalize(find(stripe.jobs, '8190048'));
  assert.equal(remote.location_raw, 'US-Remote');
  assert.deepEqual(remote.countries, ['US']);
  assert.equal(remote.remote_type, 'remote');
  const eng = greenhouse.normalize(find(stripe.jobs, '7292520'));
  assert.equal(eng.title, 'Backend Engineer, Developer & End-user Experience Platform');
  assert.deepEqual(eng.countries, ['CA', 'US']);
  assert.equal(eng.remote_type, 'remote');
  assert.equal(eng.posted_at, '2025-11-07T01:48:57.000Z');
});

test('greenhouse: title is whitespace-collapsed ("\\tBackend / API Engineer, Radar")', () => {
  const posting = find(stripe.jobs, '8301379');
  assert.match(posting.title, /^\s/);
  const job = greenhouse.normalize(posting);
  assert.equal(job.title, 'Backend / API Engineer, Radar');
  assert.deepEqual(job.countries, ['CA']);
});

test('greenhouse: offices[] decide the country only when the location names none', () => {
  const base = { id: 1, title: 'Engineer', absolute_url: 'https://example.com/j/1', first_published: '2026-01-02T03:04:05Z' };
  const viaOffices = greenhouse.normalize({
    ...base,
    location: { name: 'Somewhere' },
    offices: [{ name: 'Canada' }, { name: 'US' }],
  });
  assert.deepEqual(viaOffices.countries, ['CA', 'US']);
  assert.equal(viaOffices.remote_type, 'onsite'); // unknown from the text, taken from offices
  // Location text with a country wins; offices are ignored.
  const textWins = greenhouse.normalize({ ...base, location: { name: 'Berlin' }, offices: [{ name: 'Canada' }] });
  assert.deepEqual(textWins.countries, ['DE']);
  // A remote reading from the first parse is kept.
  const keep = greenhouse.normalize({ ...base, location: { name: 'Remote' }, offices: [{ name: 'Canada' }] });
  assert.deepEqual(keep.countries, ['CA']);
  assert.equal(keep.remote_type, 'remote');
  const none = greenhouse.normalize({ ...base, location: { name: '' } });
  assert.equal(none.location_raw, null);
  assert.deepEqual(none.countries, []);
  assert.equal(none.remote_type, 'unknown');
});

test('greenhouse: posted_at falls back to updated_at, then null; long fields are cut', () => {
  const base = { id: 7, title: 'T', absolute_url: 'https://example.com/7', location: { name: 'Paris' } };
  assert.equal(greenhouse.normalize({ ...base, updated_at: '2026-03-04T00:00:00Z' }).posted_at, '2026-03-04T00:00:00.000Z');
  assert.equal(greenhouse.normalize({ ...base, first_published: 'garbage', updated_at: '2026-03-04T00:00:00Z' }).posted_at, '2026-03-04T00:00:00.000Z');
  assert.equal(greenhouse.normalize(base).posted_at, null);
  assert.equal(greenhouse.normalize({ ...base, first_published: 12345 }).posted_at, null);
  const long = greenhouse.normalize({ ...base, title: 'x'.repeat(400), location: { name: 'y'.repeat(600) } });
  assert.equal(long.title.length, 300);
  assert.equal(long.location_raw.length, 500);
  assert.equal(greenhouse.normalize({ ...base, id: 0 }).external_id, '0');
});

test('greenhouse: normalize returns null for unusable postings and never throws', () => {
  const ok = { id: 1, title: 'T', absolute_url: 'https://example.com/1' };
  assert.ok(greenhouse.normalize(ok));
  const bad = [
    { ...ok, id: undefined },
    { ...ok, id: null },
    { ...ok, id: '' },
    { ...ok, title: '' },
    { ...ok, title: '   ' },
    { ...ok, title: 5 },
    { ...ok, absolute_url: 'javascript:alert(1)' },
    { ...ok, absolute_url: 'mailto:a@b.co' },
    { ...ok, absolute_url: '/relative/path' },
    { ...ok, absolute_url: 'ftp://example.com/x' },
    { ...ok, absolute_url: '' },
    { ...ok, absolute_url: undefined },
    null, undefined, 'string', 42, [], [ok], true,
  ];
  for (const p of bad) assert.equal(greenhouse.normalize(p, { slug: 'x' }), null, JSON.stringify(p));
  const garbage = [{ ...ok, location: 5 }, { ...ok, location: null, offices: 'x' }, { ...ok, offices: [null, 3, {}], content: {} }];
  for (const p of garbage) assert.doesNotThrow(() => greenhouse.normalize(p));
  assert.doesNotThrow(() => greenhouse.normalize({ get id() { throw new Error('boom'); } }));
  assert.equal(greenhouse.normalize({ get id() { throw new Error('boom'); } }), null);
});

// -------------------------------------------------------------- lever

test('lever fixture: every posting normalizes to a valid CommonJob', () => {
  assert.ok(spotify.length >= 6);
  for (const posting of spotify) {
    assertValidJob(lever.normalize(posting, { slug: 'spotify' }), `spotify ${posting.id}`);
  }
  const types = new Set(spotify.map((p) => p.workplaceType));
  assert.deepEqual([...types].sort(), ['hybrid', 'onsite', 'remote']);
});

test('lever: remote, multi-location; requirements come from lists[]', () => {
  const posting = find(spotify, 'cf13d272-92ac-407d-89bf-7f20d20f7961');
  const job = lever.normalize(posting, { slug: 'spotify' });
  assert.equal(job.external_id, 'cf13d272-92ac-407d-89bf-7f20d20f7961');
  assert.equal(job.title, 'Account Executive - Enterprise, Spotify Technology');
  assert.equal(job.location_raw, 'New York, NY • San Francisco, CA');
  assert.equal(job.apply_url, 'https://jobs.lever.co/spotify/cf13d272-92ac-407d-89bf-7f20d20f7961/apply');
  assert.equal(job.posted_at, '2026-10-23T14:56:33.133Z');
  assert.deepEqual(job.countries, ['US']);
  assert.equal(job.remote_type, 'remote');
  // The requirement is only in lists[].content, never in descriptionPlain.
  assert.ok(!posting.descriptionPlain.includes('quota-carrying'));
  assert.match(job.description_text, /Who You Are\n• You have 5\+ years of experience in a quota-carrying sales role/);
  assert.ok(job.description_text.startsWith(posting.descriptionPlain.trim().slice(0, 80)));
  assert.ok(job.description_text.endsWith(posting.additionalPlain.trim().slice(-80)));
});

test('lever: empty descriptionPlain still yields a description from lists[]', () => {
  const posting = find(spotify, '529a1618-32b9-4619-b727-ae28ddf0dc61');
  assert.equal(posting.descriptionPlain, '');
  const job = lever.normalize(posting);
  assert.equal(job.title, 'Demand Generation & Campaign Operations Manager');
  assert.equal(job.location_raw, 'London • Stockholm');
  assert.deepEqual(job.countries, ['GB', 'SE']);
  assert.equal(job.remote_type, 'remote');
  assert.equal(job.posted_at, '2026-11-24T20:19:34.682Z');
  // descriptionPlain is empty, so the HTML description opens the text, then lists[]
  assert.match(job.description_text, /What You'll Do\n\u2022 Website, personalization and SEO: Own performance/);
  assert.match(job.description_text, /Own GA4 and GTM tracking/);
});

test('lever: onsite and hybrid workplaceType, country and engineering titles', () => {
  const onsite = lever.normalize(find(spotify, '785989a6-b219-43b1-92d9-750a67054f24'));
  assert.equal(onsite.title, 'AV Engineer - Platform');
  assert.equal(onsite.location_raw, 'Stockholm');
  assert.deepEqual(onsite.countries, ['SE']);
  assert.equal(onsite.remote_type, 'onsite');
  assert.equal(onsite.posted_at, '2026-10-09T09:18:28.142Z');

  const hybrid = lever.normalize(find(spotify, '186b763a-2a61-4563-8813-ff6b40c9c8a7'));
  assert.equal(hybrid.title, 'Backend Engineer - Data Platform');
  assert.deepEqual(hybrid.countries, ['GB', 'SE']);
  assert.equal(hybrid.remote_type, 'hybrid');
  assert.equal(hybrid.apply_url, 'https://jobs.lever.co/spotify/186b763a-2a61-4563-8813-ff6b40c9c8a7/apply');
});

test('lever: empty descriptionPlain falls back to the HTML body, once', () => {
  assert.equal(paytm.length, 3);
  for (const p of paytm) assertValidJob(lever.normalize(p, { slug: 'paytm' }), `paytm ${p.id}`);

  const money = find(paytm, '7da6d28a-6f4b-4d70-975b-5e358f1b3af0');
  assert.equal(money.descriptionPlain, '');
  assert.deepEqual(money.lists, []);
  const a = lever.normalize(money);
  assert.match(a.description_text, /^About: Paytm Money is the wealth-tech and investment platform/);
  assert.match(a.description_text, /Futures & Options/);
  assert.deepEqual(a.countries, ['IN']);
  assert.equal(a.remote_type, 'onsite');

  const corp = find(paytm, '405b278f-a8f4-4b73-91ad-465da86466db');
  assert.equal(corp.descriptionPlain, '');
  const b = lever.normalize(corp);
  assert.match(b.description_text, /^Job Purpose\n\nThe Corporate Development team drives the company\u2019s long-term growth/);
  // description = opening + body: the text must not appear twice
  assert.equal(b.description_text.split('Job Purpose').length, 2);
});

test('lever: description is the fallback only when descriptionBody is empty', () => {
  const base = { id: 'h1', text: 'Dev', applyUrl: 'https://jobs.lever.co/x/h1/apply', descriptionPlain: '' };
  assert.equal(lever.normalize({ ...base, descriptionBody: '<p>Body</p>', description: '<p>Open</p><p>Body</p>' }).description_text, 'Body');
  assert.equal(lever.normalize({ ...base, descriptionBody: '', description: '<p>Open</p>' }).description_text, 'Open');
  assert.equal(lever.normalize({ ...base, descriptionPlain: 'Plain', descriptionBody: '<p>Body</p>' }).description_text, 'Plain');
  const withLists = lever.normalize({ ...base, descriptionBody: '<p>Body</p>', lists: [{ text: 'Reqs', content: '<li>Go</li>' }], additionalPlain: 'End' });
  assert.equal(withLists.description_text, 'Body\n\nReqs\n\u2022 Go\n\nEnd');
});

test('lever: double-encoded entities in the HTML are decoded', () => {
  const posting = find(paytm, 'a05d6a6e-6923-4fae-a1e0-ebe93fe4ec0a');
  assert.match(posting.description + posting.descriptionBody, /&amp;amp;/);
  const job = lever.normalize(posting);
  assertValidJob(job, 'paytm a05d6a6e');
  assert.match(job.description_text, /Procurement & Category Management/);
});

test('lever: location fallbacks, country hint, apply URL fallback, createdAt', () => {
  const base = { id: 'a1', text: 'Dev', applyUrl: 'https://jobs.lever.co/x/a1/apply', hostedUrl: 'https://jobs.lever.co/x/a1' };
  const single = lever.normalize({ ...base, categories: { location: 'Berlin' }, country: 'DE' });
  assert.equal(single.location_raw, 'Berlin');
  assert.deepEqual(single.countries, ['DE']);
  assert.equal(lever.normalize({ ...base, categories: { location: 'Berlin', allLocations: [] } }).location_raw, 'Berlin');
  assert.equal(lever.normalize({ ...base, categories: {} }).location_raw, null);
  assert.equal(lever.normalize({ ...base }).location_raw, null);
  // A country hint helps when the text says nothing.
  assert.deepEqual(lever.normalize({ ...base, categories: { location: 'HQ' }, country: 'FR' }).countries, ['FR']);
  assert.deepEqual(lever.normalize({ ...base, categories: { location: 'HQ' }, country: 5 }).countries, []);
  // workplaceType 'unspecified' is not a workplace.
  assert.equal(lever.normalize({ ...base, categories: { location: 'Berlin' }, workplaceType: 'unspecified' }).remote_type, 'onsite');
  // hostedUrl when applyUrl is missing
  assert.equal(lever.normalize({ ...base, applyUrl: undefined }).apply_url, 'https://jobs.lever.co/x/a1');
  // createdAt must be a finite number
  assert.equal(lever.normalize({ ...base, createdAt: 0 }).posted_at, '1970-01-01T00:00:00.000Z');
  for (const v of [undefined, null, '1700000000000', NaN, Infinity, 1e20]) {
    assert.equal(lever.normalize({ ...base, createdAt: v }).posted_at, null, String(v));
  }
});

test('lever: description joins trimmed parts with blank lines and drops empties', () => {
  const job = lever.normalize({
    id: 'd1',
    text: 'Dev',
    applyUrl: 'https://jobs.lever.co/x/d1/apply',
    descriptionPlain: '  Intro text  ',
    lists: [
      { text: 'Requirements', content: '<ul><li>Go</li><li>SQL &amp; more</li></ul>' },
      { text: '', content: '' },
      { text: 'Heading only', content: '' },
      null,
    ],
    additionalPlain: '\nClosing.\n',
  });
  assert.equal(job.description_text, 'Intro text\n\nRequirements\n• Go\n• SQL & more\n\nHeading only\n\nClosing.');
});

test('lever: NBSP and blank-line runs in the plain fields are tidied', () => {
  const job = lever.normalize({
    id: 'n1',
    text: 'Dev',
    applyUrl: 'https://jobs.lever.co/x/n1/apply',
    descriptionPlain: 'A\u00a0b  c\n \n\u00a0\n\n\nD',
  });
  assert.equal(job.description_text, 'A b c\n\nD');
});

test('lever: normalize returns null for unusable postings and never throws', () => {
  const ok = { id: 'x', text: 'T', applyUrl: 'https://jobs.lever.co/a/x/apply' };
  assert.ok(lever.normalize(ok));
  const bad = [
    { ...ok, id: undefined },
    { ...ok, id: '' },
    { ...ok, text: '' },
    { ...ok, text: ' \n ' },
    { ...ok, applyUrl: 'javascript:alert(1)' },
    { ...ok, applyUrl: 'javascript:alert(1)', hostedUrl: 'mailto:x@y.z' },
    { ...ok, applyUrl: '/x' },
    { ...ok, applyUrl: undefined },
    null, undefined, 'string', 7, [], true,
  ];
  for (const p of bad) assert.equal(lever.normalize(p, { slug: 'x' }), null, JSON.stringify(p));
  const garbage = [{ ...ok, categories: 'x', lists: 'y' }, { ...ok, categories: { allLocations: [1, null, {}] }, lists: [1, 'a', []] }];
  for (const p of garbage) assert.doesNotThrow(() => lever.normalize(p));
  assert.equal(lever.normalize({ get id() { throw new Error('boom'); } }), null);
});

// --------------------------------------------------------- fetchBoard

/** Fake client: answers by URL from a table, records every URL asked. */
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

const GH_URL = 'https://boards-api.greenhouse.io/v1/boards/figma/jobs?content=true';
const LV_US = 'https://api.lever.co/v0/postings/spotify?mode=json';
const LV_EU = 'https://api.eu.lever.co/v0/postings/spotify?mode=json';

test('greenhouse.fetchBoard: ok envelope, company name from the first non-empty company_name', async () => {
  const jobs = [{ id: 1, company_name: '  ' }, { id: 2 }, { id: 3, company_name: ' Figma ' }, { id: 4, company_name: 'Other' }];
  const http = fakeHttp({ [GH_URL]: { ok: true, status: 200, data: { jobs, meta: { total: 4 } }, attempts: 2 } });
  const res = await greenhouse.fetchBoard(http, 'figma');
  assert.deepEqual(res, { ok: true, postings: jobs, companyName: 'Figma', attempts: 2 });
  assert.deepEqual(http.calls, [GH_URL]);
});

test('greenhouse.fetchBoard: no company name, empty board, real fixture', async () => {
  const http = fakeHttp({ [GH_URL]: { ok: true, status: 200, data: { jobs: [] }, attempts: 1 } });
  const res = await greenhouse.fetchBoard(http, 'figma');
  assert.equal(res.ok, true);
  assert.deepEqual(res.postings, []);
  assert.equal('companyName' in res, false);
  const real = await greenhouse.fetchBoard(fakeHttp({ [GH_URL]: { ok: true, status: 200, data: figma, attempts: 1 } }), 'figma');
  assert.equal(real.companyName, 'Figma');
  assert.equal(real.postings.length, figma.jobs.length);
});

test('greenhouse.fetchBoard: wrong envelope shape is a parse failure', async () => {
  for (const data of [[], {}, { jobs: {} }, { jobs: null }, 'x', null]) {
    const http = fakeHttp({ [GH_URL]: { ok: true, status: 200, data, attempts: 1 } });
    assert.deepEqual(await greenhouse.fetchBoard(http, 'figma'), { ok: false, reason: 'parse', status: 200, attempts: 1 });
  }
});

test('greenhouse.fetchBoard: failures pass reason, status and attempts through', async () => {
  for (const failure of [
    { ok: false, status: 404, reason: 'not_found', attempts: 1 },
    { ok: false, status: 503, reason: 'server', attempts: 4 },
    { ok: false, status: 0, reason: 'timeout', attempts: 4 },
    { ok: false, status: 429, reason: 'rate_limited', attempts: 4 },
    { ok: false, status: 200, reason: 'parse', attempts: 1 },
  ]) {
    const res = await greenhouse.fetchBoard(fakeHttp({ [GH_URL]: failure }), 'figma');
    assert.deepEqual(res, failure);
  }
});

test('greenhouse.fetchBoard: never throws, even when the client does', async () => {
  const http = { async getJson() { throw new Error('boom'); } };
  const res = await greenhouse.fetchBoard(http, 'figma').catch((e) => ({ threw: e }));
  assert.equal(res.threw, undefined);
  assert.equal(res.ok, false);
});

test('greenhouse.fetchBoard: invalid slug makes no request; slug is URL-encoded', async () => {
  const http = fakeHttp({});
  for (const slug of ['', ' ', '-x', 'a/b', 'a b', '../x', 'a?b=1', 'x'.repeat(101), undefined, null, 5]) {
    assert.deepEqual(await greenhouse.fetchBoard(http, slug), { ok: false, reason: 'invalid_slug', status: 0, attempts: 0 });
  }
  assert.deepEqual(http.calls, []);
  // SLUG_RE allows '.', '_' and '-', which stay readable in the path.
  const url = 'https://boards-api.greenhouse.io/v1/boards/a.b_c-d/jobs?content=true';
  const ok = fakeHttp({ [url]: { ok: true, status: 200, data: { jobs: [] }, attempts: 1 } });
  assert.equal((await greenhouse.fetchBoard(ok, 'a.b_c-d')).ok, true);
});

test('lever.fetchBoard: ok bare array, no company name', async () => {
  const http = fakeHttp({ [LV_US]: { ok: true, status: 200, data: spotify, attempts: 1 } });
  const res = await lever.fetchBoard(http, 'spotify');
  assert.deepEqual(res, { ok: true, postings: spotify, attempts: 1 });
  assert.deepEqual(http.calls, [LV_US]);
  assert.equal((await lever.fetchBoard(fakeHttp({ [LV_US]: { ok: true, status: 200, data: [], attempts: 1 } }), 'spotify')).ok, true);
});

test('lever.fetchBoard: wrong shape is a parse failure', async () => {
  for (const data of [{}, { postings: [] }, 'x', null, { ok: false, error: 'x' }]) {
    const http = fakeHttp({ [LV_US]: { ok: true, status: 200, data, attempts: 1 } });
    assert.deepEqual(await lever.fetchBoard(http, 'spotify'), { ok: false, reason: 'parse', status: 200, attempts: 1 });
  }
});

test('lever.fetchBoard: a US 404 falls back to the EU host and sums attempts', async () => {
  const http = fakeHttp({
    [LV_US]: { ok: false, status: 404, reason: 'not_found', attempts: 1 },
    [LV_EU]: { ok: true, status: 200, data: spotify, attempts: 2 },
  });
  assert.deepEqual(await lever.fetchBoard(http, 'spotify'), { ok: true, postings: spotify, attempts: 3 });
  assert.deepEqual(http.calls, [LV_US, LV_EU]);
});

test('lever.fetchBoard: 404 on both hosts is the EU outcome, attempts summed', async () => {
  const http = fakeHttp({
    [LV_US]: { ok: false, status: 404, reason: 'not_found', attempts: 1 },
    [LV_EU]: { ok: false, status: 404, reason: 'not_found', attempts: 1 },
  });
  assert.deepEqual(await lever.fetchBoard(http, 'spotify'), { ok: false, reason: 'not_found', status: 404, attempts: 2 });
  // EU answering with a failure or wrong shape is reported as such
  const eu503 = fakeHttp({
    [LV_US]: { ok: false, status: 404, reason: 'not_found', attempts: 1 },
    [LV_EU]: { ok: false, status: 503, reason: 'server', attempts: 4 },
  });
  assert.deepEqual(await lever.fetchBoard(eu503, 'spotify'), { ok: false, reason: 'server', status: 503, attempts: 5 });
  const euParse = fakeHttp({
    [LV_US]: { ok: false, status: 404, reason: 'not_found', attempts: 1 },
    [LV_EU]: { ok: true, status: 200, data: {}, attempts: 1 },
  });
  assert.deepEqual(await lever.fetchBoard(euParse, 'spotify'), { ok: false, reason: 'parse', status: 200, attempts: 2 });
});

test('lever.fetchBoard: only not_found tries the EU host', async () => {
  for (const failure of [
    { ok: false, status: 503, reason: 'server', attempts: 4 },
    { ok: false, status: 0, reason: 'timeout', attempts: 4 },
    { ok: false, status: 0, reason: 'network', attempts: 4 },
    { ok: false, status: 429, reason: 'rate_limited', attempts: 4 },
    { ok: false, status: 403, reason: 'http', attempts: 1 },
    { ok: false, status: 200, reason: 'parse', attempts: 1 },
  ]) {
    const http = fakeHttp({ [LV_US]: failure });
    assert.deepEqual(await lever.fetchBoard(http, 'spotify'), failure);
    assert.deepEqual(http.calls, [LV_US], failure.reason);
  }
});

test('lever.fetchBoard: invalid slug makes no request, and it never throws', async () => {
  const http = fakeHttp({});
  for (const slug of ['', 'a/b', '..', 'a b', undefined, 7]) {
    assert.deepEqual(await lever.fetchBoard(http, slug), { ok: false, reason: 'invalid_slug', status: 0, attempts: 0 });
  }
  assert.deepEqual(http.calls, []);
  const res = await lever.fetchBoard({ async getJson() { throw new Error('boom'); } }, 'spotify').catch((e) => ({ threw: e }));
  assert.equal(res.threw, undefined);
  assert.equal(res.ok, false);
});
