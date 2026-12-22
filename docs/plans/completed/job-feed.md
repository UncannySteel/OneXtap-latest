# Plan: resume-matched job feed ("Matched for you")

> **Superseded on 2026-12-22, before it shipped.** Job Matches now reads a static
> index built by a separate repo and matches in the browser: `docs/job-index.md`.
> The code this plan describes is in git history (up to `129f87e`).

Owner's spec: `feature_job.pdf` (2026-12-05), sections 1–12. This file records
how that spec lands in *this* repository, the decisions taken where the two
disagree, and the module contracts each phase is built against. Read it before
touching `collector/`, `matching/config/` or migration `010`.

Status: **Phases 1–4 built and verified locally (2026-12-06); migrations 010
and 011 not applied anywhere and the `embed` function not deployed.** Phase 5
(optional) not started. See the "Phase N result" sections.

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
- **Phase 2, Ashby:** `isRemote` and `workplaceType` can disagree (settled
  in "Phase 2 contracts").
- **Phase 4, SmartRecruiters:** one list call plus one call per posting for
  the description; bound it per board.
- **Phase 3, acceptance:** the SDET fixture needs QA-heavy boards in the seed.

## Owner decisions (2026-12-05)

1. **Match profile (D5): stateless, unless measurement says otherwise.** The
   client derives nothing itself: `update-match-profile` derives skills,
   families, seniority and the embedding from the parsed resume and *returns*
   them without storing anything; the client caches that profile on the
   device beside the resume and sends it with each `match-jobs` request
   (about 5 KB: a 384-float embedding plus ids). Resume text is embedded once
   per resume change, not per search. Phase 3 measures payload and latency;
   if sending the profile turns out heavier or slower than reading a stored
   row, fall back to a `match_profiles` table, but only if it fits the free
   tier. The owner will update the privacy policy in that case. Rule 8 stays
   as it is for the stateless design.
   Still to flag at Phase 3: resume text reaching the `embed` Edge Function is
   a new (transient) destination, and the privacy page must say so before
   it ships.
2. **Edge vs Express (D6):** `embed` is a Supabase Edge Function (service
   role only). `update-match-profile`, `match-jobs` and `job-detail` are
   Express routes under `/api/`.
3. **"Why this match?"** reuses `POST /api/jobs/explain`, extended to accept
   a feed job.

---

## Phase 2 contracts: extraction and Ashby

### Layout

```
matching/
  config/skills.json          skills: id, label, category, synonyms (D3, data)
  config/role_families.json   11 families: title rules, implies, generic-title fallback
  config/seniority.json       levels, title rules, role nouns, years ladder
  skills.js                   compileSkills(config) / extractSkills(text, compiled)
  roles.js                    compileRoles(config, skills) / roleFamilies({ title, skills }, compiled)
  seniority.js                compileSeniority(config) / seniorityFromTitle / jobSeniority / resumeSeniority
  index.js                    loadMatchingConfig(dir?) (node:fs) + createExtractor(config)
collector/sources/ashby.js    the Ashby source
```

`skills.js`, `roles.js` and `seniority.js` import nothing (no `node:`
builtins, no packages), so a later phase can bundle them for the website.
Only `index.js` reads files. `collector/` and, from Phase 3, `server/` import
`matching/index.js`; nothing under `matching/` imports from `collector/`,
`server/` or `src/`.

The feed has its own dictionaries; `src/matching/lexicon.js` (the existing
fit/rank feature's vocabulary) is untouched. Its vocabulary seeded
`skills.json` so the two agree on names, but they are separate files with
separate owners: the spec asks for editable JSON with synonyms.

### `createExtractor(config)`

```js
const x = createExtractor(loadMatchingConfig());
x.extractJob({ title, description_text, company: { name, slug } })
  → { skills: string[], role_families: string[], seniority: string | null }
x.extractResume({ titles: string[] /* most recent first */, years: number | null, text })
  → { skills, role_families, seniority }
x.version → `${skills.version}.${role_families.version}.${seniority.version}`
```

Never throws on odd input (non-strings give empty results). `loadMatchingConfig`
and the `compile*` functions *do* throw, with the file and the reason, on a
malformed config: duplicate ids, a hint naming an unknown skill, an unknown
level, `implies` naming an unknown family.

### Skills

- A synonym matches case-insensitively at word boundaries: not preceded by
  `[A-Za-z0-9_]`, not followed by `[A-Za-z0-9_+#]`. So "Java" never matches
  inside "JavaScript", ".NET" does not match inside "ASP.NET" (that is its
  own synonym), and "C++"/"C#" end cleanly. A space inside a synonym matches
  any run of whitespace or hyphens ("react native" ≈ "React-Native").
- `exact`: case-sensitive forms for words that are also English ("React",
  "Swift", "Spark", "Rails").
- `context`: case-sensitive one-letter-ish tokens ("Go", "R", "C") that count
  only in programming context: (1) in a list next to a language skill
  ("Java, Go or Rust", "Python/R"), or (2) followed by a context word ("Go
  developer", "Go services"), or (3) after "in", "with", "using", "written
  in" ... ("experience with Go"). The token must not be glued to
  `[A-Za-z0-9_+#&-]` on its right, so "Go-to-market", "R&D", "C-level" never
  count. The plain English "go" never counts.
- Leftmost-longest: overlapping matches are not double-counted ("React
  Native" is `react_native`, not also `react`). A synonym listed under two
  skills ("c/c++") yields both.
- Result: unique ids, most frequent first, then first position.
- A company's own name is not a skill of its postings: `extractJob` blanks
  the company's name (also without "Inc.", "Ltd" ...) and slug in the text
  before extracting (every Datadog posting says "Datadog"; requiring it would
  mark every candidate down). Only the name goes: an Okta posting that asks
  for SSO still gets `iam`, a GitLab posting that asks for Git still gets
  `git`. (The first version dropped the whole skill and lost exactly those.)
- Budget: ≤ 1 ms per posting on average over the live fixtures.

### Role families

Title only, normalized (lowercase, accents removed, `- – — _ / | , : ; ( ) [ ]`
→ space). Each family has `title_include` and `title_exclude` phrases
(word-bounded); a family is assigned when an include matches and no exclude
does. `implies` adds families (fullstack → backend, frontend), so a backend
profile also sees full-stack jobs. If no family matched and the title is a
generic engineering title (`generic_titles`, none of `generic_exclude`),
families come from the posting's skills (`skill_hints`, at least
`min_hint_skills` hits, at most `max_hint_families`), else `generic_default`.
Non-engineering titles get no family and are never matched (spec §7 step 1).

### Seniority

Levels (fixed by `jobs_seniority_check`): intern, junior, mid, senior, staff,
principal, manager. Role nouns ("product manager", "program manager", ...)
are removed from the title first so they do not read as the manager level.
Then rules in order: intern → manager → principal → staff (staff, lead) →
senior (senior, sr) → level suffix after a role noun ("Engineer II", "SDE-2",
"SDE 3") → junior (junior, jr, associate, graduate, new grad, ...).
`jobSeniority(title)` falls back to `default` (`"mid"`, spec §6; set it to
`null` to treat no-signal titles as unknown). `resumeSeniority` uses the
most recent title, then the years ladder (0–1 junior, 2–4 mid, 5–8 senior,
9+ staff), then `default`.

### Ashby source

`GET https://api.ashbyhq.com/posting-api/job-board/{slug}` (without
`includeCompensation`: pay is out of scope in v1 and is a third of the
payload). Envelope `{ jobs: [...] }`; an unknown slug is 404 → `not_found`.

- Skip `isListed === false`.
- `title` trimmed (121 of 1,529 live titles start with a space).
- `apply_url`: `applyUrl`, else `jobUrl`.
- `location_raw`: `location` plus every `secondaryLocations[].location`,
  unique, joined with ` • `.
- Countries: `addressCountry` is a *name* ("USA", "United States"), and
  `parseLocation` takes only ISO codes as hints, so the address countries are
  appended to the text parsed (not to `location_raw`).
- `remote_type`: `isRemote` is ignored (live: true on 592 Hybrid postings).
  Remote when `workplaceType` is Remote or any listed location says remote
  ("Remote (Canada)"); else `workplaceType`; else the text.
- `posted_at`: `publishedAt`. Description: `descriptionPlain` (tidied), else
  `descriptionHtml`.

### Collector wiring

`runCollector({ ..., extract })` passes `extract` to `syncCompany`, which calls
`extract(job, company)` for each normalized posting and adds
`role_families`, `seniority` and `skills` to every upserted row (every row,
every run, so a dictionary edit applies on the next run). A throw from
`extract` gives empty values for that posting, never a failed board. Without
`extract`: `[]`, `null`, `[]`.

## Phase 2 result (2026-12-05)

Verified against the same local Supabase stack, with live boards:

- Two runs over 42 boards (Greenhouse 18, Lever 12, Ashby 12): 7,342 jobs in
  9 s, then all 7,342 unchanged. Skills on 6,920; at least one role family on
  2,907 (the rest are sales, recruiting, finance and other non-engineering
  titles, which get none by design); seniority on all (spec default `mid`).
  `role_families && array['sdet_qa']` uses `idx_jobs_role_families`, ~1 ms.
- Extraction costs 0.25 ms per posting (budget 1 ms). 261 skills in 14
  categories, 11 families, 7 levels.
- Ashby: 1,529 postings, 0 rejected, all apply URLs on `jobs.ashbyhq.com`;
  98 without a country, all region-only ("Remote, EMEA", "APJ").
- Precision spot checks on live text: "Go" (20 of 20 the language), "R",
  "C", "Swift", "React", "Spark", "Rails", "Helm", "Excel", "fine-tuning",
  "transformers".

Controller changes after review (all in `matching/`):

- Generic titles ("Senior Software Engineer") take families from the
  posting's skills. The hints for `devops_sre` included AWS, GCP, Azure,
  CI/CD, Linux and observability, which nearly every posting names, so most
  generic titles also became DevOps (709). Hints are now distinctive tools
  only (Kubernetes, Terraform, Prometheus ...): 385. Same for
  `data_engineering` (SQL, Python, Kafka removed): 222 → 178.
- A family match vetoed by an exclude no longer blocks the generic rule
  ("Software Engineer, Security, Privacy"); `generic_exclude` alone keeps
  "Quality Control Engineer" out. "privacy" left the security excludes and
  "marketing" the generic excludes.
- "on-call" is a duty, not a skill: removed from `site_reliability` (it was
  on 512 postings).
- The company rule blanks the company's name in the text instead of dropping
  the skill that lists it (see "Skills" above).

Carried into Phase 3:

- **Scoring dilution.** Engineering postings carry a median of 11 skills,
  some generic (`code_review`, `technical_leadership`, `product_roadmap`).
  `skill_score` divides by all of them, so consider weighting by category
  or scoring only the categories that matter for the job's families.
- **SDET acceptance.** The seed has 49 `sdet_qa` postings; the spec's test
  needs 20 at ≥ 50%. Add QA-heavy boards to the seed before calibrating.
- **Re-embedding.** The embedding text includes extracted seniority and
  skills, which change when a dictionary changes but the content hash does
  not. Store the extractor `version` with each embedding and re-embed rows
  whose version differs.

---

## Phase 3 contracts: embeddings and matching

Facts this rests on (checked 2026-12-06):

- Supabase docs: `new Supabase.ai.Session('gte-small')`, `session.run(text,
  { mean_pool: true, normalize: true })` → 384 numbers, one text per call,
  input cut at 512 tokens. Edge Function limits: 2 s CPU per worker, 150 s
  wall clock (free), 256 MB. JavaScript entrypoints are allowed. A function
  called server to server turns `verify_jwt` off and checks the key itself.
  The runtime exposes `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_SECRET_KEYS`.
- Local `supabase/edge-runtime:v1.69.6`: 16 texts of 1,800 characters take
  ~3.1 s wall. Whether hosted inference counts toward the 2 s CPU limit is not
  documented, so the client halves a batch that answers 546.
- transformers.js `Supabase/gte-small` in fp32 gives the same vectors as the
  edge runtime (cosine 1.00000 on 16 live postings); q8 does not (0.9985).
- pgvector 0.8.0 locally; `halfvec(384)` halves storage (768 B a row).

### Decision D11: stateless profile, confirmed

`update-match-profile` derives and returns the profile; nothing is stored.
The profile is ~4 KB (384 numbers rounded to 5 decimals, plus ids), sent with
each `match-jobs` request: no table, no extra read, rule 8 unchanged. Resume
text is embedded once per resume change. The server re-normalizes a profile
embedding it receives; a forged one only changes the sender's own results.

### Files

```
supabase/migrations/011_job_feed_matching.sql   vector extension, job_embeddings, jobs.embedding_key,
                                                match_jobs, collector_set_embeddings, collector_cap_cutoff
supabase/functions/embed/index.ts               Deno entry: the gte-small session + Deno.serve
supabase/functions/embed/handler.js             auth, validation, batching; testable in Node
supabase/functions/README.md                    deploy and secrets
matching/config/scoring.json                    weights, SIM_LOW/HIGH, unscored skills (controller wrote it)
matching/config/embedding.json                  embedding input layout and model id (controller wrote it)
matching/scoring.js                             pure: compileScoring, rpcParams, computeMatch (JS mirror of the SQL)
matching/embedText.js                           pure: jobEmbeddingText, resumeEmbeddingText
matching/index.js                               + scoring, embedding, labels, embedding texts and key
server/lib/embedClient.js                       POST to the embed function: batches, retries, 546 halving
server/lib/feedProfile.js                       resume → profile, profile validation
server/lib/jobDetail.js                         live posting from the ATS, 1 h cache
server/lib/sanitizeJobHtml.js                   allowlist re-emitter
server/routes/feed.js                           the three routes
collector/sources/*.js                          + fetchPosting(http, slug, externalId), postingHtml(posting)
collector/{db,sync,runner,run}.js               embedding inside the run, cap cutoff
scripts/calibrate-matching.mjs                  export / suggest
scripts/feed-acceptance.mjs                     the spec's end-to-end check
test/fixtures/resumes/{sdet,backend,data}.json  fictional parsed resumes
```

New dependency arrows: `server/routes/feed.js` and `server/lib/{feedProfile,jobDetail}.js`
→ `matching/index.js`, `collector/sources/*.js`, `collector/http.js`;
`collector/run.js` → `server/lib/embedClient.js`. Still nothing imports
`server/routes/` or `collector/{sync,runner,db,run}.js` from outside.

### Migration `011_job_feed_matching.sql`

- `create extension if not exists vector with schema extensions;` (Supabase
  convention). `jobs.embedding_key text` (null until embedded) and, after the
  Phase 3 storage measurement, the vector in its own table
  `job_embeddings(job_id → jobs on delete cascade, embedding
  extensions.halfvec(384))`, service role only. Needs pgvector ≥ 0.7 (halfvec); the file says
  how to check (`select extversion from pg_extension where extname = 'vector'`).
- No vector index unless the 100k test needs one: the hard filters cut the
  rows first and an exact scan over what is left may meet the budget without
  an index the size of the table. Measure, then decide; if an index is
  needed, HNSW `halfvec_cosine_ops` with `hnsw.iterative_scan`.
- `match_jobs(p_embedding extensions.halfvec(384), p_role_families text[],
  p_seniority text, p_skills text[], p_countries text[], p_remote_ok boolean,
  p_params jsonb, p_filters jsonb default '{}', p_min_score integer default
  50, p_limit integer default 50, p_offset integer default 0)` returns
  `job_id uuid, company_name text, ats text, title text, location_raw text,
  countries text[], remote_type text, apply_url text, posted_at timestamptz,
  seniority text, role_families text[], match integer, skill_score real,
  semantic_score real, title_score real, cosine real, matched_skills text[],
  missing_skills text[], location_unknown boolean, total_count bigint`.
  `p_params` is `rpcParams()` from `matching/scoring.js` (below).
  1. Hard filters: active; has an embedding; `role_families && p_role_families`;
     seniority within one level of `p_seniority` by `levels` order, or null;
     location: countries overlap, or remote and `p_remote_ok` (and, with
     `remote_requires_country`, no countries or an overlap), or unknown
     (no countries and not remote: flagged `location_unknown`); filters
     `remote_only`, `countries` (replaces `p_countries` when non-empty),
     `posted_within_days`.
  2. The `candidates` (400) nearest by `embedding <=> p_embedding`.
  3. `cosine = 1 - distance`; `semantic = clamp((cosine - sim_low) / (sim_high
     - sim_low), 0, 1)`; scored skills = the job's skills minus
     `unscored_skills` (all of them on jobs in `unscored_exempt_families`);
     `skill = |scored ∩ p_skills| / |scored|`, or `semantic` when fewer than
     `min_job_skills` scored skills; `title` = `same_level` / `one_level` /
     `unknown` (no job seniority); `match = round(100 * (w_skill*skill +
     w_semantic*semantic + w_title*title))`.
  4. `match >= p_min_score`, by match desc then posted_at desc, offset/limit;
     `total_count` = rows at or above the threshold. `matched_skills` /
     `missing_skills` from the scored skills, in the job's order.
  `language sql` or `plpgsql`, `stable`, `set search_path = ''`, executable by
  `service_role` only.
- `collector_set_embeddings(p_company_id bigint, p_rows jsonb) returns integer`:
  `[{ external_id, embedding: number[384], key }]` → update those rows of that
  company; returns rows updated. `service_role` only.
- `collector_cap_cutoff(p_max_active integer) returns timestamptz`: the
  `posted_at` of the `p_max_active`-th newest active job (nulls last), or null
  when there are fewer. `service_role` only.

### `matching/scoring.js` (pure)

`compileScoring(config.scoring, { levels, skillIds })` validates (throws, naming
scoring.json). `rpcParams(compiled)` → the `p_params` object:
`{ sim_low, sim_high, w_skill, w_semantic, w_title, title_same, title_one_level,
title_unknown, min_job_skills, candidates, levels, unscored_skills,
unscored_exempt_families, remote_requires_country }`. `computeMatch({ cosine,
jobSkills, jobFamilies, jobSeniority, profileSkills, profileSeniority }, params)`
→ `{ match, skill_score, semantic_score, title_score, matched_skills,
missing_skills }`, the same arithmetic as the SQL (an opt-in Postgres test
checks they agree), used by the unit tests and by calibration.

### Embedding input, `matching/embedText.js` (pure)

Job: `"{title}. Seniority: {seniority}. Skills: {labels, comma-separated}.
{description from the first role-section heading in the first start_window,
else from the start}"`. Resume: `"{up to 3 recent titles joined ' / '}.
Seniority: {seniority}. Skills: {labels}. {summary, else recent experience
bullets}"`. Whitespace collapsed, cut to `max_chars` at a word boundary.
`createExtractor` adds `jobEmbeddingText(job, extracted)`,
`resumeEmbeddingText(resume, extracted)`, `labels` (id → label) and
`embeddingVersion` = `${extractor version}.${embedding.version}:${model}`.
`embedding_key` for a job = `${content_hash}:${embeddingVersion}`.

### `embed` Edge Function

`POST { texts: string[] }` (1–32 strings, each cut to 8,000 characters) →
`{ embeddings: number[][] }`. Accepts only a project secret: `Authorization:
Bearer <key>` or `apikey: <key>` equal (constant time) to
`SUPABASE_SERVICE_ROLE_KEY` or a value of `SUPABASE_SECRET_KEYS`. 401 / 400 /
405 / 413 with a JSON error; never echoes the texts; logs counts only.
Deployed with `verify_jwt = false` (`supabase functions deploy embed
--no-verify-jwt`).

### `server/lib/embedClient.js`

`createEmbedClient({ url, key, fetch, sleep, batchSize = 16, concurrency = 4,
timeoutMs = 60_000, maxRetries = 3 })` → `{ embed(texts) → number[][],
stats() }`. Batches of `batchSize`, at most `concurrency` in flight. 429 / 5xx /
timeout: retry 1 s / 4 s / 16 s, honouring Retry-After. 546 or 413: split
the batch in half and retry the halves (a single text that still fails
fails). 400 / 401 / 403: throw `EmbedError` at once. Checks the response: one
embedding per text, 384 finite numbers. Never logs a text. `stats()` →
`{ invocations, texts, retries, splits, failures }`. URL: `EMBED_URL`, else
`${SUPABASE_URL}/functions/v1/embed`; key: `SUPABASE_SERVICE_ROLE_KEY`.

### Collector

- At run start: `cutoff = db.capCutoff(maxActive)` (an error → null, logged).
  A *new* posting older than `cutoff` (or undated while a cutoff exists) is not
  inserted: cleanup would delete it, and the next run would insert it again.
  Counted `jobs_skipped_cap`. (This closes the churn noted in Phase 1.)
- After a board's writes succeed, every active posting whose stored
  `embedding_key` differs from its expected key is embedded and saved with
  `collector_set_embeddings`. Unchanged content keeps its embedding. Failures
  leave the old embedding (or none) and the key stale, so the next run tries
  again; they never fail the board. A run embeds at most `EMBED_MAX_PER_RUN`
  (default 20,000) texts; the rest wait for the next run.
- Env: `COLLECTOR_EMBED=off`, `EMBED_URL`, `EMBED_BATCH` (16),
  `EMBED_CONCURRENCY` (4), `EMBED_MAX_PER_RUN`. `collector_runs.embeddings_generated`
  is the count; notes add `embed_invocations`, `embed_failed`,
  `embed_deferred`, `jobs_skipped_cap`.

### Routes (`server/routes/feed.js`, all `requireAuth`, no credits)

- `POST /api/feed/update-match-profile` `{ resume: { titles, yearsExperience,
  skills, summary, experience, cvText }, edits?: { add_skills, remove_skills,
  countries, remote_ok, role_families, seniority } }` → `{ profile: {
  version, skills, role_families, seniority, countries, remote_ok, embedding } }`.
  Skills from `extractResume` over cvText (else summary + bullets + skills),
  edits applied (unknown skill ids and families dropped), embedding from the
  embed function. Body limit 300 kb (path-scoped, before `express.json()`).
- `POST /api/feed/match-jobs` `{ profile, filters?: { min_score, remote_only,
  countries, posted_within_days }, limit?, offset? }` → `{ jobs, total,
  params_version }`. Validates the profile (384 finite numbers, re-normalized;
  known skill ids, families and level; at most 300 skills and 50 countries),
  `min_score` 50–100, `limit` ≤ 50.
- `GET /api/feed/job-detail/:id` → `{ id, title, apply_url, html }` with
  `Cache-Control: private, max-age=3600`. The live posting comes from the
  ATS (Greenhouse and Lever single-posting endpoints; Ashby's board, cached
  in-process for an hour). Gone at the ATS (404, or absent from a board that
  answered) → `jobs.is_active = false` for that row, 410. HTML: Greenhouse is
  decoded once first; then a re-emitter, not a filter: only `p br ul ol li
  strong b em i h2 h3 h4 blockquote code pre` and `a` with an http(s) `href`
  (plus `rel="noopener noreferrer nofollow" target="_blank"`) are written out,
  all text is escaped, `script style iframe object embed svg math template
  noscript` lose their content.
- Each route: per-user in-process limit (profile 30 / hour, match 600 / hour,
  detail 300 / hour): 429 with Retry-After. Per instance only: a guard, not a
  quota.
- Logged: counts, ids, timings. Never resume text, skills, or the embedding
  (rule 8). No Opik tracing on these routes.

## Phase 3 result (2026-12-06)

Verified locally end to end: Supabase Postgres + PostgREST, the repo's `embed`
function in `supabase/edge-runtime:v1.69.6` running the real gte-small, and
the collector fetching 61 live boards.

- **Collector with embeddings:** 11,151 active jobs embedded in ~8.5 min (726
  function calls, 0 failures, 4 local CPU cores). The next run: 0 embeddings
  (unchanged content is not re-embedded) in 25 s. A dictionary version bump
  re-embedded all 11,151 under one new key.
- **Acceptance (spec §10):** `npm run feed-acceptance` passes with the SDET
  fixture (India, remote ok): 50 results, lowest 58, top 20 all `sdet_qa`,
  every apply URL on an ATS (32) or company (18) domain. The backend, data
  and frontend fixtures each return 33–50 jobs at ≥ 50.
- **`match_jobs` speed:** 20–60 ms on the 11k live jobs; 8–78 ms on 100,000
  synthetic ones (budget 1 s). No vector index.
- **Storage (free tier):** vectors live in `job_embeddings` (960 B a job,
  written only when a job is re-embedded). `jobs` settles at 1,658 B a job
  with the spec's daily `last_seen_at` rewrite (762 B compact). About 2.6 KB
  a job in all: ~390 MB at the default cap of 150,000 (see the owner question
  below). Before the split the vector was copied on every daily rewrite.
- **Free-tier estimate for 3,000 companies:** fetching ~0.4 s a board → ~20
  min a run at 8 concurrent requests. The first runs embed the backlog at up
  to `EMBED_MAX_PER_RUN` (20,000) a run; after that, daily changes (~5 %)
  are a few thousand texts, a few hundred function calls a day, far inside
  500,000 invocations a month. Hosted gte-small speed is not measured (not
  deployed); locally it is ~1,300 texts a minute.
- **`job-detail`:** live Greenhouse, Lever and Ashby postings render (400–650
  ms, then cached); a posting gone at the ATS returns 410 and the job is
  marked inactive.
- **Sanitizer:** a re-emitter; 32 tests plus a fuzz corpus, and a controller
  probe set (javascript: links incl. tab-split, svg/math/noscript breakouts,
  attribute breakouts, base/form) all come out inert.
- **Vercel bundling:** `@vercel/nft` traces `matching/config/*.json` (the
  loader reads them through `new URL('./config/…', import.meta.url)`).

Controller changes after review: embedding in chunks of 128 saved one by one
(one failing text no longer loses a whole board); `EMBED_URL` in the test
harness; `exclude_all` for customer-facing roles (34 pre-sales and support
roles had an engineering family); "design reviews" out of `design_critique`;
the embedding key carries only what shapes the text; vectors moved to
`job_embeddings`.

**Owner decisions needed (before Phase 4 ships):**

1. **Privacy page (rule 8).** Resume-derived text now reaches a new place,
   transiently: Supabase's `embed` function. The page must say so before the
   feed ships. Suggested wording, section 02 list:
   "**Matched for you** sends your resume to our server once, when you build
   or change your match profile. The server picks out your job titles,
   seniority and skills and sends a short summary (titles, seniority, skills
   and your resume summary) to Supabase to compute a match fingerprint. The
   profile and the fingerprint are returned to your device and kept there;
   each search sends them back. Nothing is stored on our servers."
   Section 05: "**Supabase** — sign-in, your account, and computing the
   match fingerprint for Matched for you (nothing is kept)."
2. **Storage cap.** At the default `MAX_ACTIVE_JOBS=150000` the feed tables
   reach ~390 MB, past the 400 MB warning once Supabase's own tables are
   counted. Either set the repository variable `MAX_ACTIVE_JOBS=120000`
   (~315 MB), or stop rewriting unchanged rows daily (~260 MB at 150k; a
   departure from the spec's "set last_seen_at = now()", needing a
   `deactivated_at` for the 7-day purge).
3. **Calibration.** `npm run calibrate-matching -- export` against the real
   project, label `human_label` (0–100) for the 400 rows, then
   `npm run calibrate-matching -- suggest --in <file>`. Until then the spec's
   starting values stand; locally many top cosines are 0.90–0.95, so
   `sim_high` 0.92 saturates the semantic score, and jobs with fewer than 3
   scored skills (where skill falls back to semantic) can reach 90–100 %.

Carried into Phase 4:

- The same opening is often posted under several ids (Pure Storage lists one
  QA role three times); group identical company + title + location as
  "N openings" in the UI.
- "Why this match?" needs `/api/jobs/explain` to accept a feed job.
- Non-English postings exist (PayPay, Japanese titles); they get no family
  and are never matched (spec §12).

---

## Phase 4 contracts: "Matched for you" and SmartRecruiters

Owner's additions (2026-12-06): a **role picker**. The user chooses which
roles are listed; it exists to make the role accurate. Skills still come from
the resume, and every job still shows its match percentage. Everything else
follows spec §9.

Facts this rests on (checked live 2026-12-06):

- SmartRecruiters needs no key. `GET https://api.smartrecruiters.com/v1/companies/{slug}/postings?limit=100&offset=N`
  → `{ offset, limit, totalFound, content[] }`. `limit` is capped at 100
  silently, and the newest `releasedDate` comes first. An unknown slug answers
  200 with `totalFound: 0`.
- A list entry has `id`, `name`, `uuid`, `refNumber`, `company { identifier,
  name }`, `releasedDate` (ISO), `location { city, region, country
  (lowercase ISO-2), remote, hybrid, fullLocation }`, `experienceLevel`,
  `visibility`, `language { code }` and `ref`. There is **no description**.
  `fullLocation` can hold empty parts ("Guarulhos, , Brazil").
- `GET .../postings/{id}` returns the above plus `postingUrl`, `applyUrl` and
  `active`, and `jobAd.sections.{companyDescription, jobDescription,
  qualifications, additionalInformation}`, each `{ title, text }` with `text`
  in HTML. An unknown id is a 404 (JSON `RESOURCE_NOT_FOUND`).
- Ubisoft2 lists French postings (spec §12 puts non-English out of scope).
  `language.code` is `en`, `en-GB`, `fr`, ….

### SmartRecruiters is 1 + N calls: what keeps N small

There is no description in the list, so every posting needs a detail call.
BoschGroup alone lists 5,128 postings, and at 2 requests a second per host
that would be 40 minutes. So:

1. **Unchanged postings are carried, not refetched.** Every list field that
   could change is on the stored row: `title`, `location_raw` and `posted_at`
   (`releasedDate`). When all three are unchanged and the row's embedding key
   is current, the posting is *carried*. No detail call is made, and the stored
   `content_hash`, `skills`, `role_families`, `seniority` and `apply_url` are
   kept.
2. **A weekly refresh** catches edits that leave the list fields alone. A
   posting is refetched anyway when `(dayIndex + fnv1a32(id)) % 7 === 0`, so
   each posting is refetched about once a week, spread evenly over the days.
3. **A per-board cap.** At most `maxDetails` (default 400,
   `COLLECTOR_SR_MAX_DETAILS`) detail calls per board per run. Changed known
   postings come first, then new ones, newest first. A known posting over the
   cap is carried. A new one over the cap is left for a later run
   (`deferred`).
4. **The cutoff.** A new posting whose `releasedDate` is older than the run's
   cap cutoff, or which has none while a cutoff exists, is never
   detail-fetched. Sync would skip it anyway.
5. **Non-English and non-public postings** are dropped at the list:
   `language.code` must start with `en` when it is present, and `visibility`
   must be `PUBLIC` when it is present.

### Collector (agent G)

- **`collector/sources/smartrecruiters.js`**
  - `default { ats: 'smartrecruiters', hosts: ['api.smartrecruiters.com'],
    wantsKnownJobs: true, fetchBoard, probeBoard, normalize, fetchPosting,
    postingHtml }`.
  - `fetchBoard(http, slug, { known, cutoff, today, maxDetails = 400,
    refreshDays = 7 } = {})`:
    - `known` is a `Map(external_id → { title, location_raw, posted_at,
      apply_url, content_hash, fresh })`. `today` is
      `Math.floor(epochMs / 86_400_000)`.
    - It pages until `offset >= totalFound`, an empty page arrives, or 50
      pages have been read (then `truncated: true`).
    - **Any failed page fails the board** (`ok: false`, with `reason` as the
      other sources do). A partial list would deactivate live jobs.
    - A detail that is a 404, or `active === false`, means the posting is
      gone: it is dropped.
    - Any other detail failure carries the posting if it is known and defers
      it if it is new.
    - When at least 4 detail calls were made and half or more failed with
      something other than a 404, the board fails with `reason:
      'detail_failures'`, so nothing is touched.
    - It returns `{ ok: true, postings, attempts, companyName, truncated,
      stats: { listed, carried, detailed, detailFailed, skippedLanguage,
      skippedCutoff, deferred } }`.
    - A posting is the list entry plus either `_detail` (the detail JSON) or
      `_carry: { apply_url }`.
  - `probeBoard(http, slug)` reads the first page only and makes no detail
    calls. It returns `ok` with `postings` as the filtered entries and
    `companyName`, or `ok: false` with `reason: 'no postings'` when
    `totalFound` is 0. add-companies calls `source.probeBoard ??
    source.fetchBoard`.
  - `normalize(posting, { slug })` gives the usual job shape:
    - `title` is `name`, cleaned.
    - `location_raw` is `fullLocation`, tidied: empty parts and repeated
      commas removed. If `fullLocation` is missing it is built from
      city, region and country.
    - `countries` and `remote_type` come from `parseLocation({ text, title,
      countryHints: [country upper], workplace })`. `workplace` is `remote`
      when `remote`, `hybrid` when `hybrid`, `onsite` when both are `false`,
      and null otherwise.
    - `posted_at` is `releasedDate`.
    - With `_detail`: `description_text` is `htmlToText` of jobDescription,
      then qualifications, then additionalInformation (companyDescription is
      left out: it describes the company, not the role). `apply_url` is
      `applyUrl`, else `postingUrl`, else
      `https://jobs.smartrecruiters.com/{slug}/{id}`, and must be http(s).
    - With `_carry`: `description_text: null`, `apply_url: _carry.apply_url`
      and `carried: true`.
    - With neither, it returns `null`.
  - `fetchPosting(http, slug, externalId)` → `{ ok, posting }`. A 404 or an
    `active: false` posting is `{ ok: false, reason: 'not_found' }`.
  - `postingHtml(posting)` gives each of jobDescription, qualifications,
    additionalInformation and companyDescription (in that order, empty ones
    skipped) as `<h3>{escaped title}</h3>{text}`.
- **`collector/sources/index.js`** registers it.
- **`collector/db.js`**: `listCompanyJobs` also selects `title,
  location_raw, posted_at, apply_url, skills, role_families, seniority`.
- **`collector/runner.js`**: for a source with `wantsKnownJobs`:
  - It reads `existingRows = db.listCompanyJobs(company.id)` first. A throw
    fails that company with `'db'`, and the board is not fetched.
  - It builds `known`, where `fresh` is `!embedder || !embeddingKey ||
    row.embedding_key === embeddingKey(row.content_hash)`.
  - It calls `fetchBoard(http, slug, { known, cutoff, today, maxDetails })`,
    then `syncCompany({ ..., existingRows })`.
  - The runner's `stats` add `detail_calls` (the sum of `result.stats.detailed`),
    and the notes add `detail_calls=` and `jobs_carried=`.
  - `runCollector` takes `srMaxDetails`, and run.js reads
    `COLLECTOR_SR_MAX_DETAILS`.
- **`collector/sync.js`**:
  - `syncCompany` accepts `existingRows`, which replaces its own read.
  - A job with `carried === true` and no stored row is skipped, counted in
    `jobsSkippedCarry`. It should not happen.
  - One that has a stored row is written with the stored `content_hash`,
    `skills`, `role_families` and `seniority` (no extraction), counts as
    unchanged and `jobsCarried`, and is never embedded.
  - Everything else is as before.
- **`collector/add-companies.js`**: `probeBoard` when the source has one.
- **Tests and fixtures:**
  - live fixtures `test/fixtures/ats/smartrecruiters-*.json`: one list page
    (trimmed to about 15 entries, with at least one remote, hybrid,
    non-English and empty-part location) and two details;
  - `test/collector/smartrecruiters.test.js`: normalize, paging, carry,
    refresh, cap, cutoff, language, detail failure rules and the probe;
  - additions to `sync.test.js`, `runner.test.js` and
    `addCompanies.test.js`.
- **Untouched:** the other sources' behaviour, and migration 010's checks
  (`smartrecruiters` is already allowed).

### Server and matching (agent H)

- **`matching/config/role_families.json`** goes to version 3. Every family gets
  `target_title`, the title its jobs are posted under, which leads the
  embedding text when that role is chosen:

  | Family | `target_title` |
  |---|---|
  | sdet_qa | QA Automation Engineer / SDET |
  | backend | Backend Software Engineer |
  | frontend | Frontend Engineer |
  | fullstack | Full Stack Engineer |
  | mobile | Mobile Engineer |
  | devops_sre | DevOps / Site Reliability Engineer |
  | data_engineering | Data Engineer |
  | data_science_ml | Data Scientist / Machine Learning Engineer |
  | security | Security Engineer |
  | product_design | Product Designer |
  | product_management | Product Manager |

  `compileRoles` requires it (a non-empty string of at most 80 characters).
  `createExtractor()` adds `families: [{ id, label, target_title }]` in
  config order. No job is re-embedded: the families are not in the job text
  or the key.
- **`server/lib/feedProfile.js`**:
  - `edits.role_families` is the user's choice, at most `MAX_ROLES = 3`
    known ids. More gives a FeedInputError: "Choose at most 3 roles".
    Unknown ids are dropped, as now.
  - When the choice holds at least one known id, the families are exactly
    that choice, and the resume embedding text leads with the chosen
    families' `target_title`s in place of the resume's titles (the rest of
    the text is unchanged).
  - The profile gains `role_source: 'chosen' | 'resume'`. `validateProfile`
    ignores it.
- **`GET /api/feed/vocabulary`** (`requireAuth`, a limiter of 120 an hour,
  `Cache-Control: private, max-age=3600`) returns `{ version:
  embeddingVersion, skills: [{ id, label }] (sorted by label), role_families:
  [{ id, label }], levels: [...], countries: [ISO-2...] (from
  locations.json), max_roles: 3, min_score, max_page_size }`. The client
  rebuilds a cached profile whose `version` differs from it.
- **`server/lib/feedSources.js`** holds `FEED_SOURCES = { greenhouse, lever,
  ashby }`, each `{ fetchPosting, postingHtml }`. The controller adds
  smartrecruiters after agent G lands.
- **`server/lib/feedJobDetail.js`**: `feedJobDetails()` is the one
  lazily built detail service, `createJobDetailService({ db:
  createJobDetailDb(supabaseAdmin), sources: FEED_SOURCES, http:
  createHttpClient() })`, shared by the job-detail route and explain so they
  share one cache. A seam `setFeedJobDetailsForTest(svc | null)` comes with
  it. feed.js uses it unless an override supplies `details`, `db`, `sources`
  or `http`.
- **`POST /api/jobs/explain`**: a `job.feedJobId` (a UUID) marks a feed job.
  - The live description is read **before the spend**, through
    `feedJobDetails().getDetail(id)`.
  - A 410 or 404 is answered as is. Anything other than 200 gives a 502:
    "The employer's job board did not answer. Try again shortly."
  - None of those spends a credit, and the model is never called.
  - On 200, the description is `htmlToText(body.html)` (collector/html.js),
    capped as now, with `descriptionQuality: 'full'`, and `job_listings` is
    not read.
  - A malformed `feedJobId` is a 400.
  - Everything else (spend, refund, prompts, Opik, `job.jobId`) is unchanged.
- **Tests:** feedProfile (chosen roles: the families, the lead text, the
  over-3 error, `role_source`), feedRoutes (vocabulary: shape, auth, cache
  header), jobExplainCharging (a feed job: 410 without a charge, 502 without
  a charge, 200 with the description from the detail service), a
  roles/extractor test for `target_title`, and the route snapshot.

### Website (agent I)

- **`web/dashboard/js/ws/job-board.js`** is the `job-matches` workspace's view
  from now on (in `js/workspaces.js`).
  - A tab list (`role="tablist"`) holds **Matched for you** (`feed`, the
    default) and **AI ranking** (`rank`, the existing `job-matches.js`,
    unchanged).
  - The choice is kept in the dashboard's UI storage (`dashboard.jobs.tab`).
  - It mounts one at a time and unmounts the other.
  - A sub-view's context is `{ ...ctx, switchJobTab(id) }`.
- **`web/dashboard/js/ws/fit-explanation.js`** holds `explanationBody(data,
  snippet)` and `severityTone`, moved out of job-matches.js unchanged.
  job-matches.js imports them, and that is its only change.
- **`web/dashboard/js/ws/matched-for-you.js`** is the view, in sections
  built with `section()`:
  1. **Resume.** The same resume switcher, drop zone and upload flow as Job
     Matches.
  2. **Your match profile** (the profile bar):
     - **Roles to list:** the role picker. A pill button shows the chosen
       labels and opens an inline panel of the 11 families as toggle chips
       (`aria-pressed`), at most 3. The resume's own families are marked
       "from your resume". A "Use my resume's roles" reset clears the
       choice. Its hint reads: "Only jobs in these roles are listed. Your
       skills still come from your resume."
     - **Seniority:** a select of the levels: Intern, Junior, Mid-level,
       Senior, Staff, Principal, Manager.
     - **Skills:** chips with a remove button, 12 shown with "+N more", and an
       add field with a datalist of the vocabulary's labels.
     - **Update profile** is enabled when the draft differs. It calls
       update-match-profile with `edits { role_families?, seniority?,
       add_skills, remove_skills }`, and the edits are kept per resume.
     - A one-line disclosure: "Building this profile sends your resume to
       our server, and a summary of it to Supabase, once. The profile is kept
       on this device."
     - If the resume yields no role, the picker opens with "Choose the roles
       you want listed."
  3. **Filters:**
     - **Minimum match:** a range from 50 to 100, step 1, default 50,
       applied on `change`.
     - **Countries:** chips plus a select to add one, with names from
       `Intl.DisplayNames`. The default is the active My Profiles profile's
       country when it resolves to a code in the vocabulary, else the region
       of `navigator.language`, else none.
     - **Include remote jobs** (`profile.remote_ok`, default on).
     - **Remote only.**
     - **Posted within:** any, 7 or 30 days.
     - Filters apply at once (debounced by 300 ms): there is no model in the
       request. Countries and remote_ok go into the profile sent to
       match-jobs, not into `filters`.
  4. **Matches:**
     - "N jobs at X% or more". Cards are grouped by lower-cased
       `company_name|title|location_raw`: the best match represents the
       group, labelled "N openings", with a disclosure listing each apply
       link.
     - A card holds:
       - the title;
       - company · location ("Remote" when `remote_type` is remote and
         there is no location) · posted (relative);
       - the match badge `{match}%`, `tag` tone by band: 80+ `ink` (strong),
         65–79 `olive` (good), 50–64 plain (neutral);
       - up to 5 matched-skill chips (olive, by label);
       - the missing skills, subtle ("Also asks for: …", muted, at most 5);
       - "Location not stated" when `location_unknown`;
       - **Apply on company site** (a solid link, `target=_blank`,
         `rel=noopener noreferrer`, http(s) only);
       - **View details** (a toggle);
       - **Why this match?** (ghost, with a "1 credit" or "ready" cost note).
     - "Show more" pages by 20 (offset) until the total or 400.
  5. **Job detail:** inside the card. It loads `GET
     /api/feed/job-detail/:id` and renders it with **`ui/safe-html.js`**:
     DOMParser into an inert document, then a rebuild with
     `document.createElement` for `p br ul ol li strong b em i h2 h3 h4
     blockquote code pre a` only, and text nodes for the rest. `a` keeps an
     http(s) `href` only, plus `rel` and `target`. **No `innerHTML` with
     network data.** A 410 says "This job is no longer listed." and greys the
     card. Other errors offer Try again.
  6. **Why this match?:** `explainJob({ job: { feedJobId, title, company,
     location, isRemote }, corpus: resume.corpus, resumeProfile })`. The
     result is rendered inside the card with `explanationBody`, one at a
     time, and credits are refreshed quietly afterwards, as in Job Matches.
     403 and 503 messages come from the server.
- **Empty and failure states:**
  - **No resume:** the drop zone.
  - **Building:** "Reading your resume…" with a skeleton.
  - **A failed build:** a note with Try again.
  - **Zero results:** "No jobs reach X% for this profile right now", with
    one-tap suggestions: lower the minimum (when it is above 50), turn on
    remote, add a country, choose other roles.
  - **A 503, or a 404 from the route** (the feed is not deployed yet): "Matched
    for you isn't available yet." with a button to AI ranking.
  - **A 429:** the server's message.
- **Device state** (rule 8: web localStorage only, through the dashboard's
  `storage`). The key `onextap_match_profile` holds `{ v: 1, byResume: {
  [resumeId]: { basis: sourceHash + '|' + parsedAt, edits, profile, builtAt }
  }, settings: { countries, remote_ok, min_score, remote_only,
  posted_within_days } }`.
  - Entries for resumes no longer in the library are pruned.
  - A profile is rebuilt when its basis or vocabulary version changes, and
    otherwise never automatically.
  - Signing out removes the key (`SIGN_OUT_KEYS` in services.js), and
    deleting the account clears it with the rest.
  - The view keeps the last results at module scope, as Job Matches does,
    so switching tabs does not refetch.
- **`src/jobsApi.js`** gains four functions:
  - `buildMatchProfile({ resume, edits })` (30 s);
  - `matchFeedJobs({ profile, filters, limit, offset })` (20 s);
  - `fetchFeedJobDetail(id)` (20 s);
  - `fetchFeedVocabulary()` (20 s).

  They use the file's authFetch and error handling; a thrown error carries
  `.status`, and nothing uses `chrome`. The resume sent is `{ titles,
  yearsExperience, skills, summary, experience, cvText }` from the stored
  record.
- **Styles** go in `css/workspaces.css` on the existing tokens and classes
  (`.job`, `.chips`, `.chip[aria-pressed]`, `.tag-*`, `.note`). There is no
  new library, colour or font.
- **Tests:** `web/tests/matched-for-you.spec.js` (Playwright, stubs in the
  spec or stubs.js) covers:
  - the tab switch;
  - a profile built from a seeded resume;
  - the role picker sending `edits.role_families` and the next match using
    the chosen roles;
  - the filters reaching the request body;
  - the badge bands;
  - grouping;
  - the detail rendered safely (a `<script>` and an `onerror` stay inert);
  - a 410 on detail;
  - Why this match? sending `feedJobId` and showing the analysis;
  - the zero-result and unavailable states.

  The repo has no DOM library and none is added, so the Playwright spec is
  the safe renderer's test.

## Phase 4 result (2026-12-06)

Verified locally end to end. The setup:

- the real Express server;
- a local Supabase Postgres with PostgREST;
- the repo's `embed` function running the real gte-small;
- live ATS boards;
- the real dashboard in Chromium, with only sign-in and the credits API
  stubbed.

**SmartRecruiters** works without a key. The fields were checked against
live responses and saved as fixtures.

- **First run.** All 69 boards succeeded in 3.5 min: 1,436 new
  SmartRecruiters jobs from 1,435 detail calls, all embedded with 0
  failures.
- **Next run.** 30 s, with 1,214 postings carried and 223 detail calls (the
  weekly refresh's seventh plus the new postings).
- **Outages.** A board stops after 8 hard detail failures, instead of
  retrying for up to an hour.
- **Job detail.** A live description takes 0.69 s, then 4 ms from the
  cache.

**Role picker.** With chosen roles, the profile lists only those families.
The families' `target_title` leads the resume text, which measurably aims
the match at the role. Same resume and country, chosen roles, top-20 page:

| Resume → chosen role | Resume titles lead: jobs ≥ 50 / mean / cosine | Target title leads |
|---|---|---|
| backend → sdet_qa (US) | 22 / 57.0 / 0.883 | **35 / 61.6 / 0.901** |
| data → data_science_ml (US) | 97 / 70.0 / 0.882 | **139 / 72.8 / 0.899** |
| frontend → fullstack (US) | 34 / 67.8 / 0.897 | **37 / 72.8 / 0.911** |
| sdet → sdet_qa (IN, its own role) | 51 / 79.0 / 0.926 | 52 / 79.3 / 0.927 |

**Acceptance (spec §10)** still passes with SmartRecruiters in the pool:

- 50 results, the lowest at 62;
- all of the top 20 are sdet_qa;
- 35 ATS and 15 company apply URLs.

**The page, against the real server** (desktop, Pixel 7, and an `en-IN`
browser):

- The profile builds in about 80 ms and a match takes 20–75 ms.
- A backend resume lists 395 jobs in the US. Choosing only "SDET / QA" lists
  32, all QA or test-automation titles.
- An Indian-English browser with an untouched profile starts on India: 336
  jobs, or 50 with SDET / QA chosen.
- Live job details render inside the card.
- No console errors.

**Tests and builds:**

- `npm test`: 1,676 tests, 1,667 pass, and the 3 known failures from before
  Phase 4.
- Lint is clean.
- Both builds succeed.
- `web/tests/matched-for-you.spec.js` plus `dashboard.spec.js`: 46 pass on
  chromium-desktop and chromium-phone.
- The extension suite: 14 pass.
- WebKit was not run here.

**Controller changes after review:**

- SmartRecruiters' early stop, and the source in `FEED_SOURCES` (a test now
  checks every collector source can serve a job detail).
- "Supply Quality", SLT and system-level test titles kept out of SDET / QA
  and out of the generic fallback.
- Profile countries matched by their English names. An untouched profile's
  default "United States" yields to the browser's region.
- The resume sent to update-match-profile is cut to the server's limits.
- The scripts build profiles with target titles, as the route does.
- The privacy page names Matched for you (section 02) and Supabase's
  fingerprint (section 05), as drafted at Phase 3.

**Owner decisions and checks still open:**

1. **The privacy page wording** (`web/src/pages/privacy/privacy.html`,
   updated in this phase). Read it before the feed ships.
2. **The storage cap** (Phase 3, item 2), unchanged.
3. **Calibration** (Phase 3, item 3), unchanged. Many cosines are
   0.90–0.95, so scores run high.
4. **SmartRecruiters boards over 5,000 postings** are read to 5,000 (newest
   first). The rest are never inserted, and any stored older ones are
   deactivated.
5. **Not done here:**
   - "Why this match?" was not run against a real model; it has stub and
     unit tests.
   - WebKit was not run.
   - A 429 shows the server's message, without the Retry-After time.
