/**
 * The three job-feed routes through the real app (test/server/harness.js):
 *   POST /api/feed/update-match-profile
 *   POST /api/feed/match-jobs
 *   GET  /api/feed/job-detail/:id
 * The fake Supabase on loopback serves auth, the embed function
 * (/functions/v1/embed), the match_jobs rpc and the jobs table. The ATS is a
 * fake http client injected through feedRuntime, since the harness blocks the
 * network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { startHarness } from './harness.js';

// ------------------------------------------------------------ fake Supabase

const users = {};
const state = {
  embedStatus: 200,
  embedCalls: [],
  rpcRows: [],
  rpcError: null,
  rpcCalls: [],
  jobs: {},
  patches: [],
  reads: [],
};
const MARKER = 'ZEBRA-QUOKKA-MARKER';

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(raw ? JSON.parse(raw) : null);
      } catch {
        resolve(raw);
      }
    });
  });
}

function send(res, status, body) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

const fakeVector = (text) => {
  let h = 7;
  for (const ch of String(text)) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return Array.from({ length: 384 }, (_, i) => Math.sin(h + i * 0.37) + 0.0000123);
};

async function supabaseHandler(req, res) {
  const url = new URL(req.url, 'http://fake.supabase');
  const body = await readBody(req);

  if (url.pathname === '/auth/v1/user') {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const user = users[token];
    if (!user) return send(res, 401, { code: 401, error_code: 'bad_jwt', msg: 'invalid JWT' });
    return send(res, 200, { id: user.id, aud: 'authenticated', role: 'authenticated', email: user.email, app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' });
  }

  if (url.pathname === '/functions/v1/embed') {
    state.embedCalls.push({ auth: req.headers.authorization, texts: body?.texts });
    if (state.embedStatus !== 200) return send(res, state.embedStatus, { error: 'nope' });
    return send(res, 200, { embeddings: body.texts.map(fakeVector) });
  }

  if (url.pathname === '/rest/v1/rpc/match_jobs') {
    state.rpcCalls.push(body);
    if (state.rpcError) return send(res, state.rpcError.status ?? 404, state.rpcError.body);
    return send(res, 200, state.rpcRows);
  }

  if (url.pathname === '/rest/v1/jobs') {
    const id = String(url.searchParams.get('id') || '').replace(/^eq\./, '');
    if (req.method === 'GET') {
      state.reads.push(id);
      const job = state.jobs[id];
      const single = String(req.headers.accept || '').includes('vnd.pgrst.object');
      if (single) {
        return job
          ? send(res, 200, job)
          : send(res, 406, { code: 'PGRST116', details: 'The result contains 0 rows', hint: null, message: 'JSON object requested, multiple (or no) rows returned' });
      }
      return send(res, 200, job ? [job] : []);
    }
    if (req.method === 'PATCH') {
      state.patches.push({ id, body });
      if (state.jobs[id]) state.jobs[id].is_active = false;
      return send(res, 204);
    }
  }

  return send(res, 404, { code: 'PGRST205', message: `no such table ${url.pathname}` });
}

const harness = await startHarness({ fakes: { SUPABASE_URL: supabaseHandler } });
test.after(() => harness.close());

// Imported after the harness has set the environment: a static import would load
// server/supabase.js before SUPABASE_URL exists.
const { feedRuntime, LIMITS_PER_HOUR } = await import('../../server/routes/feed.js');

// ------------------------------------------------------------ helpers

function signIn() {
  const id = randomUUID();
  const token = `token-${id}`;
  users[token] = { id, email: `${id.slice(0, 8)}@example.com` };
  return { id, token };
}
const alice = signIn();

async function call(method, path, { who = alice, body, headers } = {}) {
  const res = await harness.request(method, path, {
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(who ? { authorization: `Bearer ${who.token}` } : {}), ...headers },
    body,
  });
  let json = null;
  try {
    json = res.body ? JSON.parse(res.body) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, raw: res.body };
}

const RESUME = {
  titles: ['Senior Backend Engineer', 'Backend Engineer'],
  yearsExperience: 8,
  skills: ['Java', 'Spring Boot', 'PostgreSQL'],
  summary: `Backend engineer building payment services. ${MARKER}`,
  experience: [{ title: 'Senior Backend Engineer', company: 'Norwick Labs', description: `- Built Java Spring Boot APIs on PostgreSQL\n- Cut latency 40% ${MARKER}` }],
  cvText: `Senior Backend Engineer at Norwick Labs. Java, Spring Boot, PostgreSQL, Kafka, Docker, AWS. ${MARKER}`,
};

async function buildProfile(edits) {
  const res = await call('POST', '/api/feed/update-match-profile', { body: { resume: RESUME, edits } });
  assert.equal(res.status, 200, res.raw);
  return res.json.profile;
}

test.beforeEach(() => {
  feedRuntime.reset();
  state.embedStatus = 200;
  state.embedCalls.length = 0;
  state.rpcRows = [];
  state.rpcError = null;
  state.rpcCalls.length = 0;
  state.patches.length = 0;
  state.reads.length = 0;
  state.jobs = {};
  harness.logs.length = 0;
  harness.resetBlocked();
});

// ------------------------------------------------------------ auth

test('every feed route needs a signed-in user', async () => {
  for (const [method, path] of [
    ['POST', '/api/feed/update-match-profile'],
    ['POST', '/api/feed/match-jobs'],
    ['GET', `/api/feed/job-detail/${randomUUID()}`],
    ['GET', '/api/feed/vocabulary'],
  ]) {
    assert.equal((await call(method, path, { who: null, body: method === 'POST' ? {} : undefined })).status, 401, `${method} ${path} without a token`);
    assert.equal((await call(method, path, { who: { token: 'not-a-token' }, body: method === 'POST' ? {} : undefined })).status, 401, `${method} ${path} with a bad token`);
  }
  assert.equal(state.embedCalls.length, 0);
  assert.equal(state.rpcCalls.length, 0);
});

// ------------------------------------------------------------ update-match-profile

test('profile: 200 with a profile; the embed function is called once with the service key', async () => {
  const res = await call('POST', '/api/feed/update-match-profile', { body: { resume: RESUME } });
  assert.equal(res.status, 200, res.raw);
  const { profile } = res.json;
  assert.deepEqual(Object.keys(profile).sort(), ['countries', 'embedding', 'remote_ok', 'role_families', 'role_source', 'seniority', 'skills', 'version']);
  assert.equal(profile.embedding.length, 384);
  assert.ok(profile.embedding.every((n) => Number.isFinite(n) && n === Math.round(n * 1e5) / 1e5));
  assert.ok(profile.skills.includes('java'), `skills: ${profile.skills}`);
  assert.ok(profile.role_families.includes('backend'), `families: ${profile.role_families}`);
  assert.equal(profile.seniority, 'senior');
  assert.equal(profile.remote_ok, true);
  assert.deepEqual(profile.countries, []);
  assert.match(profile.version, /gte-small/);
  assert.equal(state.embedCalls.length, 1);
  assert.equal(state.embedCalls[0].texts.length, 1);
  assert.equal(state.embedCalls[0].auth, 'Bearer harness-dummy-service-role-key');
  assert.match(state.embedCalls[0].texts[0], /Seniority: senior/);
  assert.deepEqual(harness.blocked, []);
});

test('profile: edits are applied', async () => {
  const profile = await buildProfile({ add_skills: ['python', 'not-a-skill'], remove_skills: ['java'], countries: ['us', 'ca'], remote_ok: false, seniority: 'staff', role_families: ['data_engineering', 'bogus'] });
  assert.ok(profile.skills.includes('python'));
  assert.ok(!profile.skills.includes('java'));
  assert.ok(!profile.skills.includes('not-a-skill'));
  assert.deepEqual(profile.countries, ['US', 'CA']);
  assert.equal(profile.remote_ok, false);
  assert.equal(profile.seniority, 'staff');
  assert.deepEqual(profile.role_families, ['data_engineering']);
});

test('profile: 400 on invalid input, with no embed call', async () => {
  const bad = [
    {},
    { resume: 'text' },
    { resume: { cvText: 'x'.repeat(60_001) } },
    { resume: { titles: Array(21).fill('Engineer') } },
    { resume: RESUME, edits: { countries: ['USA'] } },
    { resume: RESUME, edits: { remote_ok: 'no' } },
    { resume: { titles: [], cvText: '' } },
  ];
  for (const body of bad) {
    const res = await call('POST', '/api/feed/update-match-profile', { body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    assert.equal(typeof res.json.error, 'string');
    assert.ok(Array.isArray(res.json.errors));
  }
  assert.equal(state.embedCalls.length, 0);
  const noBody = await call('POST', '/api/feed/update-match-profile', {});
  assert.equal(noBody.status, 400);
});

test('profile: 502 with a client-safe message when the embed function fails', async () => {
  for (const status of [401, 400, 403]) {
    state.embedStatus = status;
    const res = await call('POST', '/api/feed/update-match-profile', { body: { resume: RESUME } });
    assert.equal(res.status, 502, `embed ${status}`);
    assert.match(res.json.error, /try again/i);
    assert.doesNotMatch(res.raw, /embed|functions|supabase|nope|harness|Bearer/i);
  }
});

test('profile: a body over the 100kb default is read here, one over 300kb is refused; over 300kb is refused', async () => {
  const mid = { resume: { ...RESUME, cvText: 'Java '.repeat(11_000), experience: Array.from({ length: 30 }, (_, i) => ({ title: `Engineer ${i}`, description: 'x'.repeat(4_000) })) } };
  assert.ok(JSON.stringify(mid).length > 110_000 && JSON.stringify(mid).length < 300_000);
  assert.equal((await call('POST', '/api/feed/update-match-profile', { body: mid })).status, 200);
  const huge = { resume: { ...RESUME, experience: Array.from({ length: 30 }, (_, i) => ({ title: `E${i}`, description: 'y'.repeat(12_000) })) } };
  assert.ok(JSON.stringify(huge).length > 300_000);
  assert.equal((await call('POST', '/api/feed/update-match-profile', { body: huge })).status, 413);
});

test('profile: the other feed routes keep the default 100kb body limit', async () => {
  const filler = 'z'.repeat(150_000);
  assert.equal((await call('POST', '/api/feed/match-jobs', { body: { profile: {}, pad: filler } })).status, 413);
});

test('profile: 429 with Retry-After once the hourly limit is spent', async () => {
  feedRuntime.setLimiter('profile', { limit: 2 });
  const who = signIn();
  const other = signIn();
  assert.equal((await call('POST', '/api/feed/update-match-profile', { who, body: { resume: RESUME } })).status, 200);
  assert.equal((await call('POST', '/api/feed/update-match-profile', { who, body: { resume: {} } })).status, 400, 'invalid requests count too');
  const limited = await call('POST', '/api/feed/update-match-profile', { who, body: { resume: RESUME } });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
  assert.equal(state.embedCalls.length, 1);
  assert.equal((await call('POST', '/api/feed/update-match-profile', { who: other, body: { resume: RESUME } })).status, 200, 'per user');
  assert.equal(LIMITS_PER_HOUR.profile, 30);
});

// ------------------------------------------------------------ match-jobs

const ROW = (n, total) => ({
  job_id: randomUUID(), company_name: `Co ${n}`, ats: 'greenhouse', title: `Job ${n}`, location_raw: 'Remote', countries: ['US'], remote_type: 'remote',
  apply_url: `https://example.com/${n}`, posted_at: '2026-12-01T00:00:00Z', seniority: 'senior', role_families: ['backend'], match: 90 - n, skill_score: 0.8,
  semantic_score: 0.7, title_score: 1, cosine: 0.85, matched_skills: ['java'], missing_skills: ['kafka'], location_unknown: false, total_count: total,
});

test('match-jobs: calls match_jobs with the profile and the compiled scoring, returns jobs, total and params_version', async () => {
  const profile = await buildProfile({ countries: ['de'], remote_ok: false });
  state.rpcRows = [ROW(1, 137), ROW(2, 137)];
  const res = await call('POST', '/api/feed/match-jobs', {
    body: { profile, filters: { min_score: 70, remote_only: true, countries: ['fr'], posted_within_days: 7 }, limit: 10, offset: 20 },
  });
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.json.total, 137);
  assert.equal(res.json.params_version, 1);
  assert.equal(res.json.jobs.length, 2);
  assert.ok(res.json.jobs.every((j) => !('total_count' in j)));
  assert.equal(res.json.jobs[0].title, 'Job 1');

  assert.equal(state.rpcCalls.length, 1);
  const rpc = state.rpcCalls[0];
  assert.deepEqual(Object.keys(rpc).sort(), ['p_countries', 'p_embedding', 'p_filters', 'p_limit', 'p_min_score', 'p_offset', 'p_params', 'p_remote_ok', 'p_role_families', 'p_seniority', 'p_skills']);
  assert.ok(Array.isArray(rpc.p_embedding) && rpc.p_embedding.length === 384);
  const norm = Math.sqrt(rpc.p_embedding.reduce((s, n) => s + n * n, 0));
  assert.ok(Math.abs(norm - 1) < 1e-6, 'unit length');
  assert.deepEqual(rpc.p_role_families, profile.role_families);
  assert.equal(rpc.p_seniority, 'senior');
  assert.deepEqual(rpc.p_skills, profile.skills);
  assert.deepEqual(rpc.p_countries, ['DE']);
  assert.equal(rpc.p_remote_ok, false);
  assert.deepEqual(rpc.p_filters, { remote_only: true, countries: ['FR'], posted_within_days: 7 });
  assert.equal(rpc.p_min_score, 70);
  assert.equal(rpc.p_limit, 10);
  assert.equal(rpc.p_offset, 20);
  for (const key of ['sim_low', 'sim_high', 'w_skill', 'w_semantic', 'w_title', 'title_same', 'title_one_level', 'title_unknown', 'min_job_skills', 'candidates', 'levels', 'unscored_skills', 'unscored_exempt_families', 'remote_requires_country']) {
    assert.ok(key in rpc.p_params, `p_params.${key}`);
  }
  assert.deepEqual(rpc.p_params.levels, ['intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'manager']);
});

test('match-jobs: defaults, and an empty result is total 0', async () => {
  const profile = await buildProfile();
  const res = await call('POST', '/api/feed/match-jobs', { body: { profile } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { jobs: [], total: 0, params_version: 1 });
  const rpc = state.rpcCalls[0];
  assert.equal(rpc.p_min_score, 50);
  assert.equal(rpc.p_limit, 20);
  assert.equal(rpc.p_offset, 0);
  assert.deepEqual(rpc.p_filters, { remote_only: false, countries: [], posted_within_days: null });
});

test('match-jobs: total is a number even when the database sends a bigint string', async () => {
  const profile = await buildProfile();
  state.rpcRows = [ROW(1, '4821')];
  assert.equal((await call('POST', '/api/feed/match-jobs', { body: { profile } })).json.total, 4821);
});

test('match-jobs: the embedding is re-normalized, unknown skills are dropped', async () => {
  const profile = await buildProfile();
  const scaled = { ...profile, embedding: profile.embedding.map((n) => n * 40), skills: [...profile.skills, 'made-up'] };
  assert.equal((await call('POST', '/api/feed/match-jobs', { body: { profile: scaled } })).status, 200);
  const rpc = state.rpcCalls[0];
  assert.ok(Math.abs(Math.sqrt(rpc.p_embedding.reduce((s, n) => s + n * n, 0)) - 1) < 1e-6);
  assert.ok(!rpc.p_skills.includes('made-up'));
});

test('match-jobs: 400 on an invalid profile, filters, limit or offset; the database is not called', async () => {
  const profile = await buildProfile();
  const bad = [
    {},
    { profile: null },
    { profile: { ...profile, embedding: profile.embedding.slice(1) } },
    { profile: { ...profile, embedding: [...profile.embedding.slice(1), null] } },
    { profile: { ...profile, embedding: profile.embedding.map(() => 0) } },
    { profile: { ...profile, seniority: 'god' } },
    { profile: { ...profile, role_families: ['nope'] } },
    { profile: { ...profile, skills: Array(301).fill('java') } },
    { profile: { ...profile, countries: Array(51).fill('US') } },
    { profile: { ...profile, remote_ok: 'yes' } },
    { profile, filters: { min_score: 10 } },
    { profile, filters: { min_score: 101 } },
    { profile, filters: { posted_within_days: 3 } },
    { profile, filters: { remote_only: 'true' } },
    { profile, filters: { countries: ['USA'] } },
    { profile, limit: 51 },
    { profile, limit: 0 },
    { profile, limit: '10' },
    { profile, offset: -1 },
    { profile, offset: 1.5 },
  ];
  for (const body of bad) {
    const res = await call('POST', '/api/feed/match-jobs', { body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 100));
    assert.equal(typeof res.json.error, 'string');
  }
  assert.equal(state.rpcCalls.length, 0);
  assert.equal((await call('POST', '/api/feed/match-jobs', { body: { profile, limit: 50 } })).status, 200);
});

test('match-jobs: 503 when the rpc fails, and the log carries the code, not the profile', async () => {
  const profile = await buildProfile();
  state.rpcError = { status: 404, body: { code: 'PGRST202', message: `Could not find the function public.match_jobs ${MARKER}`, details: null, hint: null } };
  harness.logs.length = 0;
  const res = await call('POST', '/api/feed/match-jobs', { body: { profile } });
  assert.equal(res.status, 503);
  assert.match(res.json.error, /unavailable/i);
  assert.doesNotMatch(res.raw, /PGRST|match_jobs|public\./);
  const logged = harness.logs.find((l) => l.msg === 'match_jobs failed');
  assert.ok(logged, 'logged');
  assert.equal(logged.code, 'PGRST202');
});

test('match-jobs: 429 with Retry-After', async () => {
  feedRuntime.setLimiter('match', { limit: 1 });
  const who = signIn();
  const profile = await buildProfile();
  assert.equal((await call('POST', '/api/feed/match-jobs', { who, body: { profile } })).status, 200);
  const limited = await call('POST', '/api/feed/match-jobs', { who, body: { profile } });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
  assert.equal(LIMITS_PER_HOUR.match, 600);
});

// ------------------------------------------------------------ job-detail

const JOB_ID = '5b0c2a64-8f43-4c79-9a0c-3a3a5d0c1111';
const jobRow = (extra = {}) => ({
  id: JOB_ID, title: 'Backend Engineer', apply_url: 'https://boards.greenhouse.io/acme/jobs/77', external_id: '77', is_active: true, ats: 'greenhouse',
  companies: { ats: 'greenhouse', slug: 'acme' }, ...extra,
});

function fakeAts(routes) {
  const calls = [];
  return { calls, getJson: async (url) => (calls.push(url), routes[url] ?? { ok: false, status: 404, reason: 'not_found', attempts: 1 }) };
}
const GH_URL = 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/77';
const GH_POSTING = { id: 77, content: '&lt;p onclick=&quot;x()&quot;&gt;Build &lt;b&gt;things&lt;/b&gt;&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;ul&gt;&lt;li&gt;Java&lt;/li&gt;&lt;/ul&gt;' };

test('job-detail: 200 with the sanitized posting and a private one-hour cache header', async () => {
  state.jobs[JOB_ID] = jobRow();
  const ats = fakeAts({ [GH_URL]: { ok: true, status: 200, data: GH_POSTING, attempts: 1 } });
  feedRuntime.override({ http: ats });
  const res = await call('GET', `/api/feed/job-detail/${JOB_ID}`);
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual(res.json, { id: JOB_ID, title: 'Backend Engineer', apply_url: 'https://boards.greenhouse.io/acme/jobs/77', html: '<p>Build <b>things</b></p><ul><li>Java</li></ul>' });
  assert.equal(res.headers['cache-control'], 'private, max-age=3600');
  assert.deepEqual(ats.calls, [GH_URL]);

  const again = await call('GET', `/api/feed/job-detail/${JOB_ID}`);
  assert.equal(again.status, 200);
  assert.deepEqual(ats.calls, [GH_URL], 'served from the cache');
  assert.deepEqual(harness.blocked, []);
});

test('job-detail: gone at the ATS is 410 and the row is marked inactive', async () => {
  state.jobs[JOB_ID] = jobRow();
  feedRuntime.override({ http: fakeAts({}) });
  const res = await call('GET', `/api/feed/job-detail/${JOB_ID}`);
  assert.equal(res.status, 410);
  assert.notEqual(res.headers['cache-control'], 'private, max-age=3600');
  assert.deepEqual(state.patches, [{ id: JOB_ID, body: { is_active: false } }]);
  assert.equal((await call('GET', `/api/feed/job-detail/${JOB_ID}`)).status, 410, 'now answered from the row');
});

test('job-detail: an ATS failure is 502 and nothing is marked', async () => {
  state.jobs[JOB_ID] = jobRow();
  feedRuntime.override({ http: fakeAts({ [GH_URL]: { ok: false, status: 503, reason: 'server', attempts: 4 } }) });
  const res = await call('GET', `/api/feed/job-detail/${JOB_ID}`);
  assert.equal(res.status, 502);
  assert.deepEqual(state.patches, []);
});

test('job-detail: 404 for an unknown job, 400 for a bad id', async () => {
  feedRuntime.override({ http: fakeAts({}) });
  assert.equal((await call('GET', `/api/feed/job-detail/${randomUUID()}`)).status, 404);
  for (const id of ['abc', '123', 'not-a-uuid', `${JOB_ID}x`, '..%2F..%2Fx']) {
    assert.equal((await call('GET', `/api/feed/job-detail/${id}`)).status, 400, id);
  }
  assert.equal(state.reads.length, 1, 'only the well-formed id reached the database');
});

test('job-detail: 429 with Retry-After', async () => {
  feedRuntime.setLimiter('detail', { limit: 1 });
  feedRuntime.override({ http: fakeAts({}) });
  const who = signIn();
  assert.equal((await call('GET', `/api/feed/job-detail/${randomUUID()}`, { who })).status, 404);
  const limited = await call('GET', `/api/feed/job-detail/${randomUUID()}`, { who });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
  assert.equal(LIMITS_PER_HOUR.detail, 300);
});

// ------------------------------------------------------------ vocabulary

test('vocabulary: the shape, a private one-hour cache header, and the same answer twice', async () => {
  const res = await call('GET', '/api/feed/vocabulary');
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.headers['cache-control'], 'private, max-age=3600');
  const v = res.json;
  assert.deepEqual(Object.keys(v), ['version', 'skills', 'role_families', 'levels', 'countries', 'max_roles', 'min_score', 'max_page_size']);
  assert.match(v.version, /^s\d+\.l\d+\.e\d+:/);
  assert.ok(v.skills.length > 50);
  assert.ok(v.skills.every((s) => typeof s.id === 'string' && typeof s.label === 'string' && Object.keys(s).length === 2));
  const labels = v.skills.map((s) => s.label.toLowerCase());
  assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b)), 'sorted by label, case-insensitive');
  assert.equal(v.role_families.length, 11);
  assert.deepEqual(Object.keys(v.role_families[0]), ['id', 'label']);
  assert.equal(v.role_families[0].id, 'sdet_qa', 'config order');
  assert.deepEqual(v.levels, ['intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'manager']);
  assert.ok(v.countries.includes('US') && v.countries.includes('GB'));
  assert.ok(v.countries.every((c) => /^[A-Z]{2}$/.test(c)));
  assert.deepEqual(v.countries, [...v.countries].sort());
  assert.equal(v.max_roles, 3);
  assert.equal(v.min_score, 50);
  assert.ok(Number.isInteger(v.max_page_size) && v.max_page_size >= 20);
  assert.deepEqual((await call('GET', '/api/feed/vocabulary')).json, v);
  // The embedding version matches the one a built profile carries.
  assert.equal((await buildProfile()).version, v.version);
});

test('vocabulary: 429 with Retry-After once its own hourly limit is spent', async () => {
  assert.equal(LIMITS_PER_HOUR.vocabulary, 120);
  feedRuntime.setLimiter('vocabulary', { limit: 1 });
  const who = signIn();
  assert.equal((await call('GET', '/api/feed/vocabulary', { who })).status, 200);
  const limited = await call('GET', '/api/feed/vocabulary', { who });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
});

test('profile: chosen roles come back as the families with role_source chosen; four roles is a 400', async () => {
  const profile = await buildProfile({ role_families: ['product_design', 'mobile'] });
  assert.deepEqual([...profile.role_families].sort(), ['mobile', 'product_design']);
  assert.equal(profile.role_source, 'chosen');
  assert.match(state.embedCalls.at(-1).texts[0], /^Product Designer|Mobile Engineer/);
  const res = await call('POST', '/api/feed/update-match-profile', { body: { resume: RESUME, edits: { role_families: ['backend', 'mobile', 'security', 'frontend'] } } });
  assert.equal(res.status, 400);
  assert.equal(res.json.error, 'Choose at most 3 roles');
});

// ------------------------------------------------------------ rule 8

test('nothing the feed routes log carries resume text, skills or an embedding', async () => {
  harness.logs.length = 0;
  const profile = await buildProfile();
  state.rpcRows = [ROW(1, 1)];
  await call('POST', '/api/feed/match-jobs', { body: { profile } });
  state.embedStatus = 401;
  await call('POST', '/api/feed/update-match-profile', { body: { resume: RESUME } });
  state.rpcError = { status: 500, body: { code: 'XX000', message: MARKER } };
  await call('POST', '/api/feed/match-jobs', { body: { profile } });
  const text = JSON.stringify(harness.logs);
  assert.doesNotMatch(text, new RegExp(MARKER));
  assert.doesNotMatch(text, /Norwick|spring_boot|postgresql/i);
  assert.doesNotMatch(text, new RegExp(String(profile.embedding[0]).replace('.', '\\.')));
  assert.doesNotMatch(text, /"embedding"/);
});
