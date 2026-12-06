/**
 * supabase/migrations/011_job_feed_matching.sql against a real Postgres.
 *
 * Opt-in: set ONEXTAP_PG_URL to a LOCAL Supabase Postgres with pgvector 0.7+
 * (its anon, authenticated and service_role roles are what the grants are
 * written against), preferably a scratch database:
 *   ONEXTAP_PG_URL=postgres://postgres:postgres@127.0.0.1:54322/feed_test
 * Without it the tests are skipped so `npm test` stays green. The test DROPS
 * and recreates companies, jobs, collector_runs and the collector and
 * matching functions, so it refuses any host but localhost. Needs the `psql`
 * binary; no npm dependency.
 *
 * It applies 010, then 011 twice, and checks the three functions on a small
 * hand-built fixture, then that matching/scoring.js computeMatch gives the
 * same numbers as the SQL for every row match_jobs returns.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compileScoring, computeMatch, rpcParams } from '../../matching/scoring.js';

const URL_ENV = process.env.ONEXTAP_PG_URL;
const SKIP = URL_ENV ? false : 'set ONEXTAP_PG_URL to a local Supabase Postgres';
const read = (name) => readFileSync(fileURLToPath(new URL(`../../${name}`, import.meta.url)), 'utf8');
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function assertLocal(url) {
  let host;
  try {
    host = new globalThis.URL(url).hostname.toLowerCase();
  } catch {
    throw new Error('ONEXTAP_PG_URL is not a valid URL');
  }
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(`refusing to run: ONEXTAP_PG_URL host "${host}" is not localhost, 127.0.0.1 or ::1`);
  }
}

function sql(script, { role } = {}) {
  let full = script;
  if (role) {
    const claims = JSON.stringify({ role, sub: '00000000-0000-0000-0000-000000000001' });
    full = `set role ${role};\nselect set_config('request.jwt.claims', '${claims}', false) as _claims \\gset\n${script}`;
  }
  const result = spawnSync('psql', [URL_ENV, '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-A', '-t'], {
    input: full,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return { ok: result.status === 0, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

function mustSql(script, opts) {
  const result = sql(script, opts);
  assert.ok(result.ok, `${script.slice(0, 400)}\n${result.stderr}`);
  return result.stdout;
}

const DROP_ALL = `
drop function if exists public.match_jobs(extensions.halfvec, text[], text, text[], text[], boolean, jsonb, jsonb, integer, integer, integer) cascade;
drop function if exists public.collector_set_embeddings(bigint, jsonb) cascade;
drop function if exists public.collector_cap_cutoff(integer) cascade;
drop function if exists public.collector_cleanup(integer, integer) cascade;
drop function if exists public.collector_db_size_bytes() cascade;
drop table if exists public.job_embeddings cascade;
drop table if exists public.jobs cascade;
drop table if exists public.collector_runs cascade;
drop table if exists public.companies cascade;
`;

const MATCH_SIG =
  'public.match_jobs(extensions.halfvec, text[], text, text[], text[], boolean, jsonb, jsonb, integer, integer, integer)';
const FUNCTIONS = [MATCH_SIG, 'public.collector_set_embeddings(bigint, jsonb)', 'public.collector_cap_cutoff(integer)'];

// ---- Deterministic vectors: unit vectors at a chosen cosine to the profile.
const DIM = 384;
const vec = (...head) => `[${[...head, ...Array(DIM - head.length).fill(0)].join(',')}]`;
const PROFILE_EMBEDDING = vec(1);
/** A unit vector whose cosine to PROFILE_EMBEDDING is `c` (up to half precision). */
const atCosine = (c) => vec(c, Math.sqrt(1 - c * c));

const levels = JSON.parse(read('matching/config/seniority.json')).levels;
const skillIds = JSON.parse(read('matching/config/skills.json')).skills.map((s) => s.id);
const compiled = compileScoring(JSON.parse(read('matching/config/scoring.json')), { levels, skillIds });
const PARAMS = rpcParams(compiled);

const PROFILE = {
  families: ['backend'],
  seniority: 'mid',
  skills: ['python', 'sql', 'docker'],
  countries: ['US'],
  remoteOk: true,
};

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const arr = (list, type = 'text') => `array[${list.map(q).join(',')}]::${type}[]`;

/** Calls match_jobs and returns the rows (parsed), in the order returned. */
function match(opts = {}) {
  const o = { ...PROFILE, params: PARAMS, filters: {}, minScore: 50, limit: 50, offset: 0, embedding: PROFILE_EMBEDDING, ...opts };
  const out = mustSql(
    `select coalesce(json_agg(r), '[]'::json) from public.match_jobs(
       ${q(o.embedding)}::extensions.halfvec, ${arr(o.families)}, ${o.seniority === null ? 'null' : q(o.seniority)},
       ${arr(o.skills)}, ${arr(o.countries)}, ${o.remoteOk}, ${q(JSON.stringify(o.params))}::jsonb,
       ${q(JSON.stringify(o.filters))}::jsonb, ${o.minScore}, ${o.limit}, ${o.offset}) r;`,
    { role: 'service_role' },
  );
  return JSON.parse(out);
}

const NO_MATCH = ['kafka', 'redis', 'go']; // scored skills the profile lacks: skill_score 0
const titles = (rows) => rows.map((r) => r.title);
const has = (rows, title) => titles(rows).includes(title);

// ---- Fixture
const jobSpecs = new Map(); // title -> spec, for the parity check
let companyA;
let companyB;

function addJobs(companyId, specs) {
  const values = specs.map((s, i) => {
    const spec = {
      families: ['backend'], seniority: 'mid', countries: ['US'], remote: 'onsite', skills: [],
      cos: 0.95, active: true, posted: "now() - interval '1 day'", embedded: true, id: null, ...s,
    };
    jobSpecs.set(spec.title, spec);
    return `(${spec.id ? q(spec.id) : 'gen_random_uuid()'}, ${companyId}, 'greenhouse', ${q(`${spec.title}-${i}`)}, ${q(spec.title)},
      ${arr(spec.families)}, ${spec.seniority === null ? 'null' : q(spec.seniority)}, 'Somewhere', ${arr(spec.countries)},
      ${spec.remote === null ? 'null' : q(spec.remote)}, 'https://x.test/${i}', ${spec.posted}, ${arr(spec.skills)}, 'h',
      ${spec.active})`;
  });
  mustSql(`insert into public.jobs (id, company_id, ats, external_id, title, role_families, seniority, location_raw,
    countries, remote_type, apply_url, posted_at, skills, content_hash, is_active) values ${values.join(',\n')};`);
  const vectors = specs
    .filter((s) => jobSpecs.get(s.title).embedded)
    .map((s) => `(${q(s.title)}, ${q(atCosine(jobSpecs.get(s.title).cos))}::extensions.halfvec)`);
  if (vectors.length) {
    mustSql(`insert into public.job_embeddings (job_id, embedding)
      select j.id, v.e from public.jobs j join (values ${vectors.join(',')}) as v(t, e) on v.t = j.title
      where j.company_id = ${companyId};`);
  }
}

function suite() {
  test.before(() => {
    assertLocal(URL_ENV);
    mustSql(DROP_ALL);
    // Supabase lets its API roles use the extensions schema (operators live there).
    mustSql('grant usage on schema extensions to anon, authenticated, service_role;');
  });
  test.after(() => {
    mustSql(DROP_ALL);
  });

  test('011 applies after 010, and applies a second time', () => {
    for (const file of ['supabase/migrations/010_job_feed.sql', 'supabase/migrations/011_job_feed_matching.sql', 'supabase/migrations/011_job_feed_matching.sql']) {
      const r = sql(read(file));
      assert.ok(r.ok, `${file}: ${r.stderr}`);
    }
  });

  test('the new column and table, and halfvec(384)', () => {
    assert.equal(
      mustSql(`select a.attname || ':' || format_type(a.atttypid, a.atttypmod) from pg_attribute a
        where a.attrelid = 'public.jobs'::regclass and a.attname in ('embedding', 'embedding_key') order by a.attname;`),
      'embedding_key:text', // the vector is not in jobs
    );
    assert.equal(
      mustSql(`select a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull from pg_attribute a
        where a.attrelid = 'public.job_embeddings'::regclass and a.attnum > 0 order by a.attnum;`),
      'job_id:uuid:true\nembedding:halfvec(384):true',
    );
    assert.equal(
      mustSql(`select pg_get_constraintdef(oid) from pg_constraint
        where conrelid = 'public.job_embeddings'::regclass and contype in ('p', 'f') order by contype desc;`),
      'PRIMARY KEY (job_id)\nFOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE',
    );
    assert.equal(mustSql("select relrowsecurity from pg_class where oid = 'public.job_embeddings'::regclass;"), 't');
    assert.equal(mustSql("select count(*) from pg_policies where tablename = 'job_embeddings';"), '0');
    assert.equal(mustSql("select extversion >= '0.7.0' from pg_extension where extname = 'vector';"), 't');
    // Existing columns of 010 are untouched.
    assert.equal(mustSql("select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'jobs';"), '18');
  });

  test('the three functions are for the service role only', () => {
    for (const fn of FUNCTIONS) {
      for (const role of ['anon', 'authenticated']) {
        assert.equal(mustSql(`select has_function_privilege('${role}', '${fn}', 'execute');`), 'f', `${role} ${fn}`);
      }
      assert.equal(mustSql(`select has_function_privilege('service_role', '${fn}', 'execute');`), 't', fn);
      assert.equal(
        mustSql(`select count(*) from pg_proc p where p.oid = '${fn}'::regprocedure and 'search_path=""' = any (p.proconfig);`),
        '1',
        `${fn} sets search_path`,
      );
    }
    const denied = sql(`select public.collector_cap_cutoff(10);`, { role: 'authenticated' });
    assert.equal(denied.ok, false);
    assert.match(denied.stderr, /permission denied/i);
  });

  test('job_embeddings is for the service role only', () => {
    for (const role of ['anon', 'authenticated']) {
      for (const priv of ['select', 'insert', 'update', 'delete']) {
        assert.equal(mustSql(`select has_table_privilege('${role}', 'public.job_embeddings', '${priv}');`), 'f', `${role} ${priv}`);
      }
      const r = sql('select count(*) from public.job_embeddings;', { role });
      assert.equal(r.ok, false);
      assert.match(r.stderr, /permission denied/i);
    }
    for (const priv of ['select', 'insert', 'update', 'delete']) {
      assert.equal(mustSql(`select has_table_privilege('service_role', 'public.job_embeddings', '${priv}');`), 't', priv);
    }
  });

  test('collector_cap_cutoff', () => {
    mustSql('truncate public.companies restart identity cascade;');
    const id = mustSql("insert into public.companies (ats, slug, name) values ('greenhouse', 'cap', 'Cap') returning id;").split('\n')[0];
    const day = (n) => `'2026-01-0${n}T00:00:00Z'`;
    const rows = [1, 2, 3, 4, 5].map((n) => `(${id}, 'greenhouse', 'c${n}', 't', 'u', 'h', true, ${day(n)})`);
    rows.push(`(${id}, 'greenhouse', 'newer-inactive', 't', 'u', 'h', false, ${day(9)})`);
    rows.push(`(${id}, 'greenhouse', 'undated', 't', 'u', 'h', true, null)`);
    mustSql(`insert into public.jobs (company_id, ats, external_id, title, apply_url, content_hash, is_active, posted_at) values ${rows.join(',')};`);
    const at = (n) => mustSql(`select public.collector_cap_cutoff(${n}) = ${day(`${6 - n}`.padStart(1, '0'))}::timestamptz;`);
    assert.equal(at(1), 't'); // the newest active job: Jan 5
    assert.equal(at(5), 't'); // the fifth newest: Jan 1
    assert.equal(mustSql('select public.collector_cap_cutoff(6) is null;'), 't'); // the 6th is the undated one
    assert.equal(mustSql('select public.collector_cap_cutoff(7) is null;'), 't'); // fewer than 7 active
    assert.equal(mustSql('select public.collector_cap_cutoff(100000) is null;'), 't');
    mustSql('delete from public.jobs;');
    assert.equal(mustSql('select public.collector_cap_cutoff(1) is null;'), 't'); // no rows
  });

  test('collector_set_embeddings updates only that company and counts the rows', () => {
    mustSql('truncate public.companies restart identity cascade;');
    const ids = mustSql(`insert into public.companies (ats, slug, name) values ('greenhouse', 'a', 'A'), ('greenhouse', 'b', 'B') returning id;`).split('\n');
    const [a, b] = ids;
    mustSql(`insert into public.jobs (company_id, ats, external_id, title, apply_url, content_hash) values
      (${a}, 'greenhouse', 'e1', 't', 'u', 'h'), (${a}, 'greenhouse', 'e2', 't', 'u', 'h'), (${a}, 'greenhouse', 'e3', 't', 'u', 'h'),
      (${b}, 'greenhouse', 'e1', 't', 'u', 'h');`);
    const rows = [
      { external_id: 'e1', embedding: JSON.parse(vec(1)), key: 'k1' },
      { external_id: 'e2', embedding: JSON.parse(vec(0, 1)), key: 'k2' },
      { external_id: 'missing', embedding: JSON.parse(vec(1)), key: 'k3' },
    ];
    const n = mustSql(`select public.collector_set_embeddings(${a}, ${q(JSON.stringify(rows))}::jsonb);`, { role: 'service_role' });
    assert.equal(n, '2');
    assert.equal(
      mustSql(`select c.slug || '/' || j.external_id || ':' || coalesce(j.embedding_key, '-') || ':' || (je.job_id is not null)
        from public.jobs j join public.companies c on c.id = j.company_id
        left join public.job_embeddings je on je.job_id = j.id order by 1;`),
      'a/e1:k1:true\na/e2:k2:true\na/e3:-:false\nb/e1:-:false',
    );
    // A second call overwrites; an empty list is zero.
    assert.equal(mustSql(`select public.collector_set_embeddings(${a}, '[]'::jsonb);`), '0');
    const again = [{ external_id: 'e1', embedding: JSON.parse(vec(0, 0, 1)), key: 'k9' }];
    assert.equal(mustSql(`select public.collector_set_embeddings(${a}, ${q(JSON.stringify(again))}::jsonb);`), '1');
    assert.equal(mustSql(`select embedding_key from public.jobs where company_id = ${a} and external_id = 'e1';`), 'k9');
    assert.equal(mustSql('select count(*) from public.job_embeddings;'), '2'); // upserted, not duplicated
    assert.equal(
      mustSql(`select (je.embedding operator(extensions.<=>) ${q(vec(0, 0, 1))}::extensions.halfvec) < 1e-6
        from public.job_embeddings je join public.jobs j on j.id = je.job_id where j.company_id = ${a} and j.external_id = 'e1';`),
      't',
    );
    // A wrong dimension raises and writes nothing.
    const bad = [{ external_id: 'e3', embedding: [1, 2, 3], key: 'bad' }];
    const r = sql(`select public.collector_set_embeddings(${a}, ${q(JSON.stringify(bad))}::jsonb);`);
    assert.equal(r.ok, false);
    assert.match(r.stderr, /dimensions/i);
    assert.equal(mustSql(`select embedding_key is null from public.jobs where external_id = 'e3';`), 't');
    assert.equal(mustSql('select count(*) from public.job_embeddings;'), '2');
    // Deleting a job (or its company) deletes its embedding.
    mustSql(`delete from public.jobs where company_id = ${a} and external_id = 'e2';`);
    assert.equal(mustSql('select count(*) from public.job_embeddings;'), '1');
    mustSql(`delete from public.companies where id = ${a};`);
    assert.equal(mustSql('select count(*) from public.job_embeddings;'), '0');
  });

  test('match_jobs: fixture is built', () => {
    mustSql('truncate public.companies restart identity cascade;');
    [companyA, companyB] = mustSql(`insert into public.companies (ats, slug, name) values ('greenhouse', 'acme', 'Acme Corp'), ('lever', 'beta', 'Beta') returning id;`).split('\n');
    jobSpecs.clear();
    addJobs(companyA, [
      // The reference job: 3 of 4 skills match, cosine .95 -> semantic 1.
      { title: 'base', skills: ['kafka', 'python', 'sql', 'docker'] },
      // Families
      { title: 'fam-frontend', families: ['frontend'] },
      { title: 'fam-multi', families: ['frontend', 'backend'] },
      { title: 'fam-none', families: [] },
      // Seniority (profile is mid)
      { title: 'sen-senior', seniority: 'senior' },
      { title: 'sen-junior', seniority: 'junior' },
      { title: 'sen-staff', seniority: 'staff' },
      { title: 'sen-intern', seniority: 'intern' },
      { title: 'sen-manager', seniority: 'manager' },
      { title: 'sen-null', seniority: null },
      // Location (profile is US, remote ok)
      { title: 'loc-us-onsite', countries: ['US'], remote: 'onsite' },
      { title: 'loc-gb-onsite', countries: ['GB'], remote: 'onsite' },
      { title: 'loc-us-gb-hybrid', countries: ['GB', 'US'], remote: 'hybrid' },
      { title: 'loc-remote-us', countries: ['US'], remote: 'remote' },
      { title: 'loc-remote-gb', countries: ['GB'], remote: 'remote' },
      { title: 'loc-remote-none', countries: [], remote: 'remote' },
      { title: 'loc-unknown', countries: [], remote: 'onsite' },
      { title: 'loc-unknown-hybrid', countries: [], remote: 'hybrid' },
      { title: 'loc-unknown-nulltype', countries: [], remote: null },
      // Age
      { title: 'age-old', posted: "now() - interval '40 days'" },
      { title: 'age-undated', posted: 'null' },
      // Excluded outright
      { title: 'inactive', active: false },
      { title: 'no-embedding', embedded: false },
      // Skills
      { title: 'skills-few', skills: ['python'], cos: 0.9 },
      { title: 'skills-unscored', skills: ['git', 'python', 'sql', 'docker', 'jira', 'agile'], families: ['backend'] },
      { title: 'skills-order', skills: ['kafka', 'python', 'redis', 'sql', 'go'] },
      { title: 'pm-exempt', families: ['product_management'], skills: ['jira', 'agile', 'python'] },
      // Threshold: no semantic, no skills, so well under 50
      { title: 'low', cos: 0.5, skills: ['kafka', 'redis', 'go'] },
    ]);
    addJobs(companyB, [{ title: 'beta-job', skills: ['python', 'sql', 'docker'] }]);
    assert.equal(mustSql('select count(*) from public.jobs;'), '29');
  });

  test('match_jobs: row shape, company name, matched and missing in the job order', () => {
    const rows = match();
    const base = rows.find((r) => r.title === 'base');
    assert.deepEqual(Object.keys(base), [
      'job_id', 'company_name', 'ats', 'title', 'location_raw', 'countries', 'remote_type', 'apply_url', 'posted_at',
      'seniority', 'role_families', 'match', 'skill_score', 'semantic_score', 'title_score', 'cosine', 'matched_skills',
      'missing_skills', 'location_unknown', 'total_count',
    ]);
    assert.equal(base.company_name, 'Acme Corp');
    assert.equal(rows.find((r) => r.title === 'beta-job').company_name, 'Beta');
    assert.equal(base.ats, 'greenhouse');
    assert.deepEqual(base.matched_skills, ['python', 'sql', 'docker']);
    assert.deepEqual(base.missing_skills, ['kafka']);
    assert.equal(base.skill_score, 0.75);
    assert.equal(base.semantic_score, 1);
    assert.equal(base.title_score, 1);
    assert.equal(base.match, 89); // round(100 * (.45 * .75 + .40 + .15))
    assert.ok(Math.abs(base.cosine - 0.95) < 2e-3);
    const order = rows.find((r) => r.title === 'skills-order');
    assert.deepEqual(order.matched_skills, ['python', 'sql']);
    assert.deepEqual(order.missing_skills, ['kafka', 'redis', 'go']);
  });

  test('match_jobs: role families, active and embedding are hard filters', () => {
    const rows = match();
    assert.ok(has(rows, 'base'));
    assert.ok(has(rows, 'fam-multi'));
    for (const t of ['fam-frontend', 'fam-none', 'inactive', 'no-embedding']) assert.ok(!has(rows, t), t);
    const front = match({ families: ['frontend'] });
    assert.deepEqual(titles(front).sort(), ['fam-frontend', 'fam-multi']);
    assert.deepEqual(match({ families: [] }), []);
  });

  test('match_jobs: seniority within one level, null seniority kept', () => {
    const rows = match();
    for (const t of ['sen-senior', 'sen-junior', 'sen-null']) assert.ok(has(rows, t), t);
    for (const t of ['sen-staff', 'sen-intern', 'sen-manager']) assert.ok(!has(rows, t), t);
    assert.ok(Math.abs(rows.find((r) => r.title === 'sen-senior').title_score - PARAMS.title_one_level) < 1e-6);
    assert.ok(Math.abs(rows.find((r) => r.title === 'sen-null').title_score - PARAMS.title_unknown) < 1e-6);
    // Distance follows the `levels` order: a staff profile sees senior and principal, not mid.
    const staff = match({ seniority: 'staff', families: ['backend'] });
    assert.ok(has(staff, 'sen-senior') && has(staff, 'sen-staff') && !has(staff, 'base') && !has(staff, 'sen-junior'));
    // No profile seniority: no seniority filter.
    const any = match({ seniority: null });
    assert.ok(has(any, 'sen-staff') && has(any, 'sen-intern'));
  });

  test('match_jobs: location rule, with remote_requires_country on', () => {
    const rows = match();
    for (const t of ['loc-us-onsite', 'loc-us-gb-hybrid', 'loc-remote-us', 'loc-remote-none', 'loc-unknown', 'loc-unknown-hybrid', 'loc-unknown-nulltype']) {
      assert.ok(has(rows, t), t);
    }
    for (const t of ['loc-gb-onsite', 'loc-remote-gb']) assert.ok(!has(rows, t), t);
    const flag = (t) => rows.find((r) => r.title === t).location_unknown;
    assert.equal(flag('loc-unknown'), true);
    assert.equal(flag('loc-unknown-hybrid'), true);
    assert.equal(flag('loc-unknown-nulltype'), true);
    assert.equal(flag('loc-remote-none'), false);
    assert.equal(flag('loc-us-onsite'), false);
  });

  test('match_jobs: location rule, with remote_requires_country off', () => {
    const rows = match({ params: { ...PARAMS, remote_requires_country: false } });
    assert.ok(has(rows, 'loc-remote-gb'));
    assert.ok(!has(rows, 'loc-gb-onsite'));
  });

  test('match_jobs: without remote_ok, only countries (and unknown) count', () => {
    const rows = match({ remoteOk: false });
    assert.ok(has(rows, 'loc-remote-us')); // a US remote job still overlaps US
    assert.ok(!has(rows, 'loc-remote-gb'));
    assert.ok(!has(rows, 'loc-remote-none')); // remote and no country: only through remote_ok
    assert.ok(has(rows, 'loc-unknown'));
    const off = match({ remoteOk: false, params: { ...PARAMS, remote_requires_country: false } });
    assert.ok(!has(off, 'loc-remote-gb'));
  });

  test('match_jobs: filters remote_only, countries and posted_within_days', () => {
    const remote = match({ filters: { remote_only: true } });
    assert.deepEqual(titles(remote).filter((t) => t.startsWith('loc-')).sort(), ['loc-remote-none', 'loc-remote-us']);
    assert.ok(remote.every((r) => r.remote_type === 'remote'));

    // filters.countries replaces the profile's countries when non-empty.
    const gb = match({ filters: { countries: ['GB'] } });
    assert.ok(has(gb, 'loc-gb-onsite') && has(gb, 'loc-remote-gb') && has(gb, 'loc-us-gb-hybrid'));
    assert.ok(!has(gb, 'loc-us-onsite') && !has(gb, 'loc-remote-us'));
    assert.ok(has(gb, 'loc-remote-none') && has(gb, 'loc-unknown'));
    const empty = match({ filters: { countries: [] } });
    assert.ok(has(empty, 'loc-us-onsite') && !has(empty, 'loc-gb-onsite'));
    const noProfileCountries = match({ countries: [], filters: { countries: ['GB'] } });
    assert.ok(has(noProfileCountries, 'loc-gb-onsite'));

    const recent = match({ filters: { posted_within_days: 30 } });
    assert.ok(has(match(), 'age-old') && has(match(), 'age-undated'));
    assert.ok(!has(recent, 'age-old') && !has(recent, 'age-undated') && has(recent, 'base'));
  });

  test('match_jobs: scored skills, the few-skills fallback and the exempt family', () => {
    const rows = match();
    const few = rows.find((r) => r.title === 'skills-few');
    assert.equal(few.skill_score, few.semantic_score); // one skill: fewer than min_job_skills
    assert.deepEqual(few.matched_skills, ['python']);
    const un = rows.find((r) => r.title === 'skills-unscored');
    assert.deepEqual(un.matched_skills, ['python', 'sql', 'docker']);
    assert.deepEqual(un.missing_skills, []); // git, jira, agile are not scored
    assert.equal(un.skill_score, 1);
    // product_management keeps its generic skills when the job is in that family.
    const pm = match({ families: ['product_management'], skills: ['jira', 'python'] }).find((r) => r.title === 'pm-exempt');
    assert.deepEqual(pm.matched_skills, ['jira', 'python']);
    assert.deepEqual(pm.missing_skills, ['agile']);
    assert.ok(Math.abs(pm.skill_score - 2 / 3) < 1e-6);
    // The same skills on a backend job are not scored.
    const both = match({ families: ['backend', 'product_management'], skills: ['jira'] });
    assert.deepEqual(both.find((r) => r.title === 'skills-unscored').matched_skills, []);
  });

  test('match_jobs: threshold, total_count and ordering', () => {
    const all = match({ minScore: 0 });
    assert.ok(has(all, 'low'));
    const low = all.find((r) => r.title === 'low');
    assert.ok(low.match < 50);
    const rows = match();
    assert.ok(!has(rows, 'low'));
    assert.ok(rows.every((r) => r.match >= 50));
    assert.ok(rows.every((r) => r.total_count === rows.length));
    assert.equal(all[0].total_count, all.length);
    assert.ok(all.length > rows.length);
    // A higher threshold cuts further.
    const strict = match({ minScore: 90 });
    assert.ok(strict.every((r) => r.match >= 90) && strict.length < rows.length);
    // match desc, then posted_at desc.
    for (let i = 1; i < rows.length; i++) {
      const [a, b] = [rows[i - 1], rows[i]];
      const later = (a.posted_at ?? '') >= (b.posted_at ?? '') && !(a.posted_at === null && b.posted_at !== null);
      assert.ok(a.match > b.match || (a.match === b.match && later), `${a.title} before ${b.title}`);
    }
  });

  test('match_jobs: equal scores order by posted_at desc (undated last), then id; offset and limit page', () => {
    mustSql('truncate public.companies restart identity cascade;');
    const [id] = mustSql(`insert into public.companies (ats, slug, name) values ('greenhouse', 'page', 'Page') returning id;`).split('\n');
    const uuid = (n) => `00000000-0000-0000-0000-00000000000${n}`;
    const day = (n) => `'2026-02-0${n}T00:00:00Z'`;
    addJobs(id, [
      { title: 'p-undated', families: ['mobile'], skills: NO_MATCH, posted: 'null', id: uuid(1) },
      { title: 'p-old', families: ['mobile'], skills: NO_MATCH, posted: day(1), id: uuid(2) },
      { title: 'p-new-b', families: ['mobile'], skills: NO_MATCH, posted: day(3), id: uuid(4) },
      { title: 'p-new-a', families: ['mobile'], skills: NO_MATCH, posted: day(3), id: uuid(3) },
      { title: 'p-mid', families: ['mobile'], skills: NO_MATCH, posted: day(2), id: uuid(5) },
      { title: 'p-better', families: ['mobile'], posted: day(1), id: uuid(6), skills: ['python', 'sql', 'docker'] },
    ]);
    const expected = ['p-better', 'p-new-a', 'p-new-b', 'p-mid', 'p-old', 'p-undated'];
    const all = match({ families: ['mobile'] });
    assert.deepEqual(titles(all), expected);
    assert.ok(all.every((r) => r.total_count === 6));

    const page = match({ families: ['mobile'], limit: 2, offset: 1 });
    assert.deepEqual(titles(page), ['p-new-a', 'p-new-b']);
    assert.ok(page.every((r) => r.total_count === 6));
    assert.deepEqual(titles(match({ families: ['mobile'], limit: 10, offset: 5 })), ['p-undated']);
    assert.deepEqual(match({ families: ['mobile'], limit: 10, offset: 6 }), []);
    assert.deepEqual(match({ families: ['mobile'], limit: 0 }), []);
  });

  test('match_jobs: only the `candidates` nearest are scored', () => {
    mustSql('truncate public.companies restart identity cascade;');
    const [id] = mustSql(`insert into public.companies (ats, slug, name) values ('greenhouse', 'cand', 'Cand') returning id;`).split('\n');
    const cos = [0.99, 0.97, 0.95, 0.93, 0.91, 0.89];
    addJobs(id, cos.map((c, i) => ({ title: `c${i}`, families: ['security'], cos: c, skills: ['python', 'sql', 'docker'] })));
    const three = match({ families: ['security'], params: { ...PARAMS, candidates: 3 }, minScore: 0 });
    assert.deepEqual(titles(three).sort(), ['c0', 'c1', 'c2']);
    assert.ok(three.every((r) => r.total_count === 3)); // counted among the candidates
    const all = match({ families: ['security'], minScore: 0 });
    assert.equal(all.length, 6);
    // The candidates are chosen by distance before the score, among the rows that pass the filters.
    mustSql(`update public.jobs set countries = array['GB'] where title in ('c0', 'c1');`);
    const filtered = match({ families: ['security'], params: { ...PARAMS, candidates: 3 }, minScore: 0 });
    assert.deepEqual(titles(filtered).sort(), ['c2', 'c3', 'c4']);
  });

  test('SQL and computeMatch agree on every row', () => {
    mustSql('truncate public.companies restart identity cascade;');
    [companyA, companyB] = mustSql(`insert into public.companies (ats, slug, name) values ('greenhouse', 'acme', 'Acme Corp'), ('lever', 'beta', 'Beta') returning id;`).split('\n');
    jobSpecs.clear();
    const specs = [];
    // A grid of cosine, seniority and skills so the clamp, the fallback and every title score are hit.
    const skillSets = [[], ['python'], ['python', 'sql'], ['python', 'sql', 'docker'], ['kafka', 'go', 'redis'], ['git', 'jira', 'python', 'kafka'], ['python', 'sql', 'docker', 'kafka', 'redis', 'go', 'java', 'rust']];
    let n = 0;
    for (const cos of [0.99, 0.92, 0.9, 0.85, 0.8, 0.77, 0.75, 0.7, 0.4]) {
      for (const seniority of ['mid', 'senior', 'junior', null]) {
        const skills = skillSets[n % skillSets.length];
        const families = n % 5 === 0 ? ['product_management', 'backend'] : ['backend'];
        specs.push({ title: `grid-${n}`, cos, seniority, skills, families });
        n++;
      }
    }
    addJobs(companyA, specs);
    const p = { ...PROFILE, families: ['backend', 'product_management'], skills: ['python', 'sql', 'docker', 'jira'] };
    for (const profile of [p, { ...p, seniority: 'senior' }, { ...p, skills: [] }]) {
      const rows = match({ ...profile, minScore: 0 });
      assert.ok(rows.length > 20, `got ${rows.length} rows`);
      for (const row of rows) {
        const job = jobSpecs.get(row.title);
        const js = computeMatch(
          {
            cosine: row.cosine, // what SQL returned, rounded to real
            jobSkills: job.skills,
            jobFamilies: job.families,
            jobSeniority: job.seniority,
            profileSkills: profile.skills,
            profileSeniority: profile.seniority,
          },
          PARAMS,
        );
        const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-4, `${row.title} ${what}: sql ${a} js ${b}`);
        near(row.semantic_score, js.semantic_score, 'semantic');
        near(row.skill_score, js.skill_score, 'skill');
        near(row.title_score, js.title_score, 'title');
        assert.equal(row.match, js.match, `${row.title} match`);
        assert.deepEqual(row.matched_skills, js.matched_skills, `${row.title} matched`);
        assert.deepEqual(row.missing_skills, js.missing_skills, `${row.title} missing`);
      }
    }
  });
}

if (SKIP) {
  test('011_job_feed_matching.sql against Postgres', { skip: SKIP }, () => {});
} else {
  suite();
}
