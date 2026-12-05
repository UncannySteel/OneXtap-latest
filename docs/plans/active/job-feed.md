# Plan: resume-matched job feed ("Matched for you")

Owner's spec: `feature_job.pdf` (2026-12-05), sections 1–12. This file records
how that spec lands in *this* repository, the decisions taken where the two
disagree, and the module contracts each phase is built against. Read it before
touching `collector/`, `matching/config/` or migration `010`.

Status: **Phase 1 built and verified locally (2026-12-05); migration 010 not
applied anywhere yet.** Phases 2–5 not started. See "Phase 1 result" below.

---

## Decisions (and where they depart from the spec)

| # | Spec says | Here | Why |
|---|---|---|---|
| D1 | TypeScript on Node 20 "unless the repo clearly prefers otherwise" | Plain JavaScript ESM, `node --test`, Node 22 in CI | The repo has no TypeScript anywhere. Node 20 reached end of life in April 2026, and `npm test` already needs Node 21+. |
| D2 | `/collector` | `collector/` at the repo root | As written. Entry points `collector/run.js` and `collector/add-companies.js`. |
| D3 | `/matching/config/*.yaml` or `.json` | `matching/config/*.json` | As written, JSON (no YAML parser dependency). **Data only.** Not to be confused with `src/matching/`, the existing matcher code. Every file carries a `"version"` field. |
| D4 | Embedding column in the jobs table | Added by the Phase 3 migration, not `010` | Phase 1 is "no embeddings yet". Keeps `010` free of the pgvector dependency and of the `halfvec` vs `vector` question until Phase 3, when production's pgvector version must be checked. |
| D5 | `match_profiles` table | **Not created in Phase 1.** Decision needed before Phase 3 | `CLAUDE.md` rule 8 and `docs/backend-schema.md` §1: no table holds profile data. A derived skills profile keyed to a user is a new destination for profile data, an escalation, and the privacy page currently says a summary is *sent*, not *stored*. See "Open questions". |
| D6 | Edge Functions for everything | Decision needed before Phase 3 | The repo's backend is Express on Vercel (`server/`). Only `embed` *must* be a Supabase Edge Function (gte-small runs there for free). See "Open questions". |
| D7 | Collector logging | `server/logger.js` (`log.child('collector')`) | Rule 11: no `console.*`; the server logger redacts keys and is dependency-free. `add-companies` prints its result table with `process.stdout.write` (slugs and counts only). |
| D8 | Supabase client | `supabaseAdmin` from `server/supabase.js`, after `server/load-env.js` | Same setup as `scripts/backfill-location-parts.mjs`. In CI the env comes from repository secrets; locally from `server/.env`. CI installs `server/`'s dependencies only. |
| D9 | Lever description | `descriptionPlain` + every `lists[]` entry + `additionalPlain` | Live check 2026-12-05: Lever keeps the requirements in `lists[].content`. The existing adapter (`server/jobs/adapters/ats.js`) reads `descriptionPlain` only. |
| D10 | Greenhouse `posted_at` | `first_published`, falling back to `updated_at` | `updated_at` moves on every edit; "posted within 7 days" needs the publish date. Both present in live data. |

The existing job pool (`job_listings`, `server/jobs/`, the Job Matches
workspace, the Vercel cron at `/api/jobs/ingest`) is **not touched**. The new
feed is a separate pipeline into separate tables.

---

## Live-verified ATS fields (2026-12-05)

Probed with the collector's User-Agent from this repo's cloud environment.
Fixtures under `test/fixtures/ats/` are trimmed copies of these responses (a
subset of postings, each posting unmodified).

**Greenhouse** `GET https://boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true`
→ `{ jobs: [...], meta: { total } }`. Posting: `id` (number), `title`,
`absolute_url`, `location.name` (string; several places joined by ` • ` or
`; `), `first_published`, `updated_at` (ISO with offset), `company_name`,
`content` (HTML-**escaped** HTML: `&lt;p&gt;`), `offices[].name`,
`departments[].name`. Unknown slug → **404** `{"status":404,"error":"Job not found"}`.

**Lever** `GET https://api.lever.co/v0/postings/{slug}?mode=json`
→ bare array. Posting: `id` (uuid), `text` (the title), `hostedUrl`,
`applyUrl` (present on 110/110), `categories.{location, allLocations[],
commitment, department, team}`, `createdAt` (epoch **ms**), `workplaceType`
(`hybrid` | `remote` | `onsite` seen; Lever also documents `unspecified`),
`country` (ISO alpha-2), `descriptionPlain`, `lists[].{text, content(HTML)}`,
`additionalPlain`. Unknown slug → **404** `{"ok":false,"error":"Document not found"}`
on both `api.lever.co` and `api.eu.lever.co`.

**Ashby** (Phase 2) `GET https://api.ashbyhq.com/posting-api/job-board/{slug}?includeCompensation=true`
→ `{ jobs, apiVersion }`. Posting: `id`, `title` (may carry a leading space),
`location` (string), `secondaryLocations[].{location, address.postalAddress.addressCountry}`,
`address.postalAddress.{addressLocality, addressRegion, addressCountry}`
(country as a name, or `USA`), `publishedAt`, `isListed`, `isRemote`,
`workplaceType` (`Remote` | `Hybrid` | `OnSite`; can disagree with `isRemote`:
trust `workplaceType`), `jobUrl`, `applyUrl`, `descriptionPlain`,
`descriptionHtml`. Unknown slug → **404** `text/plain` "Not Found".

**SmartRecruiters** (Phase 4) `GET https://api.smartrecruiters.com/v1/companies/{slug}/postings`
→ `{ offset, limit, totalFound, content }`, no key needed. Unknown slug →
**200** with `totalFound: 0`. Board sizes vary hugely (BoschGroup: 5,130
postings, i.e. 5,131 calls at 1 + N): keep very large boards out of the seed
until Phase 4 decides how to bound detail calls.

---

## Phase 1 contracts

### Files

```text
collector/
  run.js              entry: env check, wiring, exit code (GitHub Actions, or `npm run collect`)
  runner.js           one run, everything injected: runCollector({ db, sources, http, ... })
  add-companies.js    entry: CLI, slugs or careers URLs → companies
  http.js             polite JSON client: UA, limits, timeout, retries
  location.js         location text → { countries, remote_type }
  html.js             HTML → plain text (entity decoding, block tags → newlines)
  detect.js           careers URL or bare slug → { ats, slug }
  sources/index.js    SOURCES registry (Phase 1: greenhouse, lever)
  sources/greenhouse.js
  sources/lever.js
  sync.js             per-company diff + writes through an injected db
  db.js               the real db (supabase-js); the only file that imports it
  seed.js             parse companies.seed.csv
  companies.seed.csv  ats,slug,name — ~50 live-validated boards
matching/config/
  locations.json      countries (all ISO 3166-1), aliases, regions, cities, remote words
supabase/migrations/
  010_job_feed.sql    companies, jobs, collector_runs, two service-role functions
.github/workflows/
  collect-jobs.yml    daily 21:30 UTC + workflow_dispatch
test/collector/       *.test.js, plus fakeDb.js (not a test)
test/fixtures/ats/    trimmed live responses
test/supabase/jobFeedMigration.test.js   opt-in: needs ONEXTAP_PG_URL
```

### `collector/http.js`

```js
export const USER_AGENT = 'OneXTapJobCollector/1.0 (+https://www.onextap.com/contact/)';
export function createHttpClient({
  fetch = globalThis.fetch, sleep, now = Date.now,
  timeoutMs = 20_000, maxRetries = 3, backoffMs = [1000, 4000, 16000],
  perHost = 2, total = 8, maxRetryAfterMs = 60_000,
} = {}) → { getJson(url), stats() }
```

`getJson(url)` never throws and resolves to
`{ ok: true, status, data, attempts }` or `{ ok: false, status, reason, attempts }`,
`reason` ∈ `not_found` (404) · `http` (other 4xx) · `rate_limited` (429 after
retries) · `server` (5xx after retries) · `timeout` · `network` · `parse`
(2xx, body not JSON).

- Headers: `User-Agent: USER_AGENT`, `Accept: application/json`.
- At most `perHost` requests in flight per hostname and `total` overall. A
  slot is held for one attempt (request + body read) and released before any
  backoff sleep.
- 429, 5xx, timeouts and transport errors are retried up to `maxRetries`
  times, sleeping `backoffMs[attempt]`; a `Retry-After` header (seconds or an
  HTTP date) replaces that wait, capped at `maxRetryAfterMs`.
- 404 is never retried, and a URL that answered 404 answers `not_found` again
  for the rest of the client's life without a request.
- Other 4xx: no retry. 2xx with an unparseable body: `parse`, no retry.
- `stats()` → `{ requests, retries, notFound, byHost: { [host]: requests } }`.

### `collector/location.js` + `matching/config/locations.json`

```js
export function loadLocationConfig(path?) → config   // fs read + validate, cached
export function normalizeWorkplace(value) → 'remote'|'hybrid'|'onsite'|null
export function parseLocation({ text, title, countryHints = [], workplace = null }, config?)
  → { countries: string[], remote_type: 'remote'|'hybrid'|'onsite'|'unknown' }
```

- `countries`: unique, sorted, uppercase ISO 3166-1 alpha-2. `countryHints`
  (an ATS's own country codes) are merged in after validation against the
  dictionary.
- `remote_type`: `workplace` when given; else a remote word in the location
  or a *delimited* remote marker in the title (`(Remote)`, `- Remote`,
  `[Remote]`; never "Remote Sensing Engineer") → `remote`; else a hybrid
  word → `hybrid`; else at least one country → `onsite`; else `unknown`.
  Remote beats hybrid when both appear.
- Nothing recognisable → `{ countries: [], remote_type: 'unknown' }` (spec §6).
- Major cities for at least US, UK, India, Canada, Germany, Netherlands,
  France, Ireland, Singapore and Australia; every country name; US states and
  Canadian provinces (codes and names); Indian states; Australian states.

### `collector/sources/*.js`

```js
export const greenhouse = {
  ats: 'greenhouse',
  hosts: ['boards-api.greenhouse.io'],
  async fetchBoard(http, slug) → { ok: true, postings, companyName? } | { ok: false, reason, status },
  normalize(posting, { slug }) → CommonJob | null,
};
// CommonJob = { external_id, title, description_text, location_raw,
//               countries, remote_type, apply_url, posted_at }
```

- `fetchBoard` never throws. A 2xx whose envelope is the wrong shape is
  `{ ok: false, reason: 'parse' }`. Lever retries `api.eu.lever.co` when
  `api.lever.co` answers `not_found`.
- `normalize` returns `null` for a posting with no id, no title or no http(s)
  apply URL. `external_id` is a string. `title` trimmed, ≤ 300 chars.
  `location_raw` ≤ 500 chars or `null`. `apply_url`: Greenhouse
  `absolute_url`; Lever `applyUrl`, else `hostedUrl`. `posted_at`: ISO string
  or `null`. `description_text` stays in memory (never stored).

### `collector/sync.js`

```js
export function contentHash({ title, description_text, location_raw }) → sha256 hex
export async function syncCompany({ db, company, source, result, runIso, log })
  → { status: 'ok'|'failed', reason?, jobsNew, jobsUpdated, jobsUnchanged,
      jobsDeactivated, changed: [{ external_id, content_hash }] }
```

- Failed fetch → `db.markCompanyFailure(...)`: `consecutive_failures + 1`,
  `is_active = false` at 5, `last_checked_at`. **No job is read or written.**
- Successful fetch → normalize, drop nulls, de-duplicate by `external_id`
  (first wins: Postgres rejects an upsert that hits one row twice), read the
  company's existing jobs, classify each posting new / changed (hash differs)
  / unchanged, upsert all of them with `is_active = true` and
  `last_seen_at = runIso`, then deactivate the previously active jobs that are
  absent. Deactivation runs **only if every upsert chunk succeeded.** Then
  `db.markCompanySuccess(...)`: failures reset to 0, `last_checked_at`,
  `last_job_count`, and `name` when the company has none.
- `changed` is what Phase 3 embeds (new + changed only).

### `collector/db.js` (real) and `test/collector/fakeDb.js` (in-memory)

Same interface; every method throws on a database error.

```js
startRun() → id
finishRun(id, { companies_ok, companies_failed, jobs_new, jobs_updated,
                jobs_deactivated, jobs_deleted, embeddings_generated, notes })
seedCompanies(rows) → insertedCount          // on conflict (ats, slug) do nothing
listCompanies({ ats }) → [{ id, ats, slug, name, consecutive_failures, last_checked_at }]
                                             // is_active only, oldest last_checked_at first
listCompanyJobs(companyId) → [{ external_id, content_hash, is_active }]   // paged, all rows
upsertJobs(rows)                             // chunks of 500, conflict (company_id, external_id)
deactivateJobs(companyId, externalIds) → count   // chunks of 100
markCompanySuccess(companyId, { checkedAt, jobCount, name })
markCompanyFailure(companyId, { checkedAt, failures, deactivate })
upsertCompany({ ats, slug, name, source })   // add-companies: reactivates, resets failures
cleanup({ inactiveDays, maxActive }) → { deletedInactive, deletedOverCap }   // rpc
databaseSizeBytes() → number                 // rpc
```

### `collector/run.js` and `collector/runner.js`

`run.js` does step 1 and the wiring; `runner.js` exports
`runCollector({ db, sources, http, seedRows, log, now, budgetMs, maxActive,
concurrency })` → `{ exitCode, stats }` and does steps 2–5, so tests drive a
whole run with fakes.

1. Require `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`; exit 1 with a
   plain message if either is missing (checked *before* importing `db.js`).
2. `startRun`, `seedCompanies(companies.seed.csv)`,
   `listCompanies({ ats: Object.keys(SOURCES) })`, interleaved by ATS.
3. Up to 8 companies in flight (the HTTP client enforces the per-host 2).
   Stop taking new companies after `COLLECTOR_BUDGET_MINUTES` (default 40).
4. `cleanup({ inactiveDays: 7, maxActive: MAX_ACTIVE_JOBS ?? 150000 })`,
   `databaseSizeBytes()`; notes carry the size in MB, a warning above 400 MB,
   HTTP request and retry counts, companies left for the next run.
5. `finishRun`. Exit 1 when no company succeeded and at least one failed
   (an outage, not a quiet day), or on a run-level database error.

### `collector/add-companies.js`

`node collector/add-companies.js [--dry-run] <slug-or-url>...` → `detect.js`
resolves each input (careers URL patterns for all four ATSs; a bare slug is
probed against every source in `SOURCES`). A board counts only if it returns
at least one posting. Valid boards are upserted with `source = 'manual'`.
An ATS without a source yet is reported, not inserted. Exit 1 if any input
failed. `--dry-run` needs no database.

### Migration `010_job_feed.sql`

Spec §4 tables minus `embedding` (D4) and minus `match_profiles` (D5). RLS on
all three; `companies` and `jobs` readable by `authenticated` only;
`collector_runs` no policy; writes revoked from `anon` and `authenticated`.
Functions `collector_cleanup(p_inactive_days int, p_max_active int)` and
`collector_db_size_bytes()`, executable by `service_role` only. Idempotent,
re-runnable, touches no existing object.

---

## Phase 1 result (2026-12-05)

Verified against a local Supabase Postgres 15 (`supabase/postgres:15.8.1.085`)
behind PostgREST v12, with the real collector fetching the live boards:

- Run 1: 50 seed boards inserted, 30 Greenhouse and Lever boards fetched,
  5,813 jobs written in 6 s with 30 requests. Run 2: 0 seeded, all 5,813
  unchanged; ids and `first_seen_at` kept, `last_seen_at` bumped.
- A posting gone from a board is deactivated. A board that answers 404 keeps
  its jobs active and counts one failure; the fifth failure parks it.
  Inactive jobs older than 7 days are purged, newer ones kept.
- `MAX_ACTIVE_JOBS=5000` trims to exactly 5,000, keeping the newest
  `posted_at`. More than 1,000 rows for one company page correctly.
- anon reaches none of the three tables; `authenticated` can only select
  `companies` and `jobs`; writes and both functions are `service_role` only.
- Source audit, all 30 boards: 0 postings rejected, 17 of 5,813 without a
  country, 1 empty description (the posting itself is blank).

Carried into later phases:

- **Phase 3, embedding:** embed *after* cleanup, choosing rows by "no
  embedding or hash changed" from the table, not from the run's `changed`
  list. Once the cap is reached, the trimmed postings come back as new on
  every run and are trimmed again, so embedding from `changed` would pay for
  rows that are about to be deleted.
- Every run rewrites `last_seen_at` on every active row, so the table carries
  dead tuples between autovacuums (3.6 MB for 5.8k rows here). Watch
  `db_size_mb` in `collector_runs.notes` as the board list grows.
- **Phase 2, Ashby:** `isRemote` and `workplaceType` can disagree;
  `workplaceType` wins, as Lever's does.
- **Phase 4, SmartRecruiters:** one list call plus one call per posting for
  the description; bound it per board.
- **Phase 3, acceptance:** the SDET fixture needs QA-heavy boards in the seed.

## Open questions for the owner (before Phase 3)

1. **Where the match profile lives (D5).** (a) As the spec says: a
   `match_profiles` row per user in Supabase. That changes rule 8 and the
   privacy page. (b) Nothing stored: the client sends the parsed resume data
   with each request; the server derives the profile and `match_jobs` takes
   it as parameters; the embedding is cached on the device beside the
   profile. Same matching, rule 8 intact.
2. **Edge Functions or Express (D6).** `embed` has to be an Edge Function.
   `update-match-profile`, `match-jobs` and `job-detail` could be Express
   routes like every other route (`requireAuth`, the logger, request ids, the
   route snapshot test), calling `embed` server to server.
3. **"Why this match?"** reuses `POST /api/jobs/explain` and its credit rule.
   That route takes a job from `job_listings`; it will need to accept a feed job.
