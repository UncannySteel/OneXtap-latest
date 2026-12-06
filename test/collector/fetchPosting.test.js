// fetchPosting() and postingHtml() of the three sources, against a fake http
// client (no network). fetchPosting never throws and answers
// { ok: true, posting } or { ok: false, reason, status }.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fetchPosting as ghFetch, postingHtml as ghHtml } from '../../collector/sources/greenhouse.js';
import { fetchPosting as lvFetch, postingHtml as lvHtml } from '../../collector/sources/lever.js';
import { fetchPosting as abFetch, postingHtml as abHtml } from '../../collector/sources/ashby.js';
import { SOURCES } from '../../collector/sources/index.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/ats/${name}`, import.meta.url), 'utf8'));
const figma = fixture('greenhouse-figma.json').jobs;
const spotify = fixture('lever-spotify.json');
const ramp = fixture('ashby-ramp.json');

/** A fake http client: `routes` maps a URL to a getJson answer; anything else is a 404. */
function fakeHttp(routes) {
  const calls = [];
  return {
    calls,
    async getJson(url) {
      calls.push(url);
      const answer = routes[url];
      if (answer instanceof Error) throw answer;
      return answer ?? { ok: false, status: 404, reason: 'not_found', attempts: 1 };
    },
  };
}
const ok = (data) => ({ ok: true, status: 200, data, attempts: 1 });

test('the source objects keep their shape; fetchPosting and postingHtml are named exports', () => {
  for (const name of ['greenhouse', 'lever', 'ashby']) {
    assert.deepEqual(Object.keys(SOURCES[name]).sort(), ['ats', 'fetchBoard', 'hosts', 'normalize']);
  }
});

// ------------------------------------------------------------ greenhouse

test('greenhouse: fetches /v1/boards/{slug}/jobs/{id}', async () => {
  const http = fakeHttp({ 'https://boards-api.greenhouse.io/v1/boards/figma/jobs/5426468004': ok(figma[0]) });
  const res = await ghFetch(http, 'figma', '5426468004');
  assert.deepEqual(res, { ok: true, posting: figma[0] });
  assert.deepEqual(http.calls, ['https://boards-api.greenhouse.io/v1/boards/figma/jobs/5426468004']);
});

test('greenhouse: a gone posting is not_found (404); other failures keep their reason and status', async () => {
  const gone = await ghFetch(fakeHttp({}), 'figma', '1');
  assert.deepEqual(gone, { ok: false, reason: 'not_found', status: 404 });
  const limited = await ghFetch(fakeHttp({ 'https://boards-api.greenhouse.io/v1/boards/figma/jobs/1': { ok: false, status: 429, reason: 'rate_limited', attempts: 4 } }), 'figma', '1');
  assert.deepEqual(limited, { ok: false, reason: 'rate_limited', status: 429 });
  const down = await ghFetch(fakeHttp({ 'https://boards-api.greenhouse.io/v1/boards/figma/jobs/1': { ok: false, status: 0, reason: 'timeout' } }), 'figma', '1');
  assert.deepEqual(down, { ok: false, reason: 'timeout', status: 0 });
});

test('greenhouse: a 200 that is not a posting is a parse failure; a throwing client is a network failure', async () => {
  const url = 'https://boards-api.greenhouse.io/v1/boards/figma/jobs/1';
  assert.equal((await ghFetch(fakeHttp({ [url]: ok([]) }), 'figma', '1')).reason, 'parse');
  assert.equal((await ghFetch(fakeHttp({ [url]: ok({ nothing: true }) }), 'figma', '1')).reason, 'parse');
  assert.deepEqual(await ghFetch(fakeHttp({ [url]: new Error('boom') }), 'figma', '1'), { ok: false, reason: 'network', status: 0 });
});

test('greenhouse: ids and slugs are validated before any request', async () => {
  const http = fakeHttp({});
  for (const [slug, id] of [['figma', 'abc'], ['figma', '12/../3'], ['figma', ''], ['figma', '1 2'], ['figma', undefined], ['figma', null], ['../x', '1'], ['', '1'], [undefined, '1'], ['figma', '9'.repeat(30)]]) {
    assert.deepEqual(await ghFetch(http, slug, id), { ok: false, reason: 'invalid_id', status: 0 }, `${slug} ${id}`);
  }
  assert.deepEqual(http.calls, []);
});

test('greenhouse: postingHtml decodes the escaped content once', () => {
  const html = ghHtml(figma[0]);
  assert.match(html, /^<(div|p)/);
  assert.doesNotMatch(html, /&lt;\/?(p|div|ul|li)/);
  assert.equal(ghHtml({ content: '&lt;p&gt;Fish &amp;amp; chips &amp;lt;b&amp;gt;&lt;/p&gt;' }), '<p>Fish &amp; chips &lt;b&gt;</p>');
  assert.equal(ghHtml({ content: '&lt;p&gt;a&#39;b &#x26; &quot;c&quot;&lt;/p&gt;' }), '<p>a\'b & "c"</p>');
  assert.equal(ghHtml({}), '');
  assert.equal(ghHtml(null), '');
  assert.equal(ghHtml({ content: 5 }), '');
});

// ------------------------------------------------------------ lever

const LV_US = 'https://api.lever.co/v0/postings/spotify/cf13d272-92ac-407d-89bf-7f20d20f7961';
const LV_EU = 'https://api.eu.lever.co/v0/postings/spotify/cf13d272-92ac-407d-89bf-7f20d20f7961';
const LV_ID = 'cf13d272-92ac-407d-89bf-7f20d20f7961';

test('lever: fetches /v0/postings/{slug}/{id}', async () => {
  const http = fakeHttp({ [LV_US]: ok(spotify[0]) });
  assert.deepEqual(await lvFetch(http, 'spotify', LV_ID), { ok: true, posting: spotify[0] });
  assert.deepEqual(http.calls, [LV_US]);
});

test('lever: not_found is retried on the EU host, and only not_found', async () => {
  const eu = fakeHttp({ [LV_EU]: ok(spotify[0]) });
  assert.equal((await lvFetch(eu, 'spotify', LV_ID)).ok, true);
  assert.deepEqual(eu.calls, [LV_US, LV_EU]);

  const gone = fakeHttp({});
  assert.deepEqual(await lvFetch(gone, 'spotify', LV_ID), { ok: false, reason: 'not_found', status: 404 });
  assert.deepEqual(gone.calls, [LV_US, LV_EU]);

  const server = fakeHttp({ [LV_US]: { ok: false, status: 503, reason: 'server' } });
  assert.deepEqual(await lvFetch(server, 'spotify', LV_ID), { ok: false, reason: 'server', status: 503 });
  assert.deepEqual(server.calls, [LV_US]);
});

test('lever: a malformed answer is a parse failure, a throwing client a network failure', async () => {
  assert.equal((await lvFetch(fakeHttp({ [LV_US]: ok([spotify[0]]) }), 'spotify', LV_ID)).reason, 'parse');
  assert.equal((await lvFetch(fakeHttp({ [LV_US]: ok('<html>') }), 'spotify', LV_ID)).reason, 'parse');
  assert.deepEqual(await lvFetch(fakeHttp({ [LV_US]: new Error('x') }), 'spotify', LV_ID), { ok: false, reason: 'network', status: 0 });
});

test('lever: ids and slugs are validated before any request', async () => {
  const http = fakeHttp({});
  for (const [slug, id] of [['spotify', ''], ['spotify', 'a/b'], ['spotify', '../x'], ['spotify', 'a b'], ['spotify', 'a?b=1'], ['spotify', 'x'.repeat(101)], ['spotify', 7], ['bad slug', LV_ID], ['', LV_ID]]) {
    assert.deepEqual(await lvFetch(http, slug, id), { ok: false, reason: 'invalid_id', status: 0 }, `${slug} ${id}`);
  }
  assert.deepEqual(http.calls, []);
});

test('lever: postingHtml is the description, each list as h3 + ul, then additional', () => {
  const html = lvHtml({
    description: '<p>Intro</p>',
    lists: [{ text: 'What you will do', content: '<li>A</li><li>B</li>' }, { text: 'Who you are', content: '<li>C</li>' }, null, { content: '<li>D</li>' }],
    additional: '<div>Pay range</div>',
  });
  assert.equal(
    html,
    '<p>Intro</p>\n<h3>What you will do</h3><ul><li>A</li><li>B</li></ul>\n<h3>Who you are</h3><ul><li>C</li></ul>\n<h3></h3><ul><li>D</li></ul>\n<div>Pay range</div>',
  );
  assert.equal(lvHtml({}), '');
  assert.equal(lvHtml(null), '');
  const real = lvHtml(spotify[0]);
  assert.match(real, /<h3>What You&#39;ll Do<\/h3><ul>|<h3>What You'll Do<\/h3><ul>/);
  assert.ok(real.length > 1000);
});

// ------------------------------------------------------------ ashby

const AB_URL = 'https://api.ashbyhq.com/posting-api/job-board/ramp';

test('ashby: finds the posting on the board', async () => {
  const target = ramp.jobs[1];
  const http = fakeHttp({ [AB_URL]: ok(ramp) });
  const res = await abFetch(http, 'ramp', target.id);
  assert.deepEqual(res, { ok: true, posting: target });
  assert.deepEqual(http.calls, [AB_URL]);
});

test('ashby: absent from a board that answered, or unlisted, is not_found (404)', async () => {
  const http = fakeHttp({ [AB_URL]: ok(ramp) });
  assert.deepEqual(await abFetch(http, 'ramp', 'ffffffff-ffff-ffff-ffff-ffffffffffff'), { ok: false, reason: 'not_found', status: 404 });
  const unlisted = { jobs: [{ ...ramp.jobs[0], isListed: false }] };
  assert.deepEqual(await abFetch(fakeHttp({ [AB_URL]: ok(unlisted) }), 'ramp', ramp.jobs[0].id), { ok: false, reason: 'not_found', status: 404 });
});

test('ashby: a board that did not answer is the board failure, not not_found of the posting', async () => {
  const unknownBoard = await abFetch(fakeHttp({}), 'ramp', ramp.jobs[0].id);
  assert.deepEqual(unknownBoard, { ok: false, reason: 'not_found', status: 404 });
  const down = await abFetch(fakeHttp({ [AB_URL]: { ok: false, status: 502, reason: 'server', attempts: 4 } }), 'ramp', ramp.jobs[0].id);
  assert.deepEqual(down, { ok: false, reason: 'server', status: 502 });
  assert.equal((await abFetch(fakeHttp({ [AB_URL]: ok({ nope: 1 }) }), 'ramp', ramp.jobs[0].id)).reason, 'parse');
  assert.deepEqual(await abFetch(fakeHttp({ [AB_URL]: new Error('x') }), 'ramp', ramp.jobs[0].id), { ok: false, reason: 'network', status: 0 });
});

test('ashby: ids and slugs are validated before any request', async () => {
  const http = fakeHttp({});
  for (const [slug, id] of [['ramp', ''], ['ramp', 'a/b'], ['ramp', 'a b'], ['ramp', 'x'.repeat(101)], ['ramp', undefined], ['bad slug', 'abc'], ['', 'abc']]) {
    assert.deepEqual(await abFetch(http, slug, id), { ok: false, reason: 'invalid_id', status: 0 }, `${slug} ${id}`);
  }
  assert.deepEqual(http.calls, []);
});

test('ashby: postingHtml is descriptionHtml', () => {
  assert.equal(abHtml(ramp.jobs[0]), ramp.jobs[0].descriptionHtml);
  assert.match(abHtml(ramp.jobs[0]), /<h1>/);
  assert.equal(abHtml({}), '');
  assert.equal(abHtml(undefined), '');
});
