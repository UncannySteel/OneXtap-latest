# Migration ledger

There is no migration tool and no migration history table. Files here are pasted
by hand into the Supabase SQL Editor, so **this file is the only record of what
has actually been applied where.** Update it in the same commit as the apply.

Risk S3 in `docs/backend-schema.md` is exactly this gap. It has already cost one
outage (see "Known incident") and one misdiagnosis (see "Ledger drift") — in
opposite directions, from the same missing habit.

## Status

Verified against the production project by a read-only PostgREST probe on
2026-09-19 (a table that answers `PGRST205` does not exist; a column that
answers `42703` does not exist; check constraints read with
`select pg_get_constraintdef(oid) from pg_constraint where conrelid =
'public.job_listings'::regclass and contype = 'c'`).

| Migration | Creates | Production | Notes |
|---|---|---|---|
| `supabase/schema.sql` (batch 1: `profiles`, `credit_transactions`, `handle_new_user`, `handle_updated_at`) | 2 tables, 2 functions, 3 triggers | **applied** — predates this ledger | Never re-run it. See "Never re-run schema.sql". |
| `supabase/schema.sql` (batch 2 block, lines 109+) | duplicates `001` | **not applied** | Only reached on a fresh project. |
| `001_job_listings.sql` | `job_listings`, `job_ingest_state` | **applied 2026-09-17** | |
| `002_rank_cache.sql` | `rank_cache`, `rank_rate_limit` | **applied 2026-09-17** | |
| `003_ats_source.sql` | nothing — widens `job_listings_source_check` | **applied 2026-09-17** | First attempt that day failed `42P01` because `001` had not run; applied after it. |
| `004_location_parts.sql` | 3 columns + 3 indexes on `job_listings` | **applied 2026-09-19** | Additive and re-runnable. Applied without being recorded; found by probe on 2026-09-19 — see "Ledger drift". The columns were null on every row until the 2026-09-19 ingest and the `scripts/backfill-location-parts.mjs` repair; 1052 of 3,923 rows carry a country now, and `/api/jobs/locations` answers. Adzuna's pre-004 rows stay null until its cursor re-walks them — the backfill deliberately will not guess them from the display string. |
| `005_keyless_sources.sql` | nothing — widens `job_listings_source_check` | **applied 2026-09-19** | Additive and re-runnable. Applied without being recorded; confirmed 2026-09-19 by `pg_get_constraintdef`, which returns all nine source values. Not the reason the four keyless sources hold 0 rows — ingest has not run since they were registered. |
| `006_generation_rate_limit.sql` | `generation_rate_limit` | **applied 2026-11-03** (written 2026-10-06, on `merge/web-dashboard`) | Additive and re-runnable. Apply before or with the deploy that brings `server/generateLimit.js`. Until then the generate route works without its hourly ceiling and logs "generation limit unavailable" once per instance (it fails open). Not in `schema.sql`: a fresh project runs it after `002`. |
| `007_generation_charges.sql` | `generation_allowances`, `spend_generation()`, `undo_generation()` | **applied 2026-11-03** (written 2026-10-17, batch B2) | Additive and re-runnable. **Apply before the deploy that brings server-side charging**: without it `POST /api/answer-vault/generate` and `POST /api/jobs/explain` fail closed (503, and an error log naming this file), so nothing is generated, free or paid. Needs `schema.sql`'s `profiles` and `credit_transactions`. The same statements end `schema.sql`, so a fresh project gets them there. |
| `008_no_browser_profile_writes.sql` | nothing — drops the "Users can update own profile" policy, revokes browser writes on `profiles` and `credit_transactions` | **applied 2026-11-03** | Re-runnable; touches no row. Found 2026-10-17 (batch B2): the policy let a signed-in user update their own `credits` and `is_premium` through the REST API. Its statements were run in the SQL Editor before this file existed; verified the same day: `authenticated` has no UPDATE on `profiles` or its `credits` column and no INSERT on `credit_transactions`. `schema.sql` carries the same statements. |
| `009_dodo_billing_columns.sql` | 2 columns (`dodo_customer_id`, `dodo_subscription_id`) + 1 index on `profiles` | **applied 2026-11-03** | Additive and re-runnable. Found 2026-11-03, before the deploy: production was bootstrapped from a script older than this repo that named the billing columns `stripe_customer_id` and `stripe_subscription_id`, while every version of `schema.sql` and the server uses the Dodo names, so the webhook, Premium activation and Manage subscription could not record anything (42703). Production had 8 accounts, none Premium. The `stripe_*` columns stay, unused. Verified the same day: `information_schema.columns` lists both Dodo columns as `text`. |
| `010_job_feed.sql` | `companies`, `jobs`, `collector_runs`, `collector_cleanup()`, `collector_db_size_bytes()` | **not needed** (written 2026-12-05; the feature was replaced on 2026-12-22 before it shipped) | Additive and re-runnable; touches no existing table. Needs nothing from `001`–`009`. Apply before the first run of `.github/workflows/collect-jobs.yml`, which fails on its first query without it. Verified on a local `supabase/postgres:15.8.1.085` container by `test/supabase/jobFeedMigration.test.js` (applies it twice; checks RLS, the browser roles' denied writes and the two functions' grants). Plan: `docs/plans/completed/job-feed.md`. |
| `011_job_feed_matching.sql` | `vector` extension (schema `extensions`), `job_embeddings` (`halfvec(384)` per job, service role only), `jobs.embedding_key`, `match_jobs()`, `collector_set_embeddings()`, `collector_cap_cutoff()` | **not needed** (written 2026-12-06; replaced with 010) | Needs `010` and pgvector 0.7 or later (`halfvec`): check `select extversion from pg_extension where extname = 'vector'` (or `pg_available_extensions` if it is not installed yet). Additive and re-runnable; the three functions are `service_role` only. No vector index on purpose (the header says why). Verified on a local `supabase/postgres:15.8.1.085` container by `test/supabase/jobFeedMatching.test.js` (applies it twice; checks grants, every `match_jobs` filter, and that the SQL score equals `matching/scoring.js`). Apply before deploying the `embed` function's callers: the collector's embedding step and `/api/feed/*` fail without it. |

`006` and `007` were applied to production on 2026-11-03, in that order, before
the deploy that brings them, and verified the same day with the release guide's
read-only queries (`docs/release-guide.md`, step 2): before applying, the probe
found `profiles`, `credit_transactions` and `handle_updated_at()` and none of
the four new objects; after, `generation_rate_limit` and
`generation_allowances` both have RLS on and no policies, the rate-limit table
has its `updated_at` trigger, `generation_allowances` is empty, and
`spend_generation()` and `undo_generation()` are executable by `service_role`
only (not `anon`, not `authenticated`).

## Dev project

A second, separate project for local testing, created 2026-10-10. Its URL and
keys live only in the local `.env` and `server/.env`; like production, no
tracked file names it.

| Migration | Dev project | Notes |
|---|---|---|
| `supabase/schema.sql` (whole file) | **applied 2026-10-10** | Fresh project, so batch 2 ran too. That block already carries what `001`, `003`, `004` and `005` add; do not run those here. |
| `002_rank_cache.sql` | **applied 2026-10-10** | |
| `006_generation_rate_limit.sql` | **applied 2026-10-10** | |
| `007_generation_charges.sql` | **applied 2026-10-20** | Written 2026-10-17 (B2). The 2026-10-10 `schema.sql` run predates its block in `schema.sql`, so this file ran here, whole, by the owner in the SQL Editor (batch B5, with B4's checks). Verified the same day by a read-only probe through the service client: `generation_allowances` answers, the service role's OpenAPI lists `spend_generation` and `undo_generation`, and the anon key reads no `generation_allowances` rows. |
| `008_no_browser_profile_writes.sql` | **applied 2026-10-17** | Its three statements, run in the SQL Editor before this file existed (the project had no profile rows). Verified the same day: only "Users can view own profile" left on `profiles`; `anon` and `authenticated` have no INSERT, UPDATE or DELETE on `profiles` or `credit_transactions`; a simulated signed-in write fails `42501`; `service_role` is untouched. |
| `009_dodo_billing_columns.sql` | **not needed** | The 2026-10-10 `schema.sql` run already created both columns and the index; the file would do nothing here. |
| `010_job_feed.sql` | **applied 2026-12-10** | Not in `schema.sql`: a fresh project runs it after `schema.sql`, like `002` and `006`. Run by the owner in the SQL Editor. Verified the same day by a read-only PostgREST probe: `companies`, `jobs` and `collector_runs` answer 200. |
| `011_job_feed_matching.sql` | **applied 2026-12-10** | Not in `schema.sql`: a fresh project runs it after `010`. Run by the owner in the SQL Editor, after 010. Verified the same day: `job_embeddings` answers 200. The `embed` function was deployed here the same day (`--no-verify-jwt`) and returns 384-d vectors. |

Verified the same day by a read-only PostgREST probe: all seven tables answer
(`profiles`, `credit_transactions`, `job_listings`, `job_ingest_state`,
`rank_cache`, `rank_rate_limit`, `generation_rate_limit`), and `job_listings`
has `004`'s location columns. The `on_auth_user_created` trigger is not
visible to PostgREST; the first sign-up shows it, by getting a `profiles` row.

## Ledger drift — 2026-09-19

`004` and `005` were both applied to production and neither was recorded here.
The ledger claimed **NOT APPLIED** for both while the columns and the widened
constraint were already live.

Found while diagnosing four job sources showing 0 rows. The stale `005` row was
an attractive and wrong explanation for that symptom — the constraint was fine,
and the real cause was that ingest had not run since the adapters were
registered (last run 12:57:48 UTC; the commit registering them landed 12:58:54
UTC). A ledger that is wrong in the *optimistic* direction costs an outage;
wrong in the *pessimistic* direction, as here, it costs a misdiagnosis and a
pointless re-apply. Both are failures of the same discipline.

This is the second time this file's premise has been violated — see "Known
incident" below for the first. The rule is unchanged and is the whole point of
the file: **update the row in the same commit as the apply.** When that has not
happened, probe rather than trust:

```sql
-- what the source constraint actually allows
select pg_get_constraintdef(oid) from pg_constraint
where conrelid = 'public.job_listings'::regclass and contype = 'c';
```

```bash
# does a column exist? a missing one answers 42703, not null
curl -s -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
  "$SUPABASE_URL/rest/v1/job_listings?select=location_city&limit=1"
```


## Apply order

`001` → `002` → `003`. Order is not optional:

- `003` is pure `ALTER TABLE public.job_listings`. It creates nothing and fails
  with `42P01` if `001` has not run.
- `003` must come after ingest is possible, or every `'ats'` row is rejected by
  the check constraint at insert time.
- `001` and `002` both end in a trigger calling `public.handle_updated_at()`,
  which is defined **only** in `schema.sql`. On a project that never ran
  `schema.sql`, that last statement rolls the whole file back — including the
  `create table` that appeared to succeed.

## The "destructive operations" warning is a false positive here

The SQL Editor warns on the literal `drop` / `alter` keywords, not on what the
statements do. In `001` and `002`, every `drop ... if exists` targets a table
created earlier **in the same script**, and every `alter table` is
`enable row level security` on one of those new tables. Neither file touches
`profiles`, `credit_transactions`, `auth.users`, or any existing row.

## Never re-run schema.sql

Two independent reasons:

1. It drops and recreates `on_auth_user_created` on `auth.users`, so sign-ups
   during that window get no profile row.
2. Until 2026-09-17 its three profile/credit `create policy` statements were
   unguarded, so a re-run aborted at the first one with
   `42710 policy already exists` — and because the SQL Editor runs a pasted
   script as one transaction, **the entire batch rolled back**, including the
   `job_listings` block at the end of the file. Those three are now guarded with
   `drop policy if exists`, but reason 1 still stands.

Use the numbered migrations against an existing project. `schema.sql` is for
bootstrapping a fresh one.

## Known incident — 2026-09-17

The Ranked jobs page failed with
`Could not find the table 'public.job_listings' in the schema cache`
(PostgREST `PGRST205`), and `/api/jobs/meta` reported `degraded: true`.

Cause: `001` and `002` were never applied. `003` was run alone and failed with
`42P01`. The application code and environment were correct throughout — both
`.env` files point at the same project and the service-role key works.

What made it hard to see: `003`'s own header asserts *"001 IS NOT EDITED. It has
already been applied by hand"*, which was false for this project. There was no
ledger to check that claim against. That is why this file exists.
