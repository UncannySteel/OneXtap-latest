-- ============================================================
-- 010 — Job feed: companies, jobs, collector runs
-- ============================================================
-- Phase 1 of the resume-matched job feed (docs/plans/active/job-feed.md).
-- A scheduled collector (collector/, GitHub Actions) reads public ATS boards
-- (Greenhouse, Lever; Ashby and SmartRecruiters later) and writes here with
-- the service role. This file creates:
--
--   companies       the boards the collector polls, and their health
--   jobs            one row per posting, deduplicated on (company_id,
--                   external_id), kept fresh by last_seen_at
--   collector_runs  one row per collector run (counts and notes)
--   collector_cleanup(p_inactive_days, p_max_active)
--                   deletes long-inactive postings, then the oldest active
--                   ones above a cap
--   collector_db_size_bytes()
--                   the database size, for the run's storage warning
--
-- PASTE THIS FILE, NOT supabase/schema.sql, INTO THE SUPABASE SQL EDITOR.
-- schema.sql drops and recreates the `on_auth_user_created` trigger on
-- auth.users, so re-running it against a live project briefly leaves
-- sign-ups without a profile row. It must never be re-run against production.
--
-- Safe to re-run: every table and index is `if not exists`, every policy is
-- dropped before it is created, functions are `create or replace`, and the
-- grants can be repeated. It touches no existing table or row, and needs
-- nothing from 001-009 (gen_random_uuid() is core in Postgres 13+, so no
-- extension is required). The named check constraints are part of the
-- create table statements: re-running does not add them to a table that
-- already exists, which is fine for a file applied once to a fresh project.
-- A later migration that changes one drops it by name and adds the new one.
--
-- Not here, on purpose:
--   * No embedding column (plan decision D4). Phase 3 adds it, after
--     production's pgvector version has been checked; until then this file
--     carries no pgvector dependency.
--   * No match_profiles table (plan decision D5). A per-user derived skills
--     profile would be a new place profile data is stored (CLAUDE.md rule 8)
--     and needs the owner's decision and a privacy-page change first.
--
-- STORAGE: the free tier holds 500 MB. Job descriptions are NEVER stored; the
-- collector keeps title, location, apply URL, the role families, seniority
-- and skills extracted from the text, and content_hash (a sha256 of title +
-- description + location, used only to see that a posting changed). collector_cleanup() keeps the table under a cap, and
-- collector_db_size_bytes() lets the run warn before the limit.
--
-- Record the apply in supabase/migrations/README.md.

-- ------------------------------------------------------------
-- 1. Tables
-- ------------------------------------------------------------
create table if not exists public.companies (
  id bigint generated always as identity primary key,
  ats text not null
    constraint companies_ats_check
    check (ats in ('greenhouse', 'lever', 'ashby', 'smartrecruiters')),
  slug text not null,
  name text,
  is_active boolean not null default true,
  -- Reset to 0 on a good fetch; the collector turns is_active off at 5.
  consecutive_failures int not null default 0
    constraint companies_consecutive_failures_check
    check (consecutive_failures >= 0),
  last_checked_at timestamptz,
  last_job_count int,
  -- seed | discovered | manual
  source text not null default 'seed'
    constraint companies_source_check
    check (source in ('seed', 'discovered', 'manual')),
  unique (ats, slug)
);

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  company_id bigint not null references public.companies(id) on delete cascade,
  ats text not null
    constraint jobs_ats_check
    check (ats in ('greenhouse', 'lever', 'ashby', 'smartrecruiters')),
  external_id text not null,
  title text not null,
  role_families text[] not null default '{}',
  -- intern | junior | mid | senior | staff | principal | manager
  seniority text
    constraint jobs_seniority_check
    check (seniority is null or seniority in
      ('intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'manager')),
  location_raw text,
  -- ISO 3166-1 alpha-2
  countries text[] not null default '{}',
  -- remote | hybrid | onsite | unknown
  remote_type text
    constraint jobs_remote_type_check
    check (remote_type is null or remote_type in
      ('remote', 'hybrid', 'onsite', 'unknown')),
  apply_url text not null,
  posted_at timestamptz,
  skills text[] not null default '{}',
  content_hash text not null,
  is_active boolean not null default true,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (company_id, external_id)
);

create table if not exists public.collector_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  companies_ok int,
  companies_failed int,
  jobs_new int,
  jobs_updated int,
  jobs_deactivated int,
  jobs_deleted int,
  embeddings_generated int,
  notes text
);

-- ------------------------------------------------------------
-- 2. Indexes
-- ------------------------------------------------------------
-- The feed's "active, newest first" read.
create index if not exists idx_jobs_active_posted_at
  on public.jobs (is_active, posted_at);
-- collector_cleanup(): inactive rows by age.
create index if not exists idx_jobs_active_last_seen_at
  on public.jobs (is_active, last_seen_at);
-- GIN so `role_families && array['backend']` and friends are index scans.
create index if not exists idx_jobs_role_families on public.jobs using gin (role_families);
create index if not exists idx_jobs_skills on public.jobs using gin (skills);
create index if not exists idx_jobs_countries on public.jobs using gin (countries);

-- ------------------------------------------------------------
-- 3. Row level security
-- ------------------------------------------------------------
alter table public.companies enable row level security;
alter table public.jobs enable row level security;
alter table public.collector_runs enable row level security;

-- Job postings are public data, so a signed-in user may read companies and
-- jobs. Nobody but the collector writes them, and the collector uses the
-- service role (which bypasses RLS), so there is no insert, update or delete
-- policy, on purpose: same anti-tamper shape as credit_transactions. The
-- browser can read the feed and can never poison it.
drop policy if exists "Authenticated users can view companies" on public.companies;
create policy "Authenticated users can view companies"
  on public.companies for select to authenticated
  using (true);

drop policy if exists "Authenticated users can view jobs" on public.jobs;
create policy "Authenticated users can view jobs"
  on public.jobs for select to authenticated
  using (true);

-- collector_runs: zero policies. Operational metadata that no browser needs.

-- ------------------------------------------------------------
-- 4. Grants
-- ------------------------------------------------------------
-- Supabase grants every new table, sequence and function in `public` to anon
-- and authenticated by default. RLS alone would stop a write, but RLS limits
-- rows, not what a role may attempt, and one future "for all" policy would
-- open the table. These revokes make the policy story above true at the
-- privilege level too (compare 008).
revoke all on public.companies, public.jobs, public.collector_runs from anon;
revoke insert, update, delete, truncate, references, trigger
  on public.companies, public.jobs from authenticated;
revoke all on public.collector_runs from authenticated;

-- The identity columns' sequences (public.companies_id_seq and
-- public.collector_runs_id_seq; pg_get_serial_sequence names them).
revoke all on sequence public.companies_id_seq, public.collector_runs_id_seq
  from anon, authenticated;

grant all on public.companies, public.jobs, public.collector_runs to service_role;
grant usage, select, update on sequence public.companies_id_seq, public.collector_runs_id_seq
  to service_role;

-- ------------------------------------------------------------
-- 5. collector_cleanup — keep the table inside the storage budget
-- ------------------------------------------------------------
-- 1. Deletes postings that have been inactive for p_inactive_days or more
--    (a posting is deactivated when its board stops listing it).
-- 2. If more than p_max_active active postings remain, deletes the surplus,
--    oldest first: posted_at ascending (no date first), then first_seen_at,
--    then id, so the result is deterministic.
-- Returns how many rows each step deleted.
create or replace function public.collector_cleanup(
  p_inactive_days integer default 7,
  p_max_active integer default 150000
)
returns table (deleted_inactive bigint, deleted_over_cap bigint)
language plpgsql
set search_path = ''
as $$
declare
  v_inactive bigint := 0;
  v_over bigint := 0;
  v_active bigint;
begin
  if p_inactive_days is null or p_inactive_days < 1 then
    raise exception 'p_inactive_days must be at least 1' using errcode = '22023';
  end if;
  if p_max_active is null or p_max_active < 1 then
    raise exception 'p_max_active must be at least 1' using errcode = '22023';
  end if;

  delete from public.jobs j
  where j.is_active = false
    and j.last_seen_at < now() - make_interval(days => p_inactive_days);
  get diagnostics v_inactive = row_count;

  select count(*) into v_active from public.jobs j where j.is_active;

  if v_active > p_max_active then
    delete from public.jobs j
    where j.id in (
      select o.id
      from public.jobs o
      where o.is_active
      order by o.posted_at asc nulls first, o.first_seen_at asc, o.id asc
      limit (v_active - p_max_active)
    );
    get diagnostics v_over = row_count;
  end if;

  return query select v_inactive, v_over;
end;
$$;

-- ------------------------------------------------------------
-- 6. collector_db_size_bytes — for the run's storage warning
-- ------------------------------------------------------------
create or replace function public.collector_db_size_bytes()
returns bigint
language sql
stable
set search_path = ''
as $$
  select pg_catalog.pg_database_size(pg_catalog.current_database());
$$;

-- ------------------------------------------------------------
-- 7. The service role only
-- ------------------------------------------------------------
-- Supabase grants new functions to anon and authenticated by default; the
-- revoke means a signed-in browser cannot even call them.
revoke all on function public.collector_cleanup(integer, integer) from public, anon, authenticated;
grant execute on function public.collector_cleanup(integer, integer) to service_role;
revoke all on function public.collector_db_size_bytes() from public, anon, authenticated;
grant execute on function public.collector_db_size_bytes() to service_role;

-- PostgREST serves new tables and functions once its schema cache reloads.
notify pgrst, 'reload schema';
