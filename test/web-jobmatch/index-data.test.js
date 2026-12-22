// Tests for the job index loader: base URL rules, gzip parsing, shard loading and caching.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  indexBaseUrl, readGzipJson, idbCache, loadIndex, validJob,
} from '../../web/dashboard/js/jobmatch/index-data.js';

const NOT_AVAILABLE = { message: 'The job index is not available.' };

function job(id, extra = {}) {
  return {
    id, title: `Title ${id}`, url: `https://example.com/${id}`,
    countries: [], roles: [], groups: [], req: [], pref: [], ...extra,
  };
}

function shard(group, jobs) {
  return zlib.gzipSync(JSON.stringify({ version: 1, generatedAt: 'G', group, jobs }));
}

// files: { 'jobs-qa.json.gz': Buffer }; manifest groups map group -> file.
function setup(base, groups, files, { generatedAt = 'G1', version = 1 } = {}) {
  const manifest = { version, generatedAt, groups };
  const calls = {};
  const fetchImpl = async (url) => {
    calls[url] = (calls[url] || 0) + 1;
    if (url === `${base}manifest.json`) return new Response(JSON.stringify(manifest));
    const name = url.slice(base.length);
    if (files[name]) return new Response(files[name]);
    return new Response('nope', { status: 404 });
  };
  const store = new Map();
  const puts = [];
  const cache = {
    get: async (key) => store.get(key),
    put: async (key, value) => { puts.push([key, value]); store.set(key, value); },
  };
  return { fetchImpl, cache, calls, store, puts };
}

test('indexBaseUrl: same-origin param wins and gets a trailing slash', () => {
  assert.equal(indexBaseUrl('?jobsIndex=/jobs-index-sample/', '/env/'), '/jobs-index-sample/');
  assert.equal(indexBaseUrl('?jobsIndex=/sample', undefined), '/sample/');
});

test('indexBaseUrl: unsafe params are ignored', () => {
  for (const bad of ['//evil.com/', 'https://evil.com/', '/a\\b', 'relative/']) {
    assert.equal(indexBaseUrl(`?jobsIndex=${encodeURIComponent(bad)}`, undefined), '/jobs-index/');
  }
});

test('indexBaseUrl: env, then default', () => {
  assert.equal(indexBaseUrl('', ' https://cdn.example.com/idx '), 'https://cdn.example.com/idx/');
  assert.equal(indexBaseUrl('', '   '), '/jobs-index/');
  assert.equal(indexBaseUrl('', undefined), '/jobs-index/');
});

test('readGzipJson: parses gzip and plain UTF-8 bytes', async () => {
  const text = JSON.stringify({ a: 'é' });
  assert.deepEqual(await readGzipJson(zlib.gzipSync(text)), { a: 'é' });
  assert.deepEqual(await readGzipJson(new TextEncoder().encode(text).buffer), { a: 'é' });
});

test('validJob: requires strings and arrays', () => {
  assert.equal(validJob(job('a')), true);
  assert.equal(validJob(job('a', { title: '' })), false);
  assert.equal(validJob(job('a', { req: null })), false);
  assert.equal(validJob(null), false);
});

test('loadIndex: dedupes by id across shards and drops invalid rows', async () => {
  const base = '/t-dedupe/';
  const s = setup(base, {
    qa: { file: 'jobs-qa.json.gz' }, dev: { file: 'jobs-dev.json.gz' },
  }, {
    'jobs-qa.json.gz': shard('qa', [job('x', { title: 'first' }), job('bad', { url: '' }), 'junk']),
    'jobs-dev.json.gz': shard('dev', [job('x', { title: 'second' }), job('y')]),
  });
  const { jobs, missing, manifest } = await loadIndex(base, ['qa', 'dev', 'qa'], s);
  assert.deepEqual(jobs.map((j) => [j.id, j.title]), [['x', 'first'], ['y', 'Title y']]);
  assert.deepEqual(missing, []);
  assert.equal(manifest.generatedAt, 'G1');
});

test('loadIndex: absent group and unsafe file name go to missing without a fetch', async () => {
  const base = '/t-missing/';
  const s = setup(base, { evil: { file: '../x.json.gz' }, qa: { file: 'jobs-qa.json.gz' } }, {
    'jobs-qa.json.gz': shard('qa', [job('a')]),
  });
  const { jobs, missing } = await loadIndex(base, ['qa', 'ops', 'evil'], s);
  assert.deepEqual(missing, ['ops', 'evil']);
  assert.equal(jobs.length, 1);
  assert.deepEqual(Object.keys(s.calls).sort(), [`${base}jobs-qa.json.gz`, `${base}manifest.json`]);
});

test('loadIndex: fresh cache entry is used without fetching the shard', async () => {
  const base = '/t-hit/';
  const s = setup(base, { qa: { file: 'jobs-qa.json.gz' } }, {});
  s.store.set(`${base}jobs-qa.json.gz`, { generatedAt: 'G1', bytes: shard('qa', [job('c')]) });
  const { jobs } = await loadIndex(base, ['qa'], s);
  assert.deepEqual(jobs.map((j) => j.id), ['c']);
  assert.equal(s.calls[`${base}jobs-qa.json.gz`], undefined);
});

test('loadIndex: stale cache entry is refetched and replaced', async () => {
  const base = '/t-stale/';
  const s = setup(base, { qa: { file: 'jobs-qa.json.gz' } }, {
    'jobs-qa.json.gz': shard('qa', [job('new')]),
  }, { generatedAt: 'G2' });
  s.store.set(`${base}jobs-qa.json.gz`, { generatedAt: 'G1', bytes: shard('qa', [job('old')]) });
  const { jobs } = await loadIndex(base, ['qa'], s);
  assert.deepEqual(jobs.map((j) => j.id), ['new']);
  assert.equal(s.calls[`${base}jobs-qa.json.gz`], 1);
  assert.equal(s.puts.length, 1);
  assert.equal(s.puts[0][0], `${base}jobs-qa.json.gz`);
  assert.equal(s.puts[0][1].generatedAt, 'G2');
});

test('loadIndex: a second call for the same group does not refetch the shard', async () => {
  const base = '/t-memo/';
  const s = setup(base, { qa: { file: 'jobs-qa.json.gz' } }, {
    'jobs-qa.json.gz': shard('qa', [job('a')]),
  });
  await loadIndex(base, ['qa'], s);
  const again = await loadIndex(base, ['qa'], s);
  assert.equal(again.jobs.length, 1);
  assert.equal(s.calls[`${base}jobs-qa.json.gz`], 1);
});

test('loadIndex: bad manifest or shard rejects', async () => {
  const notFound = { fetchImpl: async () => new Response('', { status: 404 }), cache: setup('/', {}, {}).cache };
  await assert.rejects(loadIndex('/t-404/', ['qa'], notFound), NOT_AVAILABLE);

  const v2 = setup('/t-v2/', { qa: { file: 'jobs-qa.json.gz' } }, {}, { version: 2 });
  await assert.rejects(loadIndex('/t-v2/', ['qa'], v2), NOT_AVAILABLE);

  const noShard = setup('/t-noshard/', { qa: { file: 'jobs-qa.json.gz' } }, {});
  await assert.rejects(loadIndex('/t-noshard/', ['qa'], noShard), NOT_AVAILABLE);

  const badShard = setup('/t-badshard/', { qa: { file: 'jobs-qa.json.gz' } }, {
    'jobs-qa.json.gz': zlib.gzipSync(JSON.stringify({ version: 1, jobs: 'x' })),
  });
  await assert.rejects(loadIndex('/t-badshard/', ['qa'], badShard), NOT_AVAILABLE);
});

test('idbCache: resolves undefined when indexedDB is missing', async () => {
  assert.equal(await idbCache.get('k'), undefined);
  assert.equal(await idbCache.put('k', { a: 1 }), undefined);
});
