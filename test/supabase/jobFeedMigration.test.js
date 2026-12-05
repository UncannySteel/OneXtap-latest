/**
 * supabase/migrations/010_job_feed.sql against a real Postgres.
 *
 * Opt-in: set ONEXTAP_PG_URL to a LOCAL Supabase Postgres (its anon,
 * authenticated and service_role roles and default privileges are what the
 * migration's revokes are written against), e.g.
 *   ONEXTAP_PG_URL=postgres://postgres:postgres@127.0.0.1:54322/postgres
 * Without it the tests are skipped so `npm test` stays green. The test DROPS
 * and recreates companies, jobs, collector_runs and the two collector
 * functions, so it refuses any host but localhost. Needs the `psql` binary;
 * no npm dependency.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const URL_ENV = process.env.ONEXTAP_PG_URL;
const SKIP = URL_ENV ? false : 'set ONEXTAP_PG_URL to a local Supabase Postgres';
const MIGRATION = fileURLToPath(new URL('../../supabase/migrations/010_job_feed.sql', import.meta.url));
const MIGRATION_SQL = readFileSync(MIGRATION, 'utf8');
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

/** Runs a script in one psql session; optionally as a Supabase role. */
function sql(script, { role } = {}) {
  let full = script;
  if (role) {
    const claims = JSON.stringify({ role, sub: '00000000-0000-0000-0000-000000000001' });
    full = `set role ${role};\nselect set_config('request.jwt.claims', '${claims}', false) as _claims \\gset\n${script}`;
  }
  const result = spawnSync('psql', [URL_ENV, '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-A', '-t'], {
    input: full,
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return { ok: result.status === 0, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

function mustSql(script, opts) {
  const result = sql(script, opts);
  assert.ok(result.ok, `${script}\n${result.stderr}`);
  return result.stdout;
}

function denied(script, role) {
  const result = sql(script, { role });
  assert.equal(result.ok, false, `expected failure as ${role}: ${script}`);
  assert.match(result.stderr, /permission denied/i, `${role}: ${script}\n${result.stderr}`);
}

function rejected(script, pattern) {
  const result = sql(script);
  assert.equal(result.ok, false, `expected failure: ${script}`);
  assert.match(result.stderr, pattern, script);
}

const DROP_ALL = `
drop function if exists public.collector_cleanup(integer, integer) cascade;
drop function if exists public.collector_db_size_bytes() cascade;
drop table if exists public.jobs cascade;
drop table if exists public.collector_runs cascade;
drop table if exists public.companies cascade;
`;

function freshCompany(ats = 'greenhouse', slug = 'acme') {
  return mustSql(`insert into public.companies (ats, slug, name) values ('${ats}', '${slug}', 'Acme') returning id;`)
    .split('\n')[0];
}

function insertJob(companyId, externalId, { active = true, seen = 'now()', posted = 'null' } = {}) {
  mustSql(`insert into public.jobs (company_id, ats, external_id, title, apply_url, content_hash, is_active, last_seen_at, posted_at)
    values (${companyId}, 'greenhouse', '${externalId}', 't', 'https://x.test/${externalId}', 'h', ${active}, ${seen}, ${posted});`);
}

function suite() {
  test.before(() => {
    assertLocal(URL_ENV);
    mustSql(DROP_ALL);
  });
  test.after(() => {
    mustSql(DROP_ALL);
  });

  test('the migration applies, and applies a second time', () => {
    const first = sql(MIGRATION_SQL);
    assert.ok(first.ok, first.stderr);
    const second = sql(MIGRATION_SQL);
    assert.ok(second.ok, second.stderr);
  });

  test('columns match the spec', () => {
    const columns = (table) =>
      mustSql(`select column_name || ':' || data_type from information_schema.columns
        where table_schema = 'public' and table_name = '${table}' order by ordinal_position;`).split('\n');
    assert.deepEqual(columns('companies'), [
      'id:bigint', 'ats:text', 'slug:text', 'name:text', 'is_active:boolean',
      'consecutive_failures:integer', 'last_checked_at:timestamp with time zone',
      'last_job_count:integer', 'source:text',
    ]);
    assert.deepEqual(columns('jobs'), [
      'id:uuid', 'company_id:bigint', 'ats:text', 'external_id:text', 'title:text',
      'role_families:ARRAY', 'seniority:text', 'location_raw:text', 'countries:ARRAY',
      'remote_type:text', 'apply_url:text', 'posted_at:timestamp with time zone',
      'skills:ARRAY', 'content_hash:text', 'is_active:boolean',
      'first_seen_at:timestamp with time zone', 'last_seen_at:timestamp with time zone',
    ]);
    assert.deepEqual(columns('collector_runs'), [
      'id:bigint', 'started_at:timestamp with time zone', 'finished_at:timestamp with time zone',
      'companies_ok:integer', 'companies_failed:integer', 'jobs_new:integer',
      'jobs_updated:integer', 'jobs_deactivated:integer', 'jobs_deleted:integer',
      'embeddings_generated:integer', 'notes:text',
    ]);
    const arrays = mustSql(`select table_name || '.' || column_name || ':' || udt_name
      from information_schema.columns where table_schema = 'public' and data_type = 'ARRAY'
      order by 1;`).split('\n');
    assert.deepEqual(arrays, ['jobs.countries:_text', 'jobs.role_families:_text', 'jobs.skills:_text']);
  });

  test('row level security is on for all three tables', () => {
    const rows = mustSql(`select relname || ':' || relrowsecurity from pg_class
      where relnamespace = 'public'::regnamespace
        and relname in ('companies', 'jobs', 'collector_runs') order by relname;`).split('\n');
    assert.deepEqual(rows, ['collector_runs:true', 'companies:true', 'jobs:true']);
  });

  test('authenticated reads companies and jobs and writes nothing', () => {
    mustSql('truncate public.companies restart identity cascade;');
    const id = freshCompany();
    insertJob(id, 'j1');
    mustSql(`insert into public.collector_runs (notes) values ('n');`);

    assert.equal(mustSql('select count(*) from public.companies;', { role: 'authenticated' }), '1');
    assert.equal(mustSql('select count(*) from public.jobs;', { role: 'authenticated' }), '1');

    for (const stmt of [
      `insert into public.companies (ats, slug) values ('lever', 'x');`,
      `update public.companies set name = 'z';`,
      'delete from public.companies;',
      `insert into public.jobs (company_id, ats, external_id, title, apply_url, content_hash)
         values (${id}, 'lever', 'e', 't', 'u', 'h');`,
      `update public.jobs set title = 'z';`,
      'delete from public.jobs;',
      'truncate public.jobs;',
      'select count(*) from public.collector_runs;',
      `insert into public.collector_runs (notes) values ('x');`,
    ]) {
      denied(stmt, 'authenticated');
    }
    // Nothing changed.
    assert.equal(mustSql('select count(*) from public.jobs where title = \'t\';'), '1');
  });

  test('anon reads nothing', () => {
    denied('select count(*) from public.jobs;', 'anon');
    denied('select count(*) from public.companies;', 'anon');
    denied('select count(*) from public.collector_runs;', 'anon');
    denied(`insert into public.companies (ats, slug) values ('lever', 'x');`, 'anon');
  });

  test('no browser role can use the identity sequences', () => {
    for (const role of ['anon', 'authenticated']) {
      denied("select nextval('public.companies_id_seq');", role);
      denied("select nextval('public.collector_runs_id_seq');", role);
    }
  });

  test('service_role inserts, updates and deletes on all three tables', () => {
    mustSql('truncate public.companies restart identity cascade; truncate public.collector_runs;');
    const asService = (script) => mustSql(script, { role: 'service_role' });
    const id = asService(`insert into public.companies (ats, slug, name) values ('lever', 'svc', 'S') returning id;`)
      .split('\n')[0];
    asService(`insert into public.jobs (company_id, ats, external_id, title, apply_url, content_hash)
      values (${id}, 'lever', 'e1', 't', 'https://x.test', 'h');`);
    asService(`insert into public.collector_runs (notes) values ('run');`);
    asService(`update public.companies set name = 'S2' where id = ${id};`);
    asService(`update public.jobs set title = 't2' where external_id = 'e1';`);
    asService(`update public.collector_runs set notes = 'run2';`);
    assert.equal(asService('select title from public.jobs;'), 't2');
    asService('delete from public.jobs; delete from public.collector_runs; delete from public.companies;');
    assert.equal(mustSql('select (select count(*) from public.jobs) + (select count(*) from public.companies) + (select count(*) from public.collector_runs);'), '0');
  });

  test('the collector functions are for service_role only', () => {
    for (const role of ['authenticated', 'anon']) {
      denied('select * from public.collector_cleanup();', role);
      denied('select public.collector_db_size_bytes();', role);
    }
    const size = mustSql('select public.collector_db_size_bytes();', { role: 'service_role' });
    assert.ok(Number(size) > 0, size);
    mustSql('select * from public.collector_cleanup();', { role: 'service_role' });
  });

  test('collector_cleanup removes stale inactive jobs and trims to the cap', () => {
    mustSql('truncate public.companies restart identity cascade;');
    const id = freshCompany();
    insertJob(id, 'inactive-8d', { active: false, seen: "now() - interval '8 days'" });
    insertJob(id, 'inactive-6d', { active: false, seen: "now() - interval '6 days'" });
    insertJob(id, 'active-30d', { active: true, seen: "now() - interval '30 days'" });

    const first = mustSql('select deleted_inactive, deleted_over_cap from public.collector_cleanup();', { role: 'service_role' });
    assert.equal(first, '1|0');
    const left = mustSql('select external_id from public.jobs order by external_id;').split('\n');
    assert.deepEqual(left, ['active-30d', 'inactive-6d']);

    mustSql('truncate public.jobs;');
    insertJob(id, 'p-null');
    insertJob(id, 'p-2026-01', { posted: "'2026-01-01'" });
    insertJob(id, 'p-2026-02', { posted: "'2026-02-01'" });
    insertJob(id, 'p-2026-03', { posted: "'2026-03-01'" });
    insertJob(id, 'p-2026-04', { posted: "'2026-04-01'" });
    const second = mustSql('select deleted_inactive, deleted_over_cap from public.collector_cleanup(7, 3);', { role: 'service_role' });
    assert.equal(second, '0|2');
    const kept = mustSql('select external_id from public.jobs order by external_id;').split('\n');
    assert.deepEqual(kept, ['p-2026-02', 'p-2026-03', 'p-2026-04']);

    // At or under the cap: nothing more goes.
    assert.equal(mustSql('select deleted_inactive, deleted_over_cap from public.collector_cleanup(7, 3);', { role: 'service_role' }), '0|0');
  });

  test('collector_cleanup rejects bad arguments', () => {
    for (const call of ['collector_cleanup(0)', 'collector_cleanup(-1)', 'collector_cleanup(7, 0)']) {
      const result = sql(`select * from public.${call};`, { role: 'service_role' });
      assert.equal(result.ok, false, call);
      assert.match(result.stderr, /must be at least 1/, call);
    }
  });

  test('constraints', () => {
    mustSql('truncate public.companies restart identity cascade;');
    rejected(`insert into public.companies (ats, slug) values ('workday', 'x');`, /companies_ats_check/);
    rejected(`insert into public.companies (ats, slug, source) values ('lever', 'x', 'scraped');`, /companies_source_check/);
    rejected(`insert into public.companies (ats, slug, consecutive_failures) values ('lever', 'x', -1);`, /companies_consecutive_failures_check/);
    const id = freshCompany('lever', 'dupe');
    rejected(`insert into public.companies (ats, slug) values ('lever', 'dupe');`, /duplicate key/);

    const job = (extra, value, ext = 'e1') =>
      `insert into public.jobs (company_id, ats, external_id, title, apply_url, content_hash${extra ? `, ${extra}` : ''})
       values (${id}, 'lever', '${ext}', 't', 'u', 'h'${extra ? `, ${value}` : ''});`;
    rejected(`insert into public.jobs (company_id, ats, external_id, title, apply_url, content_hash)
      values (${id}, 'workday', 'e', 't', 'u', 'h');`, /jobs_ats_check/);
    rejected(job('remote_type', "'office'"), /jobs_remote_type_check/);
    rejected(job('seniority', "'wizard'"), /jobs_seniority_check/);

    mustSql(job('seniority, remote_type', "'staff', 'hybrid'"));
    mustSql(job('', '', 'e-null-enums'));
    rejected(job('', '', 'e1'), /duplicate key/);

    mustSql('delete from public.companies;');
    assert.equal(mustSql('select count(*) from public.jobs;'), '0');
  });

  test('deleting a company deletes its jobs', () => {
    mustSql('truncate public.companies restart identity cascade;');
    const a = freshCompany('greenhouse', 'a');
    const b = freshCompany('greenhouse', 'b');
    insertJob(a, 'a1');
    insertJob(a, 'a2');
    insertJob(b, 'b1');
    mustSql(`delete from public.companies where id = ${a};`);
    assert.equal(mustSql('select external_id from public.jobs;'), 'b1');
  });
}

if (SKIP) {
  test('010_job_feed.sql against Postgres', { skip: SKIP }, () => {});
} else {
  suite();
}
