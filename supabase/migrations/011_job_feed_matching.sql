-- ============================================================
-- 011 — Job feed: embeddings and matching
-- ============================================================
-- Phase 3 of the resume-matched job feed (docs/plans/active/job-feed.md).
-- Adds to the tables of 010:
--
--   job_embeddings      one row per embedded posting: job_id (primary key,
--                       references jobs, cascades) and embedding
--                       extensions.halfvec(384), the gte-small vector
--   jobs.embedding_key  text, `${content_hash}:${embeddingVersion}` of the
--                       text that was embedded; a different expected key
--                       means "embed again" (null until embedded)
--   match_jobs(...)     the feed query: hard filters, the nearest candidates
--                       by cosine distance, then the score (matching/scoring.js
--                       is its JS mirror, and test/supabase/jobFeedMatching.test.js
--                       checks the two agree)
--   collector_set_embeddings(p_company_id, p_rows)
--                       stores embeddings (job_embeddings) and keys
--                       (jobs.embedding_key) for one company's postings
--   collector_cap_cutoff(p_max_active)
--                       the posted_at of the p_max_active-th newest active
--                       posting, so the collector does not insert postings
--                       that collector_cleanup() would delete again
--
-- REQUIRES pgvector 0.7 or later (the halfvec type) and migration 010. Check
-- before applying:
--   select extversion from pg_extension where extname = 'vector';
--   select name, default_version, installed_version
--     from pg_available_extensions where name = 'vector';
-- (Supabase ships 0.8.x.) PASTE THIS FILE, NOT supabase/schema.sql, INTO THE
-- SUPABASE SQL EDITOR.
--
-- Safe to re-run: the extension, the columns and the schema are `if not
-- exists`, functions are `create or replace`, the grants can be repeated.
-- Every function runs with `search_path = ''`, so every name is qualified
-- (public.jobs, extensions.halfvec, operator(extensions.<=>)).
--
-- WHY A SEPARATE TABLE. The collector sets last_seen_at = now() on every
-- active posting on every run, and Postgres rewrites the whole row for each
-- update, so a vector stored inline in jobs would be copied every day. With
-- the vector in job_embeddings it is written only when a posting is
-- re-embedded, and jobs stays small.
--
-- NO VECTOR INDEX, on purpose. The hard filters (role family, seniority,
-- location, age) leave an exact set, and match_jobs() sorts that set by
-- distance and keeps the nearest `candidates`. Measured on 100,000 synthetic
-- active postings (local Postgres 15.8, pgvector 0.8.0, 384-d halfvec, role
-- family mix as in the live data), median / worst of 10 runs: see the Phase 3
-- result in the plan (all cases well under 100 ms, against a budget of 1 s).
-- An HNSW index (halfvec_cosine_ops) would add roughly the size of the
-- vectors again (~80 MB at 100k) and, with filters this selective, needs
-- hnsw.iterative_scan to return enough rows. Add one in a later migration
-- only if the filtered set grows until an exact scan no longer fits.
--
-- STORAGE: the free tier holds 500 MB. Measured on live data: a jobs row with
-- its vector inline is 1,622 bytes compact, but after five daily last_seen_at
-- rewrites the table sat at 3,449 bytes a row between vacuums, near 500 MB at
-- the 150,000-row cap. A halfvec(384) is 772 bytes; kept in job_embeddings it
-- is rewritten only on re-embedding.
--
-- Record the apply in supabase/migrations/README.md.

-- ------------------------------------------------------------
-- 1. Extension and columns
-- ------------------------------------------------------------
-- Supabase projects already have the `extensions` schema; the create below
-- only matters on a plain Postgres.
create schema if not exists extensions;
create extension if not exists vector with schema extensions;

alter table public.jobs add column if not exists embedding_key text;

create table if not exists public.job_embeddings (
  job_id uuid primary key references public.jobs(id) on delete cascade,
  embedding extensions.halfvec(384) not null
);

-- Nobody but the service role reads vectors: RLS on with no policy, and no
-- privilege for the browser roles (compare 010).
alter table public.job_embeddings enable row level security;
revoke all on public.job_embeddings from public, anon, authenticated;
grant select, insert, update, delete on public.job_embeddings to service_role;

-- ------------------------------------------------------------
-- 2. match_jobs
-- ------------------------------------------------------------
-- p_params is rpcParams() of matching/scoring.js: sim_low, sim_high, w_skill,
-- w_semantic, w_title, title_same, title_one_level, title_unknown,
-- min_job_skills, candidates, levels (seniority order), unscored_skills,
-- unscored_exempt_families, remote_requires_country.
-- p_filters: { remote_only: bool, countries: text[], posted_within_days: int }.
-- A non-empty filters.countries replaces p_countries.
--
-- Steps (CTEs): prm (the parameters, once) -> eligible (the hard filters)
-- -> cand (the `candidates` nearest by cosine distance) -> scored (the
-- arithmetic of computeMatch) -> hits (match >= p_min_score, with the count
-- before paging) -> the page.
-- Rounding is floor(x + 0.5), the same as the JS mirror (round() on a double
-- rounds halves to even).
create or replace function public.match_jobs(
  p_embedding extensions.halfvec(384),
  p_role_families text[],
  p_seniority text,
  p_skills text[],
  p_countries text[],
  p_remote_ok boolean,
  p_params jsonb,
  p_filters jsonb default '{}',
  p_min_score integer default 50,
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  job_id uuid,
  company_name text,
  ats text,
  title text,
  location_raw text,
  countries text[],
  remote_type text,
  apply_url text,
  posted_at timestamptz,
  seniority text,
  role_families text[],
  match integer,
  skill_score real,
  semantic_score real,
  title_score real,
  cosine real,
  matched_skills text[],
  missing_skills text[],
  location_unknown boolean,
  total_count bigint
)
language sql
stable
set search_path = ''
as $$
  with prm as (
    select
      (p_params->>'sim_low')::float8 as sim_low,
      (p_params->>'sim_high')::float8 as sim_high,
      (p_params->>'w_skill')::float8 as w_skill,
      (p_params->>'w_semantic')::float8 as w_semantic,
      (p_params->>'w_title')::float8 as w_title,
      (p_params->>'title_same')::float8 as title_same,
      (p_params->>'title_one_level')::float8 as title_one,
      (p_params->>'title_unknown')::float8 as title_unknown,
      (p_params->>'min_job_skills')::int as min_job_skills,
      (p_params->>'candidates')::int as candidates,
      array(select jsonb_array_elements_text(p_params->'levels')) as levels,
      array(select jsonb_array_elements_text(p_params->'unscored_skills')) as unscored,
      array(select jsonb_array_elements_text(p_params->'unscored_exempt_families')) as exempt,
      coalesce((p_params->>'remote_requires_country')::boolean, false) as remote_requires_country,
      coalesce((p_filters->>'remote_only')::boolean, false) as remote_only,
      (p_filters->>'posted_within_days')::int as posted_within_days,
      case
        when jsonb_typeof(p_filters->'countries') = 'array'
          and jsonb_array_length(p_filters->'countries') > 0
        then array(select jsonb_array_elements_text(p_filters->'countries'))
        else coalesce(p_countries, '{}'::text[])
      end as countries,
      array_position(array(select jsonb_array_elements_text(p_params->'levels')), p_seniority) as profile_level
  ),
  eligible as (
    select j.id, je.embedding
    from public.jobs j
    join public.job_embeddings je on je.job_id = j.id
    cross join prm
    where j.is_active
      and j.role_families operator(pg_catalog.&&) p_role_families
      and (
        j.seniority is null
        or prm.profile_level is null
        or abs(array_position(prm.levels, j.seniority) - prm.profile_level) <= 1
      )
      and (
        j.countries operator(pg_catalog.&&) prm.countries
        or (
          j.remote_type = 'remote'
          and coalesce(p_remote_ok, false)
          and (
            not prm.remote_requires_country
            or cardinality(j.countries) = 0
            or j.countries operator(pg_catalog.&&) prm.countries
          )
        )
        or (cardinality(j.countries) = 0 and coalesce(j.remote_type, 'unknown') <> 'remote')
      )
      and (not prm.remote_only or j.remote_type = 'remote')
      and (
        prm.posted_within_days is null
        or j.posted_at >= pg_catalog.now() - pg_catalog.make_interval(days => prm.posted_within_days)
      )
  ),
  cand as (
    select e.id, 1 - (e.embedding operator(extensions.<=>) p_embedding) as cosine
    from eligible e
    order by e.embedding operator(extensions.<=>) p_embedding, e.id
    limit (select candidates from prm)
  ),
  scored as (
    select
      j.id, j.title, j.ats, j.location_raw, j.countries, j.remote_type, j.apply_url,
      j.posted_at, j.seniority, j.role_families, j.company_id,
      c.cosine,
      sk.scored, sk.matched, sk.missing,
      s.semantic,
      case
        when cardinality(sk.scored) = 0 or cardinality(sk.scored) < prm.min_job_skills then s.semantic
        else cardinality(sk.matched)::float8 / cardinality(sk.scored)
      end as skill,
      case
        when j.seniority is null or prm.profile_level is null then prm.title_unknown
        when j.seniority = p_seniority then prm.title_same
        when abs(array_position(prm.levels, j.seniority) - prm.profile_level) = 1 then prm.title_one
        else 0::float8
      end as title_s,
      (cardinality(j.countries) = 0 and coalesce(j.remote_type, 'unknown') <> 'remote') as location_unknown
    from cand c
    join public.jobs j on j.id = c.id
    cross join prm
    cross join lateral (
      select greatest(0::float8, least(1::float8, (c.cosine - prm.sim_low) / (prm.sim_high - prm.sim_low))) as semantic
    ) s
    cross join lateral (
      select
        array(
          select u.skill from unnest(j.skills) with ordinality as u(skill, n)
          where j.role_families operator(pg_catalog.&&) prm.exempt or u.skill <> all (prm.unscored)
          order by u.n
        ) as scored,
        array(
          select u.skill from unnest(j.skills) with ordinality as u(skill, n)
          where (j.role_families operator(pg_catalog.&&) prm.exempt or u.skill <> all (prm.unscored))
            and u.skill = any (coalesce(p_skills, '{}'::text[]))
          order by u.n
        ) as matched,
        array(
          select u.skill from unnest(j.skills) with ordinality as u(skill, n)
          where (j.role_families operator(pg_catalog.&&) prm.exempt or u.skill <> all (prm.unscored))
            and u.skill <> all (coalesce(p_skills, '{}'::text[]))
          order by u.n
        ) as missing
    ) sk
  ),
  graded as (
    select sc.*,
      floor(100 * (prm.w_skill * sc.skill + prm.w_semantic * sc.semantic + prm.w_title * sc.title_s) + 0.5)::int as match_i
    from scored sc
    cross join prm
  ),
  hits as (
    select g.*, count(*) over () as total
    from graded g
    where g.match_i >= p_min_score
  )
  select
    h.id,
    co.name,
    h.ats,
    h.title,
    h.location_raw,
    h.countries,
    h.remote_type,
    h.apply_url,
    h.posted_at,
    h.seniority,
    h.role_families,
    h.match_i,
    h.skill::real,
    h.semantic::real,
    h.title_s::real,
    h.cosine::real,
    h.matched,
    h.missing,
    h.location_unknown,
    h.total
  from hits h
  left join public.companies co on co.id = h.company_id
  order by h.match_i desc, h.posted_at desc nulls last, h.id
  limit greatest(p_limit, 0)
  offset greatest(p_offset, 0);
$$;

-- ------------------------------------------------------------
-- 3. collector_set_embeddings
-- ------------------------------------------------------------
-- p_rows: [{ "external_id": text, "embedding": number[384], "key": text }].
-- Upserts job_embeddings and sets jobs.embedding_key for those postings of
-- that company only, in one statement; returns how many postings were
-- updated (an external_id the company does not have is skipped). A vector
-- that is not 384 numbers raises, and nothing is written.
create or replace function public.collector_set_embeddings(
  p_company_id bigint,
  p_rows jsonb
)
returns integer
language sql
set search_path = ''
as $$
  with r as (
    select distinct on (x.external_id) x.external_id, x.embedding, x.key
    from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb))
      as x(external_id text, embedding jsonb, key text)
    order by x.external_id
  ),
  m as (
    select j.id, r.embedding::text::extensions.halfvec(384) as embedding, r.key
    from public.jobs j
    join r on r.external_id = j.external_id
    where j.company_id = p_company_id
  ),
  up as (
    insert into public.job_embeddings (job_id, embedding)
    select m.id, m.embedding from m
    on conflict (job_id) do update set embedding = excluded.embedding
    returning 1
  ),
  k as (
    update public.jobs j
    set embedding_key = m.key
    from m
    where j.id = m.id
    returning 1
  )
  select count(*)::integer from k;
$$;

-- ------------------------------------------------------------
-- 4. collector_cap_cutoff
-- ------------------------------------------------------------
-- The posted_at of the p_max_active-th newest active posting (undated last),
-- or null when there are fewer. A posting older than this is one that
-- collector_cleanup(p_inactive_days, p_max_active) would delete first.
create or replace function public.collector_cap_cutoff(p_max_active integer)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select j.posted_at
  from public.jobs j
  where j.is_active
  order by j.posted_at desc nulls last, j.id
  offset greatest(coalesce(p_max_active, 1), 1) - 1
  limit 1;
$$;

-- ------------------------------------------------------------
-- 5. The service role only
-- ------------------------------------------------------------
revoke all on function public.match_jobs(extensions.halfvec, text[], text, text[], text[], boolean, jsonb, jsonb, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.match_jobs(extensions.halfvec, text[], text, text[], text[], boolean, jsonb, jsonb, integer, integer, integer)
  to service_role;
revoke all on function public.collector_set_embeddings(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.collector_set_embeddings(bigint, jsonb) to service_role;
revoke all on function public.collector_cap_cutoff(integer) from public, anon, authenticated;
grant execute on function public.collector_cap_cutoff(integer) to service_role;

-- PostgREST serves new functions once its schema cache reloads.
notify pgrst, 'reload schema';
