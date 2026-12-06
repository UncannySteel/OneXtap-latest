// SmartRecruiters source: normalize() against trimmed live responses
// (test/fixtures/ats/smartrecruiters-*.json) and fetchBoard(), probeBoard(),
// fetchPosting() against a fake http client. No network.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SOURCES, getSource } from '../../collector/sources/index.js';
import sr, {
  smartrecruiters, fnv1a32, fetchPosting, postingHtml,
} from '../../collector/sources/smartrecruiters.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/ats/${name}`, import.meta.url), 'utf8'));
const list = fixture('smartrecruiters-list-mixed.json');
const detailFw = fixture('smartrecruiters-detail-freshworks.json');
const detailUbi = fixture('smartrecruiters-detail-ubisoft2.json');

const BASE = 'https://api.smartrecruiters.com/v1/companies';
const ok = (data) => ({ ok: true, status: 200, data, attempts: 1 });
const gone = { ok: false, status: 404, reason: 'not_found', attempts: 1 };
const down = { ok: false, status: 503, reason: 'server', attempts: 4 };

/**
 * A fake http client with the same getJson interface as collector/http.js.
 * `answer(url)` returns a getJson result (or throws); every URL is logged.
 */
function fakeHttp(answer) {
  const calls = [];
  return {
    calls,
    details: () => calls.filter((u) => !u.includes('?')),
    pages: () => calls.filter((u) => u.includes('?')),
    async getJson(url) {
      calls.push(url);
      return answer(url);
    },
  };
}

const pageOf = (url) => Number(new URL(url).searchParams.get('offset'));

// A board of `entries` served in pages of 100; `details` maps id -> answer.
function board(entries, { details = {}, totalFound = entries.length, perPage = 100 } = {}) {
  return fakeHttp((url) => {
    if (url.includes('?')) {
      const offset = pageOf(url);
      return ok({ offset, limit: 100, totalFound, content: entries.slice(offset, offset + perPage) });
    }
    const id = url.split('/').pop();
    return id in details ? details[id] : ok(detailOf(id));
  });
}

function entry(id, over = {}) {
  return {
    id: String(id),
    name: `Engineer ${id}`,
    company: { identifier: 'Acme', name: 'Acme Inc' },
    releasedDate: '2026-12-01T10:00:00.000Z',
    location: { city: 'Berlin', country: 'de', remote: false, hybrid: false, fullLocation: 'Berlin, , Germany' },
    visibility: 'PUBLIC',
    language: { code: 'en' },
    ...over,
  };
}

function detailOf(id, over = {}) {
  return {
    ...entry(id),
    active: true,
    postingUrl: `https://jobs.smartrecruiters.com/Acme/${id}-engineer`,
    applyUrl: `https://jobs.smartrecruiters.com/Acme/${id}-engineer?oga=true`,
    jobAd: { sections: { jobDescription: { title: 'Job Description', text: `<p>Do the work ${id}</p>` } } },
    ...over,
  };
}

// The stored row that matches entry(id) exactly.
function row(id, over = {}) {
  const e = entry(id);
  return {
    title: e.name,
    location_raw: 'Berlin, Germany',
    posted_at: '2026-12-01T10:00:00+00:00', // the database's own timestamp format
    apply_url: `https://jobs.smartrecruiters.com/Acme/${id}-stored`,
    content_hash: `hash-${id}`,
    fresh: true,
    ...over,
  };
}

const known = (...rows) => new Map(rows.map(([id, over]) => [String(id), row(id, over)]));
const ids = (res) => res.postings.map((p) => p.id);

// A `today` on which `id` is (or is not) due for the weekly refresh.
const dueDay = (id) => 7 * 1000 - (fnv1a32(id) % 7);
const notDueDay = (id) => dueDay(id) + 1;

// ------------------------------------------------------------ registry

test('smartrecruiters is registered; default and named exports agree', () => {
  assert.equal(SOURCES.smartrecruiters, smartrecruiters);
  assert.equal(sr, smartrecruiters);
  assert.equal(getSource('smartrecruiters'), smartrecruiters);
  assert.deepEqual(Object.keys(smartrecruiters).sort(), [
    'ats', 'fetchBoard', 'fetchPosting', 'hosts', 'normalize', 'postingHtml', 'probeBoard', 'wantsKnownJobs',
  ]);
  assert.equal(smartrecruiters.ats, 'smartrecruiters');
  assert.deepEqual(smartrecruiters.hosts, ['api.smartrecruiters.com']);
  assert.equal(smartrecruiters.wantsKnownJobs, true);
  assert.equal(smartrecruiters.fetchPosting, fetchPosting);
  assert.equal(smartrecruiters.postingHtml, postingHtml);
});

test('fnv1a32 matches the published test vectors', () => {
  assert.equal(fnv1a32(''), 0x811c9dc5);
  assert.equal(fnv1a32('a'), 0xe40c292c);
  assert.equal(fnv1a32('foobar'), 0xbf9cf968);
});

// ------------------------------------------------------------ normalize

const carried = (e, apply_url = 'https://x.test/apply') => ({ ...e, _carry: { apply_url } });
const detailed = (e, detail = detailFw) => ({ ...e, _detail: detail });
const byId = (id) => list.content.find((e) => e.id === id);

test('fixtures: envelope kept, a small subset, every entry normalizes to a valid job', () => {
  assert.deepEqual(Object.keys(list).sort(), ['content', 'limit', 'offset', 'totalFound']);
  assert.ok(list.content.length >= 10 && list.content.length <= 25);
  for (const e of list.content) {
    const job = smartrecruiters.normalize(detailed(e, detailOf(e.id)), { slug: e.company.identifier });
    assert.ok(job, e.id);
    assert.equal(job.external_id, e.id);
    assert.ok(job.title);
    assert.ok(job.countries.length >= 1, e.id);
    assert.match(job.apply_url, /^https:/);
    assert.ok(['remote', 'hybrid', 'onsite', 'unknown'].includes(job.remote_type), e.id);
    assert.ok(!Number.isNaN(Date.parse(job.posted_at)), e.id);
  }
});

test('normalize: an on-site entry with a detail (freshworks, San Mateo)', () => {
  const e = byId('744000165141779');
  const job = smartrecruiters.normalize(detailed(e, detailFw), { slug: 'Freshworks' });
  assert.equal(job.external_id, '744000165141779');
  assert.equal(job.title, 'Business Development Representative');
  assert.equal(job.location_raw, 'San Mateo, CA, United States');
  assert.deepEqual(job.countries, ['US']);
  assert.equal(job.remote_type, 'onsite');
  assert.equal(job.posted_at, '2026-12-03T23:46:11.962Z');
  assert.equal(job.carried, undefined);
});

test('normalize: remote and hybrid come from location.remote and location.hybrid', () => {
  const remote = smartrecruiters.normalize(carried(byId('744000164381398')), { slug: 'Freshworks' });
  assert.equal(remote.remote_type, 'remote');
  assert.deepEqual(remote.countries, ['US']);
  const hybrid = smartrecruiters.normalize(carried(byId('744000164508300')), { slug: 'Freshworks' });
  assert.equal(hybrid.remote_type, 'hybrid');
  assert.deepEqual(hybrid.countries, ['GB']);
  const onsite = smartrecruiters.normalize(carried(byId('744000162017474')), { slug: 'Freshworks' });
  assert.equal(onsite.remote_type, 'onsite');
  assert.deepEqual(onsite.countries, ['FR']);
});

test('normalize: workplace is null (the text decides) unless both flags are known', () => {
  const e = entry(1, { location: { country: 'de', fullLocation: 'Remote, Germany' } });
  const job = smartrecruiters.normalize(carried(e), { slug: 'Acme' });
  assert.equal(job.remote_type, 'remote');
  const both = entry(2, { location: { country: 'de', remote: true, hybrid: true, fullLocation: 'Berlin, Germany' } });
  assert.equal(smartrecruiters.normalize(carried(both), { slug: 'Acme' }).remote_type, 'remote');
});

test('normalize: empty parts and repeated commas leave fullLocation', () => {
  const guarulhos = smartrecruiters.normalize(carried(byId('744000163478790')), { slug: 'Freshworks' });
  assert.equal(guarulhos.location_raw, 'Guarulhos, Brazil');
  assert.deepEqual(guarulhos.countries, ['BR']);
  const odd = entry(3, { location: { country: 'in', fullLocation: ' Pune , , , India ,' } });
  assert.equal(smartrecruiters.normalize(carried(odd), { slug: 'Acme' }).location_raw, 'Pune, India');
});

test('normalize: without fullLocation the location is built from city, region and country', () => {
  const e = entry(4, { location: { city: 'Lyon', region: '', country: 'fr', remote: false, hybrid: false } });
  const job = smartrecruiters.normalize(carried(e), { slug: 'Acme' });
  assert.equal(job.location_raw, 'Lyon, FR');
  assert.deepEqual(job.countries, ['FR']);
  const none = entry(5, { location: undefined });
  const bare = smartrecruiters.normalize(carried(none), { slug: 'Acme' });
  assert.equal(bare.location_raw, null);
  assert.equal(bare.remote_type, 'unknown');
});

test('normalize: the title is cleaned, an empty one makes the posting unusable', () => {
  const job = smartrecruiters.normalize(carried(entry(6, { name: '  Senior\n  Engineer  ' })), { slug: 'Acme' });
  assert.equal(job.title, 'Senior Engineer');
  assert.equal(smartrecruiters.normalize(carried(entry(7, { name: '   ' })), { slug: 'Acme' }), null);
  assert.equal(smartrecruiters.normalize(carried(entry(8, { name: 5 })), { slug: 'Acme' }), null);
  assert.equal(smartrecruiters.normalize(carried(entry(9, { id: '  ' })), { slug: 'Acme' }), null);
});

test('normalize: posted_at is releasedDate as ISO, or null', () => {
  const at = smartrecruiters.normalize(carried(entry(10, { releasedDate: '2026-01-02T03:04:05Z' })), { slug: 'Acme' });
  assert.equal(at.posted_at, '2026-01-02T03:04:05.000Z');
  for (const releasedDate of [undefined, 'nope', '', 5]) {
    assert.equal(smartrecruiters.normalize(carried(entry(11, { releasedDate })), { slug: 'Acme' }).posted_at, null);
  }
});

test('normalize: the description is jobDescription, qualifications, additionalInformation; not the company', () => {
  const e = byId('744000164381398');
  const job = smartrecruiters.normalize(detailed(e, detailFw), { slug: 'Freshworks' });
  const sections = detailFw.jobAd.sections;
  const text = job.description_text;
  assert.ok(text.length > 1000);
  assert.ok(!text.includes('<'), 'no tags');
  const first = (html) => html.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).slice(0, 3).join(' ');
  const at = (key) => text.indexOf(first(sections[key].text));
  assert.ok(at('jobDescription') >= 0);
  assert.ok(at('jobDescription') < at('qualifications') && at('qualifications') < at('additionalInformation'));
  assert.equal(text.indexOf(first(sections.companyDescription.text)), -1, 'company description is left out');
});

test('normalize: an empty section is skipped; entities in French text are decoded', () => {
  const e = byId('744000165328800');
  const job = smartrecruiters.normalize(detailed(e, detailUbi), { slug: 'Ubisoft2' });
  assert.ok(job.description_text.includes('Description du poste'));
  assert.ok(!job.description_text.includes('&#xa0;') && !job.description_text.includes(' '));
  assert.ok(!/\n{3,}/.test(job.description_text));
  const none = smartrecruiters.normalize(detailed(entry(12), detailOf(12, { jobAd: {} })), { slug: 'Acme' });
  assert.equal(none.description_text, '');
});

test('normalize: apply_url is applyUrl, else postingUrl, else the board URL; always http(s)', () => {
  const e = entry(20);
  const job = (detail) => smartrecruiters.normalize(detailed(e, detail), { slug: 'Acme' });
  assert.equal(job(detailOf(20)).apply_url, 'https://jobs.smartrecruiters.com/Acme/20-engineer?oga=true');
  assert.equal(job(detailOf(20, { applyUrl: undefined })).apply_url, 'https://jobs.smartrecruiters.com/Acme/20-engineer');
  assert.equal(job(detailOf(20, { applyUrl: 'javascript:alert(1)' })).apply_url, 'https://jobs.smartrecruiters.com/Acme/20-engineer');
  assert.equal(job(detailOf(20, { applyUrl: undefined, postingUrl: 'ftp://x' })).apply_url, 'https://jobs.smartrecruiters.com/Acme/20');
  assert.equal(job({ id: '20' }).apply_url, 'https://jobs.smartrecruiters.com/Acme/20');
});

test('normalize: a carried posting has no description, the carried apply_url and carried: true', () => {
  const job = smartrecruiters.normalize(carried(entry(30), 'https://jobs.smartrecruiters.com/Acme/30-stored'), { slug: 'Acme' });
  assert.equal(job.description_text, null);
  assert.equal(job.apply_url, 'https://jobs.smartrecruiters.com/Acme/30-stored');
  assert.equal(job.carried, true);
  const bad = smartrecruiters.normalize(carried(entry(31), 'not a url'), { slug: 'Acme' });
  assert.equal(bad.apply_url, 'https://jobs.smartrecruiters.com/Acme/31');
});

test('normalize: neither a detail nor a carry, junk, and a missing slug give null; it never throws', () => {
  assert.equal(smartrecruiters.normalize(entry(40), { slug: 'Acme' }), null);
  for (const junk of [null, undefined, 5, 'x', [], {}]) assert.equal(smartrecruiters.normalize(junk, { slug: 'Acme' }), null);
  assert.deepEqual(smartrecruiters.normalize(carried(entry(41))), smartrecruiters.normalize(carried(entry(41)), { slug: 'Acme' }), 'slug falls back to company.identifier');
  const loop = carried(entry(42));
  loop.location = { get fullLocation() { throw new Error('boom'); } };
  assert.equal(smartrecruiters.normalize(loop, { slug: 'Acme' }), null);
});

// ------------------------------------------------------------ paging

test('fetchBoard: a bad slug is rejected without a request', async () => {
  const http = fakeHttp(() => assert.fail('no request'));
  for (const slug of ['', 'a b', '../x', undefined, 5]) {
    assert.deepEqual(await smartrecruiters.fetchBoard(http, slug), { ok: false, reason: 'invalid_slug', status: 0, attempts: 0 });
  }
});

test('fetchBoard: one page, every posting detailed; urls, stats and company name', async () => {
  const http = board([entry(1), entry(2)]);
  const res = await smartrecruiters.fetchBoard(http, 'Acme');
  assert.equal(res.ok, true);
  assert.deepEqual(ids(res), ['1', '2']);
  assert.ok(res.postings.every((p) => p._detail && !p._carry));
  assert.equal(res.companyName, 'Acme Inc');
  assert.equal(res.truncated, false);
  assert.equal(res.attempts, 3);
  assert.deepEqual(res.stats, {
    listed: 2, carried: 0, detailed: 2, detailFailed: 0, skippedLanguage: 0, skippedCutoff: 0, deferred: 0,
  });
  assert.equal(http.pages()[0], `${BASE}/Acme/postings?limit=100&offset=0`);
  assert.deepEqual(http.details().sort(), [`${BASE}/Acme/postings/1`, `${BASE}/Acme/postings/2`]);
});

test('fetchBoard: pages until offset reaches totalFound', async () => {
  const entries = Array.from({ length: 250 }, (_, i) => entry(1000 + i));
  const http = board(entries);
  const res = await smartrecruiters.fetchBoard(http, 'Acme', { maxDetails: 0 });
  assert.equal(res.ok, true);
  assert.equal(res.stats.listed, 250);
  assert.equal(res.truncated, false);
  assert.deepEqual(http.pages().map(pageOf), [0, 100, 200]);
});

test('fetchBoard: an empty page ends the list even when totalFound says more', async () => {
  const http = board([entry(1)], { totalFound: 500 });
  const res = await smartrecruiters.fetchBoard(http, 'Acme');
  assert.equal(res.ok, true);
  assert.equal(res.truncated, false);
  assert.deepEqual(http.pages().map(pageOf), [0, 1]);
});

test('fetchBoard: stops after 50 pages and says truncated', async () => {
  const http = fakeHttp((url) => {
    if (!url.includes('?')) return ok(detailOf(url.split('/').pop()));
    const offset = pageOf(url);
    return ok({ offset, limit: 100, totalFound: 100000, content: Array.from({ length: 100 }, (_, i) => entry(offset + i + 1)) });
  });
  const res = await smartrecruiters.fetchBoard(http, 'Acme', { maxDetails: 0 });
  assert.equal(res.ok, true);
  assert.equal(res.truncated, true);
  assert.equal(http.pages().length, 50);
  assert.equal(res.stats.listed, 5000);
});

test('fetchBoard: a board of exactly 50 full pages is not truncated', async () => {
  const entries = Array.from({ length: 5000 }, (_, i) => entry(i + 1));
  const res = await smartrecruiters.fetchBoard(board(entries), 'Acme', { maxDetails: 0 });
  assert.equal(res.truncated, false);
});

test('fetchBoard: a repeated id across pages is listed once', async () => {
  const http = board([entry(1), entry(1), entry(2)]);
  const res = await smartrecruiters.fetchBoard(http, 'Acme');
  assert.deepEqual(ids(res), ['1', '2']);
});

test('fetchBoard: any failed page fails the board, with its reason and the attempts so far', async () => {
  const entries = Array.from({ length: 250 }, (_, i) => entry(1000 + i));
  const http = fakeHttp((url) => (pageOf(url) === 100 ? down : ok({ offset: 0, limit: 100, totalFound: 250, content: entries.slice(pageOf(url), pageOf(url) + 100) })));
  const res = await smartrecruiters.fetchBoard(http, 'Acme');
  assert.deepEqual(res, { ok: false, reason: 'server', status: 503, attempts: 5 });
  assert.equal(http.details().length, 0);
});

test('fetchBoard: a malformed page is a parse failure; a throwing client is a network failure', async () => {
  for (const data of [null, [], { content: 'x', totalFound: 1 }, { content: [] }, { totalFound: 1 }]) {
    const res = await smartrecruiters.fetchBoard(fakeHttp(() => ok(data)), 'Acme');
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'parse');
  }
  const boom = await smartrecruiters.fetchBoard({ getJson: async () => { throw new Error('x'); } }, 'Acme');
  assert.deepEqual(boom, { ok: false, reason: 'network', status: 0, attempts: 0 });
  const slugs = await smartrecruiters.fetchBoard(fakeHttp(() => ({ ok: false, status: 404, reason: 'not_found' })), 'Acme');
  assert.deepEqual(slugs, { ok: false, reason: 'not_found', status: 404, attempts: 0 });
});

test('fetchBoard: an unknown slug (totalFound 0) is an empty board, not a failure', async () => {
  const res = await smartrecruiters.fetchBoard(board([]), 'Nope');
  assert.equal(res.ok, true);
  assert.deepEqual(res.postings, []);
  assert.equal(res.companyName, null);
});

// ------------------------------------------------------------ carry

test('carry: an unchanged, fresh known posting makes no detail call and keeps the stored apply_url', async () => {
  const http = board([entry(1)]);
  const res = await smartrecruiters.fetchBoard(http, 'Acme', { known: known([1]), today: notDueDay('1') });
  assert.deepEqual(res.postings[0]._carry, { apply_url: 'https://jobs.smartrecruiters.com/Acme/1-stored' });
  assert.equal(res.postings[0]._detail, undefined);
  assert.equal(http.details().length, 0);
  assert.equal(res.stats.carried, 1);
  assert.equal(res.stats.detailed, 0);
  const job = smartrecruiters.normalize(res.postings[0], { slug: 'Acme' });
  assert.equal(job.carried, true);
});

test('carry: compares instants, so the database timestamp format does not matter', async () => {
  for (const posted_at of ['2026-12-01T10:00:00+00:00', '2026-12-01T10:00:00.000Z', '2026-12-01 10:00:00+00']) {
    const res = await smartrecruiters.fetchBoard(board([entry(1)]), 'Acme', { known: known([1, { posted_at }]), today: notDueDay('1') });
    assert.ok(res.postings[0]._carry, posted_at);
  }
});

test('carry: not when the row is not fresh', async () => {
  const http = board([entry(1)]);
  const res = await smartrecruiters.fetchBoard(http, 'Acme', { known: known([1, { fresh: false }]), today: notDueDay('1') });
  assert.ok(res.postings[0]._detail);
  assert.equal(res.stats.detailed, 1);
  assert.equal(res.stats.carried, 0);
});

test('carry: not when the title, the location or posted_at changed', async () => {
  const cases = [
    { title: 'Old title' },
    { location_raw: 'Paris, France' },
    { location_raw: null },
    { posted_at: '2026-11-30T10:00:00+00:00' },
    { posted_at: null },
  ];
  for (const over of cases) {
    const res = await smartrecruiters.fetchBoard(board([entry(1)]), 'Acme', { known: known([1, over]), today: notDueDay('1') });
    assert.ok(res.postings[0]._detail, JSON.stringify(over));
    assert.equal(res.stats.carried, 0);
  }
});

test('carry: a posting with no date and no stored date is unchanged', async () => {
  const e = entry(1, { releasedDate: undefined });
  const res = await smartrecruiters.fetchBoard(board([e]), 'Acme', { known: known([1, { posted_at: null }]), today: notDueDay('1') });
  assert.ok(res.postings[0]._carry);
});

test('carry: a row with no usable apply_url is carried with the board URL', async () => {
  const res = await smartrecruiters.fetchBoard(board([entry(1)]), 'Acme', { known: known([1, { apply_url: null }]), today: notDueDay('1') });
  assert.deepEqual(res.postings[0]._carry, { apply_url: 'https://jobs.smartrecruiters.com/Acme/1' });
});

test('refresh: due on the day where (today + fnv1a32(id)) % 7 === 0, once in seven days', async () => {
  const id = '744000165141779';
  const e = entry(id);
  const rows = new Map([[id, row(id)]]);
  const today = dueDay(id);
  assert.equal((today + fnv1a32(id)) % 7, 0);
  const due = await smartrecruiters.fetchBoard(board([e]), 'Acme', { known: rows, today });
  assert.ok(due.postings[0]._detail, 'refetched');
  const dueDays = [];
  for (let d = today; d < today + 14; d += 1) {
    const res = await smartrecruiters.fetchBoard(board([e]), 'Acme', { known: rows, today: d });
    if (res.postings[0]._detail) dueDays.push(d);
  }
  assert.deepEqual(dueDays, [today, today + 7]);
});

test('refresh: spreads the ids over the days; refreshDays is an option; no today means no refresh', async () => {
  const entries = Array.from({ length: 70 }, (_, i) => entry(100 + i));
  const rows = new Map(entries.map((e) => [e.id, row(e.id)]));
  const counts = new Array(7).fill(0);
  for (let d = 0; d < 7; d += 1) {
    const res = await smartrecruiters.fetchBoard(board(entries), 'Acme', { known: rows, today: 20000 + d });
    counts[d] = res.stats.detailed;
  }
  assert.equal(counts.reduce((a, b) => a + b, 0), 70, 'each id once a week');
  assert.ok(counts.every((n) => n > 0), 'every day has some');
  const none = await smartrecruiters.fetchBoard(board(entries), 'Acme', { known: rows });
  assert.equal(none.stats.detailed, 0);
  const daily = await smartrecruiters.fetchBoard(board(entries), 'Acme', { known: rows, today: 20000, refreshDays: 1 });
  assert.equal(daily.stats.detailed, 70);
});

// ------------------------------------------------------------ the cap

test('cap: changed known first, then new newest-first; known over the cap carried, new deferred', async () => {
  const entries = [
    entry(1, { releasedDate: '2026-12-05T00:00:00Z' }),            // new, newest
    entry(2, { releasedDate: '2026-12-01T00:00:00Z' }),            // known, changed
    entry(3, { releasedDate: '2026-12-04T00:00:00Z' }),            // new
    entry(4, { releasedDate: '2026-12-02T00:00:00Z' }),            // known, changed
    entry(5, { releasedDate: '2026-11-01T00:00:00Z' }),            // new, oldest
    entry(6, { releasedDate: '2026-12-03T00:00:00Z' }),            // known, unchanged
  ];
  const rows = known([2, { title: 'old', posted_at: '2026-12-01T00:00:00Z' }], [4, { title: 'old', posted_at: '2026-12-02T00:00:00Z' }], [6, { posted_at: '2026-12-03T00:00:00Z' }]);
  const run = async (maxDetails) => {
    const http = board(entries);
    const res = await smartrecruiters.fetchBoard(http, 'Acme', { known: rows, maxDetails, today: notDueDay('6') });
    return { res, http };
  };

  const all = await run(100);
  assert.equal(all.res.stats.detailed, 5);
  assert.equal(all.res.stats.deferred, 0);
  assert.deepEqual(all.http.details().map((u) => u.split('/').pop()).sort(), ['1', '2', '3', '4', '5']);

  // Room for 3: the two changed known postings, then the newest new one.
  const three = await run(3);
  assert.deepEqual(three.http.details().map((u) => u.split('/').pop()).sort(), ['1', '2', '4']);
  assert.deepEqual(ids(three.res), ['1', '2', '4', '6']);
  assert.equal(three.res.stats.deferred, 2);
  assert.equal(three.res.stats.detailed, 3);
  assert.equal(three.res.stats.carried, 1);

  // Room for 1: one changed known posting; the other is carried, the new ones wait.
  const one = await run(1);
  assert.deepEqual(one.http.details().map((u) => u.split('/').pop()), ['2']);
  assert.deepEqual(ids(one.res), ['2', '4', '6']);
  assert.ok(one.res.postings.find((p) => p.id === '4')._carry);
  assert.equal(one.res.stats.deferred, 3);
  assert.equal(one.res.stats.carried, 2);

  // Room for 0: nothing fetched; known all carried.
  const zero = await run(0);
  assert.equal(zero.http.details().length, 0);
  assert.deepEqual(ids(zero.res), ['2', '4', '6']);
});

test('cap: the default is 400 detail calls', async () => {
  const entries = Array.from({ length: 450 }, (_, i) => entry(i + 1, { releasedDate: new Date(Date.UTC(2026, 11, 1) - i * 60_000).toISOString() }));
  const http = board(entries);
  const res = await smartrecruiters.fetchBoard(http, 'Acme');
  assert.equal(res.stats.detailed, 400);
  assert.equal(res.stats.deferred, 50);
  assert.equal(res.postings.length, 400);
  assert.ok(!ids(res).includes('450') && ids(res).includes('1'), 'the newest were fetched');
});

// ------------------------------------------------------------ cutoff

test('cutoff: a new posting older than the cutoff or undated is never fetched; known ones are not affected', async () => {
  const entries = [
    entry(1, { releasedDate: '2026-12-02T00:00:00Z' }), // new, after the cutoff
    entry(2, { releasedDate: '2026-10-01T00:00:00Z' }), // new, before
    entry(3, { releasedDate: undefined }),              // new, undated
    entry(4, { releasedDate: '2026-10-01T00:00:00Z' }), // known and changed (title), old
  ];
  const http = board(entries);
  const res = await smartrecruiters.fetchBoard(http, 'Acme', {
    known: known([4, { title: 'old', posted_at: '2026-10-01T00:00:00Z' }]), cutoff: '2026-11-01T00:00:00.000Z', today: notDueDay('4'),
  });
  assert.deepEqual(ids(res), ['1', '4']);
  assert.deepEqual(http.details().map((u) => u.split('/').pop()).sort(), ['1', '4']);
  assert.equal(res.stats.skippedCutoff, 2);

  const open = await smartrecruiters.fetchBoard(board(entries), 'Acme', { cutoff: null });
  assert.equal(open.stats.skippedCutoff, 0);
  assert.equal(open.stats.detailed, 4);
  const junk = await smartrecruiters.fetchBoard(board(entries), 'Acme', { cutoff: 'not a date' });
  assert.equal(junk.stats.skippedCutoff, 0);
});

// ------------------------------------------------------------ filters

test('filters: non-English postings are dropped at the list; a missing language is kept', async () => {
  const entries = [
    entry(1),
    entry(2, { language: { code: 'en-GB' } }),
    entry(3, { language: { code: 'EN' } }),
    entry(4, { language: { code: 'fr' } }),
    entry(5, { language: { code: 'fr-CA' } }),
    entry(6, { language: { code: 'ende' } }),
    entry(7, { language: undefined }),
    entry(8, { language: {} }),
  ];
  const http = board(entries);
  const res = await smartrecruiters.fetchBoard(http, 'Acme');
  assert.deepEqual(ids(res), ['1', '2', '3', '7', '8']);
  assert.equal(res.stats.skippedLanguage, 3);
  assert.equal(res.stats.listed, 8);
  assert.equal(http.details().length, 5);
});

test('filters: only PUBLIC postings are kept; a missing visibility is kept', async () => {
  const entries = [
    entry(1),
    entry(2, { visibility: 'INTERNAL' }),
    entry(3, { visibility: 'PRIVATE' }),
    entry(4, { visibility: undefined }),
  ];
  const res = await smartrecruiters.fetchBoard(board(entries), 'Acme');
  assert.deepEqual(ids(res), ['1', '4']);
  assert.equal(res.stats.skippedLanguage, 2, 'language and visibility drops share one counter');
});

test('filters: a stored posting that turns non-English is dropped, so sync deactivates it', async () => {
  const res = await smartrecruiters.fetchBoard(board([entry(1, { language: { code: 'fr' } })]), 'Acme', { known: known([1]), today: notDueDay('1') });
  assert.deepEqual(res.postings, []);
});

test('filters: the live fixture keeps the English entries and drops fr and fr-CA', async () => {
  const http = board(list.content, { totalFound: list.content.length });
  const res = await smartrecruiters.fetchBoard(http, 'Mixed', { maxDetails: 0 });
  const langs = list.content.map((e) => e.language.code);
  assert.ok(langs.includes('fr') && langs.includes('fr-CA') && langs.includes('en-GB'));
  assert.equal(res.stats.skippedLanguage, langs.filter((l) => l.startsWith('fr')).length);
  assert.equal(res.stats.deferred, list.content.length - res.stats.skippedLanguage);
});

// ------------------------------------------------------------ detail failures

test('a detail 404 drops the posting, known or new; it is not a failure', async () => {
  const http = board([entry(1), entry(2)], { details: { 1: gone, 2: gone } });
  const res = await smartrecruiters.fetchBoard(http, 'Acme', { known: known([2, { title: 'old' }]) });
  assert.deepEqual(res.postings, []);
  assert.equal(res.stats.detailed, 2);
  assert.equal(res.stats.detailFailed, 0);
  assert.equal(res.stats.deferred, 0);
  assert.equal(res.stats.carried, 0);
});

test('a detail with active: false drops the posting', async () => {
  const http = board([entry(1), entry(2)], { details: { 1: ok(detailOf(1, { active: false })) } });
  const res = await smartrecruiters.fetchBoard(http, 'Acme');
  assert.deepEqual(ids(res), ['2']);
  assert.equal(res.stats.detailFailed, 0);
});

test('a detail failure carries a known posting and defers a new one', async () => {
  const entries = [entry(1), entry(2), entry(3), entry(4), entry(5)];
  const http = board(entries, { details: { 1: down, 2: down } });
  const res = await smartrecruiters.fetchBoard(http, 'Acme', { known: known([1, { title: 'old' }]), today: notDueDay('1') });
  assert.equal(res.ok, true);
  assert.deepEqual(ids(res), ['1', '3', '4', '5']);
  assert.deepEqual(res.postings[0]._carry, { apply_url: 'https://jobs.smartrecruiters.com/Acme/1-stored' });
  assert.equal(res.stats.detailFailed, 2);
  assert.equal(res.stats.deferred, 1);
  assert.equal(res.stats.carried, 1);
  assert.equal(res.stats.detailed, 5);
});

test('a detail that is not a posting, or whose client throws, is a failure', async () => {
  const http = board([entry(1), entry(2), entry(3), entry(4), entry(5), entry(6)], { details: { 1: ok([]), 2: ok({ nothing: 1 }) } });
  const res = await smartrecruiters.fetchBoard(http, 'Acme');
  assert.equal(res.ok, true);
  assert.equal(res.stats.detailFailed, 2);
  const throwing = {
    async getJson(url) {
      if (url.includes('?')) return ok({ totalFound: 1, content: [entry(1), entry(2), entry(3), entry(4), entry(5)] });
      if (url.endsWith('/1')) throw new Error('boom');
      return ok(detailOf(url.split('/').pop()));
    },
  };
  const res2 = await smartrecruiters.fetchBoard(throwing, 'Acme');
  assert.equal(res2.ok, true);
  assert.equal(res2.stats.detailFailed, 1);
  assert.equal(res2.stats.deferred, 1);
});

test('half-failed rule: 4+ detail calls and half or more failing (not 404) fails the board', async () => {
  const entries = [entry(1), entry(2), entry(3), entry(4)];
  const http = board(entries, { details: { 1: down, 2: down } });
  const res = await smartrecruiters.fetchBoard(http, 'Acme');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'detail_failures');
  assert.equal(res.stats.detailFailed, 2);
  assert.equal(res.stats.detailed, 4);
  assert.equal(res.attempts, 1 + 4 + 4 + 1 + 1, 'list page, two failed (4 attempts each) and two answered');
});

test('half-failed rule: fewer than half, fewer than 4 calls, and 404s do not trip it', async () => {
  const one = await smartrecruiters.fetchBoard(board([entry(1), entry(2), entry(3), entry(4)], { details: { 1: down } }), 'Acme');
  assert.equal(one.ok, true, '1 of 4');
  const three = await smartrecruiters.fetchBoard(board([entry(1), entry(2), entry(3)], { details: { 1: down, 2: down, 3: down } }), 'Acme');
  assert.equal(three.ok, true, 'only 3 calls');
  const missing = await smartrecruiters.fetchBoard(board([entry(1), entry(2), entry(3), entry(4)], { details: { 1: gone, 2: gone, 3: gone } }), 'Acme');
  assert.equal(missing.ok, true, '404s are gone postings');
  assert.deepEqual(ids(missing), ['4']);
});

test('detail calls run a few at a time', async () => {
  let inFlight = 0;
  let peak = 0;
  const entries = Array.from({ length: 12 }, (_, i) => entry(i + 1));
  const http = {
    async getJson(url) {
      if (url.includes('?')) return ok({ totalFound: 12, content: entries });
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight -= 1;
      return ok(detailOf(url.split('/').pop()));
    },
  };
  const res = await smartrecruiters.fetchBoard(http, 'Acme');
  assert.equal(res.stats.detailed, 12);
  assert.ok(peak > 1 && peak <= 4, `peak ${peak}`);
  assert.deepEqual(ids(res), entries.map((e) => e.id), 'list order is kept');
});

// ------------------------------------------------------------ probeBoard

test('probeBoard: the first page only, filtered, no detail calls', async () => {
  const entries = [entry(1), entry(2, { language: { code: 'fr' } }), entry(3, { visibility: 'INTERNAL' })];
  const http = board(entries, { totalFound: 500 });
  const res = await smartrecruiters.probeBoard(http, 'Acme');
  assert.equal(res.ok, true);
  assert.deepEqual(res.postings.map((p) => p.id), ['1']);
  assert.equal(res.companyName, 'Acme Inc');
  assert.equal(res.attempts, 1);
  assert.deepEqual(http.calls, [`${BASE}/Acme/postings?limit=100&offset=0`]);
});

test('probeBoard: totalFound 0 is no postings; failures and bad slugs keep their reasons', async () => {
  assert.deepEqual(await smartrecruiters.probeBoard(board([]), 'Nope'), { ok: false, reason: 'no postings', status: 200, attempts: 1 });
  assert.deepEqual(await smartrecruiters.probeBoard(fakeHttp(() => down), 'Acme'), { ok: false, reason: 'server', status: 503, attempts: 4 });
  assert.equal((await smartrecruiters.probeBoard(fakeHttp(() => ok({})), 'Acme')).reason, 'parse');
  assert.equal((await smartrecruiters.probeBoard(fakeHttp(() => assert.fail('no request')), 'a b')).reason, 'invalid_slug');
  const boom = await smartrecruiters.probeBoard({ getJson: async () => { throw new Error('x'); } }, 'Acme');
  assert.equal(boom.reason, 'network');
});

// ------------------------------------------------------------ fetchPosting

const detailRoute = (slug, id, answer) => ({ [`${BASE}/${slug}/postings/${id}`]: answer });
const routed = (routes) => fakeHttp((url) => routes[url] ?? gone);

test('fetchPosting: GET /postings/{id} gives the detail', async () => {
  const http = routed(detailRoute('Freshworks', '744000164381398', ok(detailFw)));
  assert.deepEqual(await fetchPosting(http, 'Freshworks', '744000164381398'), { ok: true, posting: detailFw });
  assert.deepEqual(http.calls, [`${BASE}/Freshworks/postings/744000164381398`]);
  assert.equal((await fetchPosting(http, 'Freshworks', 744000164381398)).ok, true, 'a numeric id is accepted');
});

test('fetchPosting: a 404 or an inactive posting is not_found; other failures keep their reason', async () => {
  assert.deepEqual(await fetchPosting(routed({}), 'Acme', '1'), { ok: false, reason: 'not_found', status: 404 });
  const inactive = routed(detailRoute('Acme', '1', ok({ ...detailFw, active: false })));
  assert.deepEqual(await fetchPosting(inactive, 'Acme', '1'), { ok: false, reason: 'not_found', status: 404 });
  const limited = routed(detailRoute('Acme', '1', { ok: false, status: 429, reason: 'rate_limited', attempts: 4 }));
  assert.deepEqual(await fetchPosting(limited, 'Acme', '1'), { ok: false, reason: 'rate_limited', status: 429 });
});

test('fetchPosting: junk answers and bad ids; it never throws', async () => {
  assert.equal((await fetchPosting(routed(detailRoute('Acme', '1', ok([]))), 'Acme', '1')).reason, 'parse');
  assert.equal((await fetchPosting(routed(detailRoute('Acme', '1', ok({ nothing: 1 }))), 'Acme', '1')).reason, 'parse');
  assert.equal((await fetchPosting({ getJson: async () => { throw new Error('x'); } }, 'Acme', '1')).reason, 'network');
  const none = fakeHttp(() => assert.fail('no request'));
  for (const [slug, id] of [['a b', '1'], ['Acme', '../x'], ['Acme', ''], ['Acme', undefined], ['Acme', '1/2']]) {
    assert.deepEqual(await fetchPosting(none, slug, id), { ok: false, reason: 'invalid_id', status: 0 });
  }
});

// ------------------------------------------------------------ postingHtml

test('postingHtml: jobDescription, qualifications, additionalInformation, companyDescription, each under an h3', () => {
  const html = postingHtml(detailFw);
  const s = detailFw.jobAd.sections;
  const parts = ['jobDescription', 'qualifications', 'additionalInformation', 'companyDescription']
    .map((k) => `<h3>${s[k].title}</h3>${s[k].text}`);
  assert.equal(html, parts.join(''));
  assert.equal(postingHtml({ _detail: detailFw }), html, 'a board posting works too');
});

test('postingHtml: titles are escaped; an empty or missing section is skipped', () => {
  const html = postingHtml({
    jobAd: {
      sections: {
        jobDescription: { title: '<script>alert("x")</script> & co', text: '<p>hi</p>' },
        qualifications: { title: 'Q', text: '   ' },
        companyDescription: { title: 'About', text: '' },
      },
    },
  });
  assert.equal(html, '<h3>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co</h3><p>hi</p>');
  assert.equal(postingHtml(detailUbi).includes('Additional Information'), false, 'the live empty section');
  assert.ok(postingHtml(detailUbi).startsWith('<h3>Job Description</h3>'));
  assert.equal(postingHtml({ jobAd: { sections: { jobDescription: { text: '<p>x</p>' } } } }), '<h3>Job Description</h3><p>x</p>');
});

test('postingHtml: no sections is an empty string', () => {
  for (const junk of [null, undefined, 5, {}, { jobAd: {} }, { jobAd: { sections: null } }]) assert.equal(postingHtml(junk), '');
});

// ------------------------------------------------------------ early stop

test('early stop: with every detail failing, a 400-posting board stops after a few calls and fails', async () => {
  const entries = Array.from({ length: 400 }, (_, i) => entry(i + 1));
  const http = board(entries, { details: Object.fromEntries(entries.map((e) => [e.id, down])) });
  const res = await smartrecruiters.fetchBoard(http, 'Acme', { maxDetails: 400 });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'detail_failures');
  assert.equal(res.status, 0);
  const made = http.details().length;
  assert.ok(made >= 8 && made <= 12, `made ${made}`);
  assert.equal(res.stats.detailed, made);
  assert.equal(res.stats.detailFailed, made);
  assert.equal(res.attempts, http.pages().length + made * 4, 'list pages plus the failed calls');
});

test('early stop: early failures that recover below half do not stop the board', async () => {
  const entries = Array.from({ length: 28 }, (_, i) => entry(i + 1));
  const details = Object.fromEntries(entries.slice(0, 5).map((e) => [e.id, down]));
  const res = await smartrecruiters.fetchBoard(board(entries, { details }), 'Acme');
  assert.equal(res.ok, true, 'five failures are under the eight needed');
  assert.equal(res.stats.detailed, 28);

  // Eight failures spread out so they are never half of the calls finished.
  const spread = Object.fromEntries([1, 4, 8, 12, 16, 20, 24, 28].map((i) => [String(i), down]));
  const ok2 = await smartrecruiters.fetchBoard(board(entries, { details: spread }), 'Acme');
  assert.equal(ok2.ok, true);
  assert.equal(ok2.stats.detailed, 28);
  assert.equal(ok2.stats.detailFailed, 8);
  assert.equal(ok2.stats.deferred, 8);
});

test('early stop: 404s never count toward it', async () => {
  const entries = Array.from({ length: 40 }, (_, i) => entry(i + 1));
  const details = Object.fromEntries(entries.map((e) => [e.id, gone]));
  const http = board(entries, { details });
  const res = await smartrecruiters.fetchBoard(http, 'Acme');
  assert.equal(res.ok, true);
  assert.deepEqual(res.postings, []);
  assert.equal(http.details().length, 40);
  assert.equal(res.stats.detailFailed, 0);
});
