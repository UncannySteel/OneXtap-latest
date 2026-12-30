# Handover: Onextap backend plugged into the new landing page and dashboard

**State on 2026-10-21 (checkpoint 16): deploy-ready.** Built; exercised
against stubs (lint, unit tests, both builds, the website e2e and the
extension e2e with the real store 1.0.2 beside 1.0.4); and **run against
real services on a dev Supabase project with Dodo in test mode twice**: at
checkpoint 9, and at checkpoint 15 with server-side charging (migration 007,
applied on dev), extension 1.0.4 loaded and the store's 1.0.2 beside it.
Every check of the plan's B4 table passes (§5), Google sign-in included. The
completion plan is done (`docs/plans/completed/completion-plan.md`), B6's
branding and the application-type switch included. Production has not been
touched, and nothing is deployed: `docs/release-guide.md` is the release,
step by step, for whoever runs it, and `docs/deploy-checklist.md` the same
in detail. The 1.0.4 store zip is built as part of that release (guide step
9), not in advance. The live store version is 1.0.2; the website works with
it and says honestly what it can't do (§7 item 1). The keys on this machine
are the dev project's; production's are backed up outside the repo.
**Committed and pushed**: the branch `merge/web-dashboard`, off `main`
(`bae4abc`) of `github.com/Aiko002/Onextap`, is on
`github.com/UncannySteel/OneXtap-latest` (its default branch). The first
session's work is `a895c81`, and each checkpoint since (§0) is its own
commit.

Section 7 lists every problem found that is still open. Read it before
deploying. Section 0 is the log of the sessions since, newest last: start
there if you are picking this up.

---

## 0. Progress log

Work since this handover was first written, one entry per checkpoint. Each
checkpoint ends with questions for the owner; their answers are recorded in
the next entry.

### Checkpoint 1 (2026-09-27, session 2): test safety net

Done:

- **`npm test` out of the box: 541 pass, 3 fail, 2 skipped** (was 505 / 39).
  - `src/storage.js`: web storage is detected by `localStorage.getItem` being
    a function, not just by the global existing. Node 25 defines an empty
    `localStorage` object, which sent every store test to it. Checked in a
    browser that the dashboard still writes to real `localStorage`.
  - `test/server/logger.test.js`: splits on `/\r?\n/`, so a CRLF checkout no
    longer flags the comment that documents the convention.
  - The 3 left all need `server/data/cached_jobs.json` (§7, item 11): a
    question for the owner.
- **Landing e2e suite fixed** (§7, item 3): see §5 for the numbers.
  - `web/tests/stubs.js` (new) answers for Supabase auth and
    `/api/feedback`. The patterns match any host.
  - `web/playwright.config.js`: `cwd` is the repo root, and the dev server
    gets `VITE_SUPABASE_URL=https://e2e.invalid` (never resolves) and an
    empty `VITE_API_URL`, which win over `.env`.
  - The four broken tests now assert the real requests. New: wrong
    password, "Check your email" sign-up, Continue → dashboard plus the
    header reading "Dashboard", a failed feedback send.
  - Two WebKit flakes, both pre-existing (the original DEMO_WEB has the same
    code): the focus-trap tests read focus once, before `dialog.js`'s Safari
    fallback puts it back (now polled), and a colour check could land
    mid-transition (now `toHaveCSS`, which retries).
  - `.gitignore`: `test-results/`, `playwright-report/`.
- `web/src/features/feedback/feedback.js`: header comment no longer says no
  endpoint is wired.
- `dist/` rebuilt (`npm run build`), **but with no `.env`**, so that build has
  no Supabase address and will not work. Rebuild once keys are in place.

Open questions put to the owner at this checkpoint: the extension sync fix
(§7, item 1), dev keys (item 2), the fixture file (item 11), and whether to
commit.

### Checkpoint 2 (2026-09-27, session 2): extension sync fix, real services

The owner's answers at checkpoint 1:

- **Sync fix:** yes; the dashboard's profile becomes the active one in the
  extension.
- **Dev keys:** the owner is adding `.env` and `server/.env` for a dev
  project (Dodo in test mode).
- **Fixture:** the owner asked how to fix it. The three routes: get the
  original file from the backend's author and track it; write a synthetic
  one and track it; or skip the 3 tests when it is missing. Tracking it needs
  `.gitignore`'s `server/data/` to become `server/data/*` +
  `!server/data/cached_jobs.json`. Not decided yet.
- **Commits:** on a branch. Done: `merge/web-dashboard`, `a895c81` (first
  session) and `abb402f` (checkpoint 1). Nothing pushed.

Done:

- **§7 item 1 fixed in code** (not yet tried with the extension loaded):
  - `extension/profileSync.js` (new, pure): `fileSyncedProfile(stored,
    payload)` files an `ONEXTAP_SYNC_DATA` payload into `onextap_profiles`,
    matched by id, then by name, else added under the dashboard's id; makes
    it active; rebuilds the `user_profile` mirror as `profileStore.js` would.
    The extension's other profiles are untouched. A rename carries over
    unless the name is taken by another profile.
  - `extension/background.js`: the handler writes both keys, and refuses a
    payload that is not a plain object.
  - Also fixes a second, quieter loss: with no store yet, the popup's
    first-run migration filed synced cover letters inside `autofillData`.
  - `test/extension/profileSync.test.js` (new, 9 tests) reads the result
    back through `src/profileStore.js`, the popup's reader. The first test
    fails against the old worker. `src/profileStore.js` now imports
    `./storage.js` (the extension was missing, so Node could not load it).
  - `npm test`: 550 pass, 3 fail (the fixture), 2 skipped.
  - Reaching users needs a new extension release (the owner's call).
- **Docs brought up to date (§7 item 4)**, except `docs/app-flow.md`:
  - rewritten: `docs/repo-structure.md` (layout, the import graph for
    `web/`, rules 2, 3, 9, 11; a new rule 12 on keeping the landing page as
    designed), `README.md`, `web/README.md`, `web/dashboard/README.md`;
  - updated: `CLAUDE.md` (project, rules 2 and 8, commands, key facts, the
    escalation now names `extension/profileSync.js`; the stale dodopayments
    note removed; `EXTENSION_ID_FALLBACK` resolved: it is the published
    extension's ID, the same one as in `CHROME_WEB_STORE_URL`), `AGENTS.md`;
  - `docs/{prd,trd,ui-ux-design,backend-schema}.md`: a dated note at the top
    saying what changed since they were written, rather than a rewrite;
  - `docs/app-flow.md`: marked out of date. It is to be rewritten after the
    real-service run, which will confirm the flows it describes.
  - Also found: `README.md`'s Node requirement was wrong for tests (`npm test`
    passes a glob to `node --test`, which needs Node 21+), and the website
    never calls `installGlobalErrorHandlers()` (new §7 item 24).
- **Blocked on the owner:** `.env` and `server/.env` are not in place yet.
  When they are, note that Claude may not type credentials into sign-in that
  goes to a hosted service (Supabase auth is not local): the owner signs up
  or in, and clicks confirmation emails and "Delete account"; Claude drives
  the rest, and asks before submitting a Dodo test-mode checkout.

Committed as `aad8525`.

### Checkpoint 3 (2026-10-03, session 2): cover-letter credits, ready to move

The owner's answers at checkpoint 2:

- **Fixture:** the owner put `server/data/cached_jobs.json` in place (40
  synthetic listings, all example.com) and chose to **keep it untracked**. So
  `npm test` is green here and fails 3 fixture tests on a clone without it
  (§9).
- **Cover letters (§7 item 8):** charge like Answer Studio, but **1 credit
  buys a personalisation plus 1 free re-run** (not 3). Done, below.
- **Log out (§7 item 9):** keep deleting this browser's profiles. No change.
- **Keys:** none on this machine. The owner will add them on another machine
  after pulling from GitHub, and asked for the list of what it needs: §9.

Done:

- **Cover-letter credits**, on the dashboard and in the popup:
  - `src/coverLetterCredits.js` (new, pure): a re-run is the same template
    for the same job description (its first 6000 characters, case and
    whitespace aside, hashed); the allowance is kept on the template
    (`aiRerunsLeft`, `aiRerunKey`) and travels to the extension with it.
    Premium never pays. A charge the server does not confirm buys no re-run.
  - `web/dashboard/js/ws/cover-letter.js` and
    `src/components/shared/CoverLetterPanel.jsx`: check the balance before the
    call, deduct through `POST /api/credits/deduct` after a successful one, and
    say what the next press costs next to the button.
  - Copy: the landing's pricing and FAQ and the dashboard's plan list now say
    credits cover cover letters, and Premium makes them unlimited.
  - `test/credits/coverLetterCredits.test.js` (9 tests), and
    `web/tests/dashboard.spec.js`: the first e2e test of the dashboard,
    signed in through the stubs, driving the Cover Letter workspace through
    paid, free re-run, new job, free re-run at zero credits, and refused.
  - **Not checked:** the popup's half. It is the same rule through the same
    module, but nothing automated drives the popup, and it needs keys and the
    extension loaded (§9).
- **§7 item 24 fixed:** every website entry (landing, company pages,
  dashboard and its company pages) calls `installGlobalErrorHandlers()`.
- `npm test`: 562 pass, 0 fail, 2 skipped (with the fixture file). Both builds
  pass without keys (the extension's will not work until rebuilt with `.env`).
- Docs updated for both (README, repo-structure, CLAUDE.md, AGENTS.md, the
  web READMEs), and §9 written.

Committed as `8844989`.

### Checkpoint 4 (2026-10-03, session 2): deploy-ready fixes

The owner's answers at checkpoint 3:

- **Push** to `github.com/UncannySteel/OneXtap-latest` (public): done, as
  remote `latest`. GitHub made `merge/web-dashboard` the default branch, so a
  plain clone checks it out. The history it carries was already public (the
  original `Aiko002/Onextap` is public), and the commit email already appears
  in the owner's other public repos.
- **Item 25:** design the full fix for approval; build nothing yet.
- **Next:** keep going here (no keys needed), then a checkpoint.
- **How this repo ships:** it will be cloned and deployed as it is, with only
  the required files added (§9). So whatever the code needs before a deploy
  has to be done here.

Done:

- **Removed `POST /api/credits/refund`** (new §7 item 26, high). Since the
  first commit it gave any signed-in account one credit per call, with no
  check that anything had been charged: unlimited credits for a loop, which
  is Premium for free, and it defeated even the server-charged "Explain my
  fit". Nothing called it (not the live code at `bae4abc`, not this branch).
  The server's internal `refundOneCredit()` stays, used by the route that
  charged. `creditManager.refundCredit()` (no callers) is gone too.
  `test/server/routes.test.js` pins it: no route whose path says refund, and
  no `.credits + …` outside `refundOneCredit()`. Both tests fail against the
  old server. **Production keeps the hole until this branch is deployed.**
- **§7 item 18 fixed:** a production website build now calls the API on its
  own origin when `VITE_API_URL` is empty, so a preview or a new domain
  talks to its own API rather than the live one; the extension keeps
  `https://www.onextap.com`. `src/creditManager.js` takes `API_URL` from
  `src/config.js` instead of working it out again. Checked on a production
  build under `vite preview`: the Contact page's feedback posted to
  `localhost:5174/api/feedback`, with every request to onextap.com blocked
  and none attempted.
- **§7 item 25 designed** (not built): `docs/plans/completed/server-side-generation-charging.md`.
  One table of server-granted follow-ups, two atomic database functions,
  charging inside the generate route before the model call, and a rollout
  where `/api/credits/deduct` becomes a no-op so no old client is double
  charged. Four decisions for the owner at its end.
- **`docs/app-flow.md` rewritten** from the code for the website (§7 item 4
  done): entry points and arrival parameters, sign-in, My Profiles and the
  sync, Answer Studio, cover letters, Job Matches, the plan panel, settings,
  errors, stored state. The popup's flows were kept, with the autofill
  section-toggle gap re-checked (still ignored).
- **§7 item 20 fixed:** `web/404.html`, on the company pages' frame, built to
  `dist-dashboard/404.html`, which Vercel serves for unknown addresses. Seen
  on a production build at desktop and phone width; an e2e test added.
- `HANDOVER.md` §9 gained the deploy section (Vercel variables, the
  extension's allowed domains, Supabase and Dodo URLs, the order).
- `npm test`: 564 pass, 0 fail, 2 skipped.

Committed as `f692a42`, and pushed.

### Checkpoint 5 (2026-10-06, session 2): password reset, sign-up name, draft ceiling — handed over

The owner's answers at checkpoint 4:

- **Item 25** (server-side charging): **not now**. The design stays in
  `docs/plans/active/`, and the item stays open.
- **Build before deploying:** forgot password (item 15), a generation rate
  limit, a name on sign-up (item 16).
- **Then hand over.** This is the last checkpoint of this session; the next
  starts on the other machine (§9).

Done:

- **Forgot password (§7 item 15 fixed):**
  - The sign-in window has "Forgot password?" under the password, which turns
    it into a request for a reset link (the email alone). `src/auth.js`'s new
    `requestPasswordReset()` calls Supabase's `resetPasswordForEmail` with
    `redirectTo = <site>/reset-password/`. The window says the same whether
    or not the address has an account, and puts Supabase's "only request
    this after N seconds" as "Wait a minute before asking for another link."
  - `/reset-password/` (new; `web/reset-password/`,
    `web/src/pages/reset-password/`, on the company pages' frame with the
    sign-in window's card) reads the recovery hash before Supabase's client
    takes it, asks for the new password held to the sign-up rule (now shared:
    `web/src/features/login/password-rule.js`), and sets it with the new
    `updatePassword()`. No link, a refused link or a dead session: it says so
    and offers `/?reset=1`, which opens the window on the reset request.
  - A reset link that lands on the site root or the dashboard is sent to the
    reset page (the forwarding script in `web/index.html`; the dashboard's
    boot), so it never becomes a plain sign-in that skips the new password.
  - Supabase needs `<site>/reset-password/` on its Redirect URLs (§9).
- **A name on sign-up (§7 item 16 fixed):** optional, in sign-up mode only;
  it becomes the account's `full_name`, which the dashboard greets by.
- **The hourly ceiling on AI drafts** (new; it softens the quota side of §7
  item 25, not the charging): `server/generateLimit.js`, counted in the
  generate route after validation and before the model;
  `GENERATE_LIMIT_PER_HOUR` (default 30, Premium included); a 429 with
  `Retry-After` and "That's the limit of N AI drafts an hour. Try again in M
  minutes." It needs `supabase/migrations/006_generation_rate_limit.sql`
  (written, applied nowhere; ledger updated). **It fails open**: without the
  table it lets drafts through and logs one warning per instance, so the code
  can ship before the migration.
- **Verified:** 8 unit tests for the limiter; the real Express route run in
  a throwaway harness against local stubs of Supabase and Groq (with the limit
  at 2: 200, 200, then 429 with Retry-After and no model call; then, with the
  table missing, 200 and one warning); 9 e2e tests for the account flows
  (`web/tests/account.spec.js`; one of them first passed on words already in
  the markup and raced on the phone profile, fixed to wait for the card to
  show, then 108 of 108 over four repeats); screenshots of every new state at
  desktop and phone width.
- `npm test`: 572 pass, 0 fail. `npm run test:e2e`: 188 pass, 10 skipped,
  0 fail. Both builds pass.
- `CLAUDE.md`'s branching note no longer says "not pushed".

Still not verified anywhere: everything against real services (§7 item 2,
and §9's "check by hand"), now including the reset email itself.

### Checkpoint 6 (2026-10-09, session 3): the keys arrive, and they are production's

The owner added `.env` and `server/.env` on **this** machine (not another
one, as §9 expected); `server/data/cached_jobs.json` was already here.

- **They are the production values**, which the owner confirmed: the client
  `.env` sets `VITE_API_URL` and `VITE_DASHBOARD_URL` to
  `https://www.onextap.com`, and `DODO_PAYMENTS_ENVIRONMENT` is `live_mode`.
  No tracked file names the Supabase project, so that came from the owner,
  not the repo.
- **The owner's choice:** test against a **dev Supabase project with Dodo in
  test mode**, as §9 planned. Nothing ran against production or any real
  service this session: no sign-in, query, migration, model call or server.

Done, offline:

- `npm test`: 572 pass, 0 fail, 2 skipped (the opt-in LLM evals). Checked
  first that it cannot reach a real service: nothing under `test/` loads
  `server/.env` (only `server/index.js` imports `load-env.js`), and the evals
  need `RUN_LLM_EVALS=1`.
- Both builds pass with the keys in place, and neither carries a server
  secret: each of the nine secret values in `server/.env` was searched for
  across all 54 files of `dist/` and `dist-dashboard/`, and none was found
  (CLAUDE.md rule 7).
- **`dist/` is now a production-configured extension** (its API is
  `https://www.onextap.com`). Rebuild it with the dev values before loading
  it unpacked for testing.
- **e2e flake fixed**: `pages.spec.js` › "holds the page still while it is
  open" failed about once in 80 runs. Probed: the page had already scrolled
  (653 or 227 px) when the click returned, and the wheel then moved it 0 px;
  a DOM click never scrolled it (40 of 40). Playwright retries a click on the
  button while it is still rising in, and the retry scrolls it into view
  (top-aligned: 653; centred: 227). The window held the page all along. The
  test now waits for the window to open and compares with where the page
  stood then: 160 of 160 over 20 repeats, and it fails (moved 800–900 px)
  with the hold disabled.
- `npm run test:e2e`: 188 pass, 10 skipped, 0 fail.

Found in the key files, for the swap to dev values:

- `server/.env` has no `CLIENT_URL`. CORS is unaffected
  (`http://localhost:5173` is always allowed), but a checkout returns to
  `https://www.onextap.com/dashboard/`.
- `ADZUNA_COUNTRIES` and `INGEST_SWEEP_PAGES` are each set twice; dotenv
  keeps the last (so `INGEST_SWEEP_PAGES=2`).
- `npm run dev` and the `web` preview configuration read `.env`, so with
  these values the local dashboard calls the **live** API, which runs
  `main`'s code, not this branch's.
- Do not park the production files in the repo as `.env.production` or
  `.env.production.local`: `vite build` runs in production mode and would
  load them over `.env`. Keep them outside the repo.

Waiting on the owner: the dev project and Dodo's test mode (§9's
"Accounts and settings"). Then, in `.env`: the dev project's URL and anon
key, `VITE_API_URL=http://localhost:3001`,
`VITE_DASHBOARD_URL=http://localhost:5173`. In `server/.env`: the dev
project's URL and service-role key; the Dodo test key, webhook secret and
product id; `DODO_PAYMENTS_ENVIRONMENT=test_mode`;
`CLIENT_URL=http://localhost:5173`. The Groq, Gemini, Resend and Adzuna
keys belong to no project and can stay, but every call spends their real
quota, and while `OPIK_API_KEY` is set Opik keeps a trace of each
generation, test resumes included (CLAUDE.md rule 8). After that: bootstrap
the dev project (`schema.sql`, `002`, `006`, recorded in the ledger), then
§9's "check by hand".

### Checkpoint 7 (2026-10-09, session 4): the extension, loaded, against stubs

Picked up from checkpoint 6. `.env` and `server/.env` are unchanged (still
production's, dated 27 Sept) and nothing new is on `latest`, so the
real-service run is still waiting on the dev project. Nothing ran against a
real service this session either.

Done, offline:

- **`npm run test:e2e:extension`** (new): the extension built with addresses
  that cannot resolve (`web/tests/extension-build.js`, into a temp folder,
  never `dist/`), loaded unpacked in Chromium, beside the website on
  `localhost:5173` (`web/playwright.extension.config.js`, which refuses to
  reuse a server already there, since that one is probably `npm run dev` on
  the real `.env`). The account and the API are the existing stubs, set on
  the whole browser context. Two tests (`web/tests/extension.spec.js`):
  - **Profile sync and autofill (§7 item 1):** save on the dashboard opened
    with `?extensionId=`; "Saved and synced to the extension"; the worker's
    store holds it; the popup opens and makes its own store; a second edit
    on the dashboard; the popup's "Autofill Application" fills a form with
    the edit. **Against the old worker** (writing `user_profile` only), the
    same steps fill the stale first name ("Ada", not "Augusta"): the
    original bug, through the product. It passes with the fix.
  - **The popup's cover-letter credits (§7 item 8):** paid, free re-run at
    zero credits, then refused before any AI call, and the allowance kept
    on the template in `chrome.storage.local`. It needs a session put in
    place by hand, because of the next point.
  - 10 of 10 over five repeats.
- **Found: the popup has no way to sign in (new §7 item 27).** After a
  sign-in on the website, the extension's storage holds no Supabase session,
  and the popup's "Personalize" button is greyed out with no word of why
  (probed, with a screenshot). Nothing in the popup calls `signIn` or
  `signInWithOAuth`; the website's session is in the website's
  `localStorage`. Pre-existing: at `bae4abc` the only caller was the old
  dashboard rendered inside the extension at `?mode=dashboard`, which no
  button opened. So checkpoint 3's popup credit rule works but no user can
  reach it. And if the published version (1.0.2; this entry said v1.0.3) matches `bae4abc`, its popup cannot
  personalise at all, rather than for free as §6 said (corrected there and
  in `docs/app-flow.md`).
- Playwright's full Chromium (extensions do not load in the headless shell
  the other suites use) would not start from its install folder on this
  machine: Windows' "side-by-side configuration is incorrect", though the
  folder is complete. A copy of the folder elsewhere ran, so the spec takes
  `E2E_CHROMIUM_PATH` (§9).
- `npm test`: 572 pass, 0 fail, 2 skipped. `npm run test:e2e`: 188 pass,
  10 skipped, 0 fail (it skips the new spec, which needs the extension).
- Stale lines fixed: §8 said nothing was pushed; §6 and §9 described the
  popup's credits as live.

Waiting on the owner: item 27 (what the popup should do), and still the dev
project for the real-service run.

### Checkpoint 8 (2026-10-09, session 4): the popup sends cover letters to the dashboard

The owner's answers at checkpoint 7:

- **Item 27:** option a), done below.
- **Keys:** asked where they go. The answer, as given: back up the
  production `.env` and `server/.env` outside the repo, then in `.env` the
  dev project's URL and anon key, `VITE_API_URL=http://localhost:3001`,
  `VITE_DASHBOARD_URL=http://localhost:5173`; in `server/.env` the dev
  project's URL and service-role key, Dodo's test-mode key, webhook secret
  and product id, `DODO_PAYMENTS_ENVIRONMENT=test_mode`, and a new
  `CLIENT_URL=http://localhost:5173` (checkpoint 6 has the reasons). Not in
  place yet when this checkpoint closed.

Done:

- **The popup's Cover Letter tab, signed out** (which is everyone, item 27):
  in place of the target fields and "Personalize", it says personalising is
  on the dashboard, with "Personalize on the dashboard", which opens
  `/dashboard/?extensionId=<id>&view=cover`. Versions saved there sync back
  and show under "Saved versions" with "Fill". Shown with or without
  templates. The signed-in path is unchanged and kept for a later sign-in.
  `src/components/shared/CoverLetterPanel.jsx` (whose header no longer
  claims the dashboard uses it), `PopupView.jsx` (the user is `undefined`
  while the session is checked, so a signed-in popup does not flash the
  notice), `OnextapDashboard.jsx`.
- **A new test** in `web/tests/extension.spec.js`: website sign-in, a
  profile, the popup's notice and no "Personalize", its button opening the
  dashboard's Cover Letter workspace with the extension's ID, a paid
  personalisation and "Save version" there, then the popup's saved version
  filling a form's cover-letter field.
- **Found (new §7 item 28):** a template made in the popup is replaced at
  the next dashboard save, since the sync files the dashboard's list over
  the extension's. A side effect of checkpoint 2's fix, unreleased. Options
  for the owner there; the sync was not touched (CLAUDE.md asks first).
- **A flake fixed in the checkpoint 7 test:** it filed a profile while the
  freshly opened popup was still in its first-run setup, which writes an
  empty store from an earlier read and could undo it (2 of 36 runs). It now
  waits for the popup to settle: 24 of 24 runs of that test after.
- `dist/` rebuilt (still with the production `.env`); the new button is in
  the popup bundle, and none of the 9 server secrets are.
- `npm test`: 572 pass, 0 fail, 2 skipped. `npm run test:e2e:extension`:
  15 of 15 over five repeats. One Chromium launch in about a hundred this
  session hung until the test timed out, before any test code ran: the copy
  of Chromium on this machine, not the tests.
- Docs: `docs/app-flow.md` §2 and §6 (a flow chart of the round trip),
  CLAUDE.md, AGENTS.md, README.md.

Waiting on the owner: item 28, and the dev keys.

### Checkpoint 9 (2026-10-10, session 5): real services, on a dev project

The owner's answers at checkpoint 8:

- **The dev keys:** in place. A separate dev Supabase project and Dodo in
  test mode, as checkpoint 8 laid out; the production files are backed up
  outside the repo. `OPIK_API_KEY` blank, so no generation is traced.
- **Item 28:** not answered. It concerns the unreleased extension only, and
  the owner since said no new release is planned (below), so it waits on
  that.
- **New instruction:** the website has to plug into the extension already on
  the Chrome Web Store (1.0.2; this entry said 1.0.3). No new extension release is planned (whether
  a minimal 1.0.4 is ever published is left open, below). The popup
  cover-letter check (§9) was dropped for that reason.

Done:

- **Keys checked without printing them** (parsed with `server/node_modules/dotenv`,
  pass/fail only): both files point at the same project, which is not the one
  built into the production bundle; anon key in `.env`, service-role key in
  `server/.env`; `test_mode`; `CLIENT_URL` set. Groq's `openai/gpt-oss-120b`
  and fallback, and Gemini's `gemini-2.5-flash`, all answer to these keys.
- **Dev project bootstrapped by the owner** (`schema.sql`, `002`, `006`) and
  probed: all seven tables answer, `job_listings` has `004`'s columns.
  Recorded in `supabase/migrations/README.md`, "Dev project".
- **Job pool:** one ingest (`X-Cron-Secret`), 1,751 real listings from seven
  sources, no errors; `ALLOW_CACHE_SOURCE=false`, so no fixtures.
- **Dodo's webhooks reach the local API through a Cloudflare quick tunnel**
  (`cloudflared tunnel --url http://localhost:3001`; §9 has the setup). The
  server log caught two setup slips: an endpoint URL ending `/api/webhookx`
  (every event a 404) and a webhook secret with a stray character (every
  event "Base64Coder: incorrect characters for decoding", which is the secret
  failing to decode, not a bad signature).
- **§7 item 2 run for real, against the dev project.** All pass: email
  sign-up with confirmation (the profile row, the name, 3 credits), the
  greeting by name, resume upload (Gemini, a fictional test resume), Answer
  Studio generate (1 credit) and a free improvement, the hourly ceiling
  (`GENERATE_LIMIT_PER_HOUR=2`: the third draft refused, no credit, the
  Supabase-backed limiter, no "unavailable" warning), Job Matches rank (19
  scored by the model), cover-letter credits (charge, free re-run, a changed
  description charges again), `__onextapIssues()`, Dodo test checkout →
  webhook → Premium, the billing portal, Switch to Standard → the end date →
  Keep Pro, profile sync with the **local** build loaded (the owner), forgot
  password with a real inbox (the owner), delete account (the auth user, the
  profile and credit rows gone; the linked Dodo subscription cancelled
  first). Not tried: Google sign-in.
- **Fixed: "Explain my fit" failed every so often** with a 502 and the raw
  "Unterminated string in JSON". Its 2,048-token cap is shared with
  `gpt-oss-120b`'s hidden reasoning (measured: 1,061 reasoning tokens, 1,947
  of 2,048 used), so a longer reasoning cut the JSON short. The caps are now
  4,096 (analysis) and 3,072 (tailoring); an unparseable reply says "came
  back incomplete … no credit was used"; a Groq reply that hits its cap is
  logged (`server/jobs/rank.js`). Checked in the dashboard on a Pro account:
  200 in 7.6s, no cap warning, no charge. Its one-credit charge on a free
  account was not re-checked after the fix (the failure before it charged
  nothing, as designed).
- **Fixed: one account, one subscription** (new §7 item 30, the owner's
  go-ahead). The two test checkouts made two Dodo subscriptions, because
  checkout refuses an account only once it is Pro, and it turns Pro when the
  first webhook lands. The second outlived the account's deletion. Now:
  webhooks ignore events for a subscription that is not the account's own; a
  second subscription is cancelled as it activates (its payment refunded by
  hand, the log names both); `DELETE /api/account` cancels every billable
  subscription of the account, not only the linked one; and the dashboard,
  back from a paid checkout, shows "Payment received … no need to pay again"
  in place of "Upgrade" for 15 minutes. `server/subscriptionGuard.js` with
  `test/server/subscriptionGuard.test.js`. **Not yet tested with a real
  double checkout** (steps in §9).
- **Fixed: a misleading ERROR on every Pro account's deletion.** Dodo's
  `subscription.cancelled` lands after the profile is gone, and was logged as
  "Failed to cancel subscription"; now an info line. Checked with a real
  webhook. `updateProfile()` keeps PostgREST's error code for this.
- **Both test subscriptions cancelled** (one by the deletion, the stray one
  through Dodo's API). The test account is deleted.
- **Audited: does this branch plug into the store extension?** Read-only,
  against `main` as the stand-in for the store build, then taken to be 1.0.3
  (`main`'s manifest version, unchanged since `9b01adb`; the store build
  itself was not unpacked, and is in fact 1.0.2). Compatible:
  every API call the extension makes, the popup's dashboard links, resume
  upload through the worker, CORS, the extension ID. **Not compatible: item
  1**, the profile sync, and the website cannot work around it (the store
  worker has no message that writes the store the popup reads; confirmed
  for 1.0.2 while planning). Also found:
  item 29 (`?extensionId=` trusted) and item 31 (resume upload goes through
  the extension).
- `dist/` rebuilt with the **dev** values: it points at `localhost` and the
  dev project now, not production. None of the server secrets are in it.
- `npm test`: 577 pass, 0 fail, 2 skipped. The e2e suites were not run.
- Smaller things seen, not fixed (item 32): Answer Studio's "Improve" left a
  draft with more unbacked claims than before (1 → 4, all flagged); Job
  Matches lists "HTML" as missing beside a matched "HTML5"; a rank took 27s
  where the page says 5-20.

Waiting on the owner:

- **Item 1 with the store extension:** the website-side options a) stop
  claiming "synced to the extension", b) item 29, c) item 31; and whether a
  minimal 1.0.4 (the sync fix only) is ever published.
- **A real double checkout** (§9) to test item 30.
- **Item 28**, if an extension release happens.

### Planning (2026-10-16, session 6): the rest, in batches

No code changed. The owner was interviewed on everything still open, and the
answers became `docs/plans/completed/completion-plan.md`: seven batches (B0 to
B6), one session each, ending deploy-ready. Its §1 is now the decision
record. It supersedes the "Waiting on the owner" list above: a 1.0.4 is built
and tested, and submitting it is decided later; items 1a, 28a, 29b and 31c
are in; item 25 is in, as designed; production, `main` and the store are not
touched.

- **Found: the live store version is 1.0.2, not 1.0.3.** Google's update
  service and the copy installed in the owner's Chrome agree. Its worker
  behaves as item 1 describes, and answers unknown messages with "Unknown
  action". Everything this file says about "store 1.0.3" means 1.0.2; batch
  B0 corrects those lines (plan §2).
- **Next:** batch B0. Open a new session and paste: `Run batch B0 of
  docs/plans/completed/completion-plan.md.`

### Checkpoint 10 (2026-10-16, session 7): B0, baseline and guardrails

Batch B0 of the completion plan: a known-green start, and checks that make
the parallel batches safe. Two builders (B0-A ESLint, B0-B rule tests),
merged, reviewed (`code-review` at high) and audited (every acceptance
criterion passed).

- **ESLint, `npm run lint`** (`eslint.config.js`, flat, ESLint 9):
  correctness only. Globals per runtime (page + `chrome` for `src/`, `web/`,
  `public/`; service worker for `extension/`; node for the rest).
  `no-console` is an error outside the four loggers, `scripts/` and the e2e
  probe tools, which enforces rule 11. Every error fixed without changing
  behaviour: unused imports and variables, three dead duplicate constants in
  `server/index.js`, needless regex escapes, duplicate keys in a test, and
  the two raw `console.warn` calls in `web/src/app/mount.js` and `stage.js`,
  now through the logger. One warning stays:
  `src/components/shared/CoverLetterPanel.jsx:127` (`exhaustive-deps`), a
  mount-only effect that is deliberate.
- **Rule tests, `test/rules/`** (83 new tests): rule 4 (the webhook is
  before `express.json()` and raw-parsed, read from the real router stack),
  rule 5, rule 7 (no secret-looking `VITE_*` name in code, HTML or
  `.env.example`, untracked files included), rule 9 (`scrapeJobPage()` linted
  standalone and run in a bare `vm`), rule 10, and a **route inventory**
  (`routes.snapshot.json`, 21 routes, each answering non-404) through
  **`test/server/harness.js`**. That harness imports the real app with
  `VERCEL=1`, dummy or deleted values for every env var `server/` reads,
  `ONEXTAP_SKIP_DOTENV=1` (new in `server/load-env.js`) plus a tripwire on
  dotenv, and guards on `fetch` and on every socket connect, so it never
  reads `server/.env` and never reaches a service. Each test was shown to fail
  on a deliberate break, then reverted.
- **Scraper drift found and resolved (rule 5).** The two scrapers differed:
  `content.js`'s extra school / university / essay selectors were
  deliberate, but five LinkedIn selectors had only reached `background.js`.
  Both now open with one identical `SELECTORS` literal. The `*Academic` keys
  are read only by `scrapePageContext()`, so the job-page scraper can't take a
  "school" class for the employer. `scrapeJobPage()` behaves exactly as
  before (the Auditor ran both versions on 20,000 random pages: no
  difference). `scrapePageContext()` gains the five LinkedIn selectors, and on
  an exact tie in description length `#job-details` now beats
  `[class*=description]` (a test pins it).
- **The store is 1.0.2: HANDOVER corrected** throughout (the top, §5, §6
  item 5, §7 items 1, 12 and 31, §9, and the older log entries, which now say
  what they had said). Checked on the store copy itself: 1.0.2 opens
  `https://www.onextap.com?extensionId=<id>`, and its `externally_connectable`
  includes `localhost:5173`.
- **e2e caches** in `%USERPROFILE%\onextap-e2e` (Chromium, and the store
  1.0.2 with `_metadata` removed). Not `%LOCALAPPDATA%`, as the plan first
  said: Chromium fails with the side-by-side error in any folder directly
  under it, and starts from `%USERPROFILE%` or `%TEMP%`.
- **Dependencies:** six dev dependencies (eslint 9.39.5 and friends). The
  lockfile adds 170 packages and moves five shared transitive ones up by a
  patch (`hasown`, `side-channel`, `side-channel-list`, `es-object-atoms`,
  `is-core-module`).

**Verified:** baseline before any change: `npm test` 577/0/2,
`npm run test:e2e` 188 pass / 10 skipped, `npm run test:e2e:extension` 3
pass (the first e2e runs since checkpoints 5 and 8). After: `npm run lint` 0
errors / 1 warning; `npm test` 660 pass, 0 fail, 2 skipped; both builds;
`test:e2e` 188 / 10 skipped; `test:e2e:extension` 3 of 3; `npm run
server:dev` answers `/api/health` 200 with an `X-Request-Id`. The built
`scrapeJobPage()` in `dist/` was also run standalone in a `vm`, by hand.

**Not verified:** nothing against a real service (none was needed).
Accepted from the review, not fixed: `ONEXTAP_SKIP_DOTENV=1` skips
`server/.env` without a log line; rule 9 is tested on the source, not the
minified bundle (checked by hand this once); the harness blocks connections
but not DNS lookups.

**Owner's answers at the checkpoint** (asked as open questions):
- The scraper change above (`content.js` gains the five LinkedIn selectors,
  and the tie-break moves): **kept**.
- Lint warnings to promote to errors: **none**; `exhaustive-deps` stays a
  warning.
- A pending 1.0.3 draft in the Chrome Web Store developer dashboard:
  **there is none**.

**Next:** batch B1. Open a new session and paste: `Run batch B1 of
docs/plans/completed/completion-plan.md.`

### Checkpoint 11 (2026-10-17, session 8): B1, server split, extension protocol v2, website fixes

Batch B1 of the completion plan. Three builders in worktrees (B1-A the server
split, B1-B extension protocol v2, B1-C website polish), merged A → B → C
with no conflicts, reviewed (`code-review` at high) and audited (every
acceptance criterion passed; item 21 partial, then fixed). The account's
usage limit stopped all three builders midway; they were resumed from their
transcripts.

- **`server/index.js` split, a pure move.** `index.js` is the 25-line
  entry (`load-env.js` first, the app from `./app.js`, listens unless
  `VERCEL`). `server/app.js` holds the middleware in the old order: CORS,
  request ids, `POST /api/webhook` with `express.raw` (registered on the app
  itself, because the rule 4 test reads the top-level stack), the 3 MB
  parse-resume parser, `express.json`, the routers, the error logger. Twelve
  routers in `server/routes/` (the largest, `jobRank.js`, is 376 lines),
  helpers in `server/lib/` (credits, dodo, gemini, errors, jobRoutes), prompt
  text in `server/prompts/` (`answerVault.js` with the Improve block,
  `resumeParse.js`). A line-by-line comparison with the old file, by the
  builder and again by the Auditor, found only wiring: imports and exports,
  `app.` → `router.`, file headers, three prompt wrappers. The route snapshot
  is unchanged; `test/server/routes.test.js` and `parses.test.js` read every
  server module; the logger test scans the new files (the same 15 call
  sites). There was no 404 handler, and none was added.
  `installProcessHandlers()` now runs after the route modules load (ESM
  order); they only build constants and the Dodo client.
- **Extension protocol v2** (`docs/extension-protocol.md`). The worker sends
  both channels through `extension/messages/registry.js`: one module per
  message, each naming who may send it. `site` is external, its origin
  checked against the manifest's own `externally_connectable` list, read at
  run time (so B3's release manifest narrows it). `popup` and `content` are
  internal, `sender.id` ours. `ONEXTAP_HELLO` answers `{version, protocol:
  2, capabilities: ['profile-sync']}` to the site and the popup. 1.0.2's four
  messages answer exactly as before (pinned by tests written before the
  refactor), but who may send them narrowed from anyone on either channel to:
  `ONEXTAP_SYNC_DATA` and `PARSE_RESUME` the site only, `SCRAPE_ACTIVE_TAB`
  the site and the popup, `GENERATE_IMPROVED_ANSWER` the popup only
  (`main`'s website never sent it). An unknown message gets 1.0.2's words,
  "Unknown action: <kind>" (this branch's worker said "Unknown request").
- **The website's side**, `src/extensionClient.js`: `getExtensionInfo()`
  (current / legacy / absent, 1.5 s), `syncProfileToExtension()`, and
  `resolveExtensionId()` (item 29). My Profiles' status after a save:
  current, "Saved and synced to the extension"; legacy, "Saved — the
  extension is out of date: update it", linking to the store, and the sync
  still sent; absent, "Saved on this device" (item 1, option a). Resume
  parsing always goes to the API (item 31).
- **Website copy (item 14), the scoring label (21), the session key (23),
  `src/index.css` (19):** §7. The copy, before → after:
  - Showcase, Mapping tab: "A field Onextap has not seen before gets mapped
    once, then fills itself everywhere after that." → "Fields are matched to
    your profile by their labels. One it does not know waits for you, until
    you name it once."
  - Its steps: "unmapped: notice_period" → "no match: visa_status"; "A form
    asks for something Onextap has not met before. It is flagged rather than
    quietly skipped." → "A form asks for something your profile does not
    cover. Onextap leaves it empty rather than make something up."; notes
    "Flagged, never guessed" / "Shown before anything fills" → "Left for you
    to fill" / "What you typed stays put"; "Map it once" (notice_period → 4
    weeks) → "Name it once" (custom field: Visa status); "Point the field at
    the answer it belongs to. One click, and only the first time you see it."
    → "Add it to your profile as a custom field, named the way the form prints
    it, with your answer."; notes "One click to bind it" / "First time only" →
    "Set up on the dashboard" / "Named as forms label it"; "It sticks"
    (remembered · every board) → "It fills from then on" (matched by label ·
    any board); "Every future application carrying that field fills itself,
    whichever board is asking." → "Any later form whose field carries that
    label gets your answer, whichever board is asking."; "Applies on boards you
    have not seen" → "Works on boards you have not seen"; "learned once" →
    "set once"; "The mapping list only ever grows, so the second application
    is always faster than the first." → "Each custom field you add is one less
    box to type, so the next application asks less of you."; notes "The list
    only ever grows" / "No second setup" → "One entry per question" / "Edit or
    remove it any time"; the small window "notice_period / unmapped, ↳ fills
    with / 4 weeks" → "visa_status / left empty, ↳ custom field / Citizen".
  - Showcase card: "Handles fields it has not seen" → "Leaves unknown fields
    to you".
  - FAQ: "A field it hasn't met before is flagged, never guessed." → "A field
    it doesn't recognise is left empty for you; add it to your profile once
    and it fills from then on."; "Priority support and early access come with
    it." → "Everything else, autofill included, is free either way."
  - Pricing, Premium: "Priority support and early access" → "The same AI
    models as Free".
  - About: "Learn the form once. Fill it everywhere." → "Write it once. Fill
    it everywhere."; "A field it has not met before is flagged, never guessed
    — map it once and it fills itself on every board after that." → "A field
    it does not recognise is left empty for you — add it to your profile once,
    named the way forms print it, and it fills on every board after that."
  - Form fields: "Onextap learns the mapping once and reuses it everywhere."
    → "Onextap reads the labels and fills them from one profile."
  - Job Matches: "Scoring 30 of 30 jobs" → "Scoring the closest of N jobs in
    the pool" (no filter applied) or "Scoring the closest jobs in the pool";
    its note loses "The count is an estimate;".
- **From the review, fixed:** a handshake that only timed out (a service
  worker still waking) no longer skips the sync; the sync waits at most 10 s,
  so Save can't hang; the scoring label stops quoting the pool's size while a
  filter narrows it, and moved to a pure module with a test. **From
  integration:** the website e2e config ignored only `extension.spec.js`, so
  with `E2E_LEGACY_EXTENSION_PATH` set it also ran the legacy spec under its
  own projects (6 failures); it now ignores both. **Accepted, not fixed:** the
  session key is still derived rather than shared (a B3 candidate); the new
  unit tests that load `src/` need Node 22.15+ (`module.registerHooks`) and
  skip on older Node, while the README says 21+ for `npm test`.
- **Docs:** CLAUDE.md (rule 4 now names `server/app.js`; the extension e2e
  line), `docs/repo-structure.md`, `backend-schema.md`, `trd.md`,
  `app-flow.md`, `web/dashboard/README.md`, and the comments that named
  moved code.

**Verified:** baseline before any change: lint 0 errors / 1 warning;
`npm test` 660/0/2; `test:e2e` 188 / 10 skipped; `test:e2e:extension` 3.
After: lint 0 errors / 1 warning (the same); `npm test` 741 pass, 0 fail, 2
skipped; both builds; `test:e2e` 197 pass, 10 skipped, 0 fail (B1-C's three
new tests on three projects); `test:e2e:extension` 6 of 6: the 3 as before,
plus 3 `legacy` tests against the real store 1.0.2 (unpacked, stubbed API,
the site on localhost). `npm run server:dev` answers `/api/health` 200 with
an `X-Request-Id` (checked before the review fixes, which touched only a
comment on the server; the harness tests import the app after them). One
phone-Chromium failure in `dashboard.spec.js:27` in the first run after the
merge (the tap hit a link while the sign-in button was still moving, with the
stray legacy runs loading the machine) passed 5 of 5 on repeat and in both
later full runs.

**Not verified:** nothing against a real service (none was needed). The Job
Matches label in a browser: no e2e covers Job Matches. The content script
sends nothing yet, so its sender kind is tested only in unit tests.

**Owner's answers at the checkpoint** (asked as open questions):
- The website copy above: **kept, except that the site no longer says
  Premium uses the same AI as Free.** Premium's pricing card drops "The same
  AI models as Free" (it now has five bullets, like Free's), and the FAQ's
  Premium answer drops "It's the same AI as Free, without the credit count."
  The stage e2e checks neither comes back.
- The four claims left as they were (§7 item 14): **stay as they are**, the
  owner's product call.
- The narrowed senders: **kept.**

**Next:** batches B2 and B3, in either order or both at once (the plan's B3
note). Open a new session and paste: `Run batch B2 of
docs/plans/completed/completion-plan.md.`

### Checkpoint 12 (2026-10-17, session 9): B2, server-side charging, billing hardening, AI quality

Batch B2 of the completion plan. Three builders in worktrees (B2-A charging,
B2-B billing, B2-C AI quality). The account's usage limit stopped all three
early again; they were resumed from their transcripts (A and C had saved
nothing yet and started over). Merged A → B → C: C's call site in
`server/routes/generate.js` merged without a conflict on top of A's rewrite,
and was checked by hand. Reviewed (`code-review` at high, 8 findings) and
audited (every money-path criterion passed; three partial). The confirmed
findings went back to the builders, and the gate was re-run on the result.

- **Server-side charging (§7 item 25, D7).** `supabase/migrations/007_generation_charges.sql`:
  `generation_allowances` (one row per charge: the follow-ups it granted, and
  the receipt a refund needs), `spend_generation()` (a granted follow-up, else
  Premium, else `update profiles set credits = credits - 1 where … credits >
  0`, the audit row and the allowance in the same transaction) and
  `undo_generation()` (deletes the receipt and gives the credit back, at most
  once; or gives a follow-up its use back). Service role only, re-runnable;
  `schema.sql` ends with the same statements (a test holds them equal). The
  spend rules sit behind a store (`server/lib/generationSpend.js`: Supabase
  over RPC, and a memory copy for tests). `POST /api/answer-vault/generate`:
  a well-formed request, then the hourly cap, then the spend, then the model,
  and the spend undone if the generation fails (an upstream error, an
  incomplete answer, an answer cut off at the limit). Out of credits is 403
  and the model is never called; 007 missing is 503 with an error log naming
  the file. The body takes `kind` (`answer` or `cover_letter`; an unknown one
  is 400) and `allowanceId`; the response gains `charge: {charged, premium,
  allowanceId, followUpsLeft, credits}`. A client that sends no `kind` (the
  published popup, a cached page) is charged as an answer with no follow-ups,
  and its later `POST /api/credits/deduct` is a no-op that answers with the
  balance: charged once, never free. "Explain my fit" spends through the same
  function (kind `explain`, a receipt with no follow-ups), still after its
  analysis, and its refund takes the charge it gives back. Nothing in
  `server/` reads a balance and writes it back (a routes test pins it).
- **The dashboard** (`answer-studio.js`, `cover-letter.js`) sends `kind` and
  the allowance id, keeps the server's id on the saved answer or template
  (`aiAllowanceId`, with the old counters as a display mirror), and takes the
  balance from `charge`, `Number.isFinite`-guarded. Answers and templates
  saved before this show no free follow-ups: the server never granted them. A
  cover letter's re-run is keyed, on the server and the page alike, to
  `applicationKey()` of the job description without its "Organization:" and
  "Role:" lines, so editing the company or role is still the same application
  (`src/coverLetterCredits.js`'s rule; the server now imports that module,
  `docs/repo-structure.md`).
- **Billing hardening (§7 item 30, D8):** race-proof linking and the on-hold
  replacement, as §7 item 30 now says. Beyond the spec: replacement also
  covers paused, past due and pending; an activation the webhook could not
  finish (a duplicate Dodo won't cancel, a database error, the link moving
  three times, Dodo unreachable on a re-read) answers 500 so Dodo redelivers,
  where it used to log and answer 200; an activation naming no subscription is
  ignored. No migration was needed (no 008).
- **AI quality (§7 item 32):** the Improve guard, versioned skill names and
  rank timings, as §7 item 32 now says.
- **From the review and the audit, fixed:** the Improve rule and guard ran on
  cover letters too (the draft there is the template) and forbade naming the
  company the letter is for: now Answer Studio's Improve only, and the target
  organisation and role may be named; the retry had no time bound (charging
  now comes first, so a client that gives up is charged): no retry after 30 s,
  a 15 s timeout on it; on a re-read after a lost link write, a Dodo lookup
  failure linked over the winner: it now answers 500; the re-run key had
  started including the company and role; route tests added for the refund
  after an incomplete or cut-off answer and for the retry being charged once.
  **Lead glue:** `server/.env.example`'s rank-model line in the code's order;
  the e2e stub keys a re-run as the server does.
- **Accepted, not fixed:** see the open questions, and §7 item 25's "Left
  open". The guard repeats the route's temperature and length floor (a
  maintenance cost only). `undo_generation()`'s follow-up branch has no
  ceiling; only the server calls it, once per failed request. The re-run key
  is a 32-bit hash (a crafted collision buys one re-run).
  `GET /api/verify-premium` reads and then writes `is_premium` (pre-existing,
  outside B2): in an unlucky interleaving with the on-hold replacement it
  could switch Pro off until the next event.
- **Deviations from the design document**
  (`docs/plans/completed/server-side-generation-charging.md`): the migration is
  007 (006 was taken); a third kind, `explain`; both functions take a
  description for the audit row and raise `no_profile` and `bad_kind`; the
  stored field is `aiAllowanceId`; `charge` has a `premium` field and drops
  `allowanceId` once no follow-ups are left; deduct no longer answers 403 at
  zero (it charges nothing, so it answers with the balance); "Explain my fit"
  keeps check, run, charge, so with 007 missing it runs the analysis and then
  answers 503; the popup and the worker's `GENERATE_IMPROVED_ANSWER` were not
  touched (B3 owns the popup; §3 keeps the message).

**Verified:** baseline: lint 0 errors / 1 warning; `npm test` 741/0/2; keyless
evals 8 pass, 2 skipped. After: lint 0 errors / 1 warning (the same); `npm
test` 864 pass, 0 fail, 2 skipped; the keyless evals unchanged; both builds;
`test:e2e` 200 pass, 10 skipped, 0 fail; `test:e2e:extension` 6 of 6 (3
`extension`, 3 `legacy` against store 1.0.2), the popup test now asserting
that an old client's personalisations are each charged once by the server;
`npm run server:dev` answers `/api/health` 200 with an `X-Request-Id`. All of
it run twice: after the merge, and again after the review fixes.

**Not verified:** nothing against a real service, by design (B4). Migration
007 is applied nowhere: until it is, generation and "Explain my fit" refuse
with a 503 on any project running this server, the dev project included
(`supabase/migrations/README.md`). The concurrency guarantees rest on the SQL
(one conditional statement each) and on the memory store's tests, not on a
real database. The 27 s rank's cause is inferred from the code, not measured.

**Open questions at the checkpoint:**
1. The deviations from the design document above: accept them?
2. B2-B's additions beyond the spec: replacing paused, past-due and pending
   subscriptions as well as on-hold ones, and answering 500 so Dodo
   redelivers an activation the webhook could not finish (a change to webhook
   handling).
3. `kind` comes from the client, so a modified client can buy up to four
   generations with one credit by sending cover letters as answers. Accept
   (bounded, and under the hourly cap), or tie an answer's improvements to
   its question?
4. When Dodo can't be asked about the linked subscription on the first read,
   the new one still links (checkpoint 9's rule, kept). Keep?

**Owner's answers at the checkpoint:**
1. The deviations: **accepted, except one: "Explain my fit" charges before
   its analysis**, like Answer Studio (spend first, then the model, the
   spend undone if the analysis fails), instead of check, run, charge. So
   two clicks holding one credit can't both run the model, and with 007
   missing nothing runs. Added to batch B3 as the server-only work package
   B3-D, so B4 checks it against real services.
2. B2-B's additions: **both kept** (the wider replacement and the 500).
3. Cover letters sent as answers: **accepted** as a known gap (§7 item 25).
4. Linking when Dodo can't be asked on the first read: **kept**.

**Next:** batch B3 (now with B3-D). Open a new session and paste: `Run batch
B3 of docs/plans/completed/completion-plan.md.` B4 applies migration 007 to the
dev project before anything else.

### Checkpoint 13 (2026-10-18, session 10): B3, extension 1.0.4

Batch B3 of the completion plan. Four builders in worktrees (B3-A the
job-page button and the handoff, B3-B the popup and the wipe, B3-C release
tooling, B3-D "Explain my fit" spends first). Merged D → C → B → A. Both A and
B added worker messages, so the registry, its routing test and the protocol
table conflicted; the lead resolved them. B3-B was sent back once before its
merge. Its first version had the service worker import the stores to read
their key names, which pulled storage, matching and logger code into the
worker (16.9 KB + 7.3 KB, now 9 KB + 0.4 KB). Reviewed (`code-review` at
high, 6 findings) and audited (every criterion passed except the CLAUDE.md
line, done at close-out; two partial). The fixes went back to the builders,
and the gate was re-run on the result.

- **The job-page button (D2 to D4).** When the popup opens on an http(s)
  page (`MOUNT_COVER_BUTTON`) and after Autofill, `public/content.js` mounts
  one "Customize cover letter" button under a cover-letter field. The field
  is found by `FILL_COVER_LETTER`'s keyword pass. Its fallback (the largest
  empty textarea) is left out here: it would put a button under any textarea.
  - The host is appended to `<body>` (`position: fixed`, closed shadow root,
    text only).
  - It follows the field and hides when the field is hidden, disabled or
    read-only, sits in a modal dialog or popover, or has a fixed or sticky
    element over its spot.
  - Top frame only, never on the Onextap site, and gone until reload once
    dismissed (×).
  - A click reads the company and description (`scrapePageContext()`) and
    the role (a new `scrapeRole()`, the button's only), then sends
    `OPEN_COVER_CUSTOMIZER`. That is content-script only, top frame only.
  - The worker keeps the job sanitised in `chrome.storage.session` under
    `coverHandoff:<uuid>` (markup stripped; capped at 120 / 160 / 20,000;
    http(s) `url` only) and opens `/dashboard/?view=cover&handoff=…&extensionId=…`
    next to the job's tab.
  - The dashboard keeps the id in `sessionStorage` through sign-in and asks
    `GET_COVER_HANDOFF` (site only; one read; 30 minutes), but only of a
    `current` extension with `cover-handoff`. It fills company, role and
    description and says "Filled from the job page: check it before
    personalising". Expired and unreachable get plain messages of their own.
  - The letter goes back through the popup's Fill (D4).
- **The popup (D5, D6; §7 items 27 and 28).** The Cover tab is read-only:
  - templates;
  - saved versions, newest first, with Fill, and Open (read-only, with Copy
    and Fill);
  - "Manage templates on the dashboard".
  Upload, Add, Edit, Delete and the dormant signed-in AI path are gone
  (`FabricationNotice.jsx` deleted; `src/auth.js`, `src/coverLetterCredits.js`
  and the worker's `GENERATE_IMPROVED_ANSWER` kept). The baseline's one lint
  warning went with that code.
- **The wipe (§7 item 10, D10).**
  - `src/localKeys.js` lists every key Onextap writes to
    `chrome.storage.local`:
    - profiles and `user_profile`;
    - resumes;
    - the application type and the consent flags;
    - the Supabase session;
    - store 1.0.2's `onextap_tutorial_seen`.
  - The stores import their key from it, so each string exists once.
  - `src/supabaseClient.js` now names its `storageKey`, with supabase-js's
    default value, so no session moves (§7 item 23).
  - `ONEXTAP_WIPE_LOCAL` (site only, capability `wipe-local`) removes those
    keys.
  - The dashboard sends it after `DELETE /api/account` succeeds. The dialog
    says which case applies: cleared, kept by an old extension, or none here.
    If a promised wipe fails, a toast says so before the page goes home.
  - Deleting now goes home once. It used to navigate twice: the sign-out
    handler, then its own.
  - Not cleared: 1.0.2's `onextap_dark_mode`, in the popup page's own
    `localStorage`, which a worker cannot reach (not profile data); pending
    handoffs, which expire.
- **The worker and `src/`.** `docs/repo-structure.md` rule 2 has one
  exception now: the worker imports `src/localKeys.js` and
  `src/supabaseSessionKey.js`, both import-free.
  `test/extension/workerImports.test.js` holds that, and checks that
  `content.js` imports nothing.
- **Release tooling (D10's localhost item; §7 item 13).**
  - `extension/manifest.json` is 1.0.4.
  - `ONEXTAP_RELEASE=1` builds `dist-release/` with no localhost in the
    manifest. Dev builds are byte-identical.
  - `npm run build:release` runs five steps:
    1. The environment check: pass/fail per variable, never a value. It reads
       the env as the build does (Vite's `loadEnv`).
    2. The build.
    3. A scan for localhost, a `service_role` JWT, and secret key shapes and
       names.
    4. The manifest, against pinned lists.
    5. A zip with the system `tar`, and its SHA-256.
  - With the dev `.env` it refuses at step 1.
- **"Explain my fit" spends first (B3-D, the owner's answer at checkpoint
  12).** The order is now validate, spend (kind `explain`, no follow-ups),
  model.
  - Out of credits is 403, migration 007 missing is 503, both before the
    model.
  - A failed analysis gets exactly one refund.
  - The balance pre-check is gone.
  - Premium pays nothing.
  - The response shape is kept.
  - A server with no Groq key refuses before the spend.
  - The incomplete-analysis message now says the credit was given back.
- **From the review and the audit, fixed:**
  - the failed wipe was silent after the dialog had promised it;
  - 1.0.2's tour flag wasn't on the list;
  - a top-layer form got a button it couldn't show, and a field disabled
    without a size change kept its button (now a `MutationObserver`);
  - the release check called a publishable key's project verified;
  - Explain's message still said "no credit was used";
  - stale comments about the removed popup path;
  - CLAUDE.md's commands.
- **Lead glue:** the comments that still described Explain's old order; the
  merged protocol table and routing test; the protocol doc's test list.
- **Accepted, not fixed:**
  - The worker derives the dashboard URL itself: it can't import
    `src/config.js`.
  - The button hides under a sticky bar inside the same form.
  - It drifts off its field after a scroll on a page with a `transform` on
    `html` or `body`.
  - A field hidden by an ancestor's class change is noticed only at the next
    scroll or resize.
  - The last three are in `docs/extension-protocol.md`.
- **Deviations from the plan:**
  - the keyword-only field detection above;
  - `MOUNT_COVER_BUTTON` answers `{success: true, mounted}`;
  - handlers receive the `sender`;
  - the worker's `src/` exception;
  - the avatar isn't on the key list (it lives in the site's `localStorage`,
    which deletion clears);
  - the scanner's three allowed localhost literals, which every build carries
    (supabase-js's unused default auth URL, and quoted bare-hostname
    comparisons);
  - `loadEnv` rather than plain dotenv;
  - the release check also pins `externally_connectable` and refuses optional
    permissions and secret-named `VITE_*` variables.

**Verified:** baseline: lint 0 errors / 1 warning; `npm test` 864/0/2. After:
- lint 0 errors / 0 warnings;
- `npm test` 994 pass, 0 fail, 2 skipped;
- both builds (`dist/` says 1.0.4);
- `test:e2e` 200 pass, 10 skipped, 0 fail;
- `test:e2e:extension` 12 of 12: `cover-handoff` 3, the whole chain (job
  page → button → dashboard prefilled → personalise → save → popup Cover
  tab → Fill); `extension` 6, the read-only Cover tab, the wipe, and a
  failed wipe told to the user; `legacy` 3, against store 1.0.2;
- `/api/health` 200 with an `X-Request-Id`;
- `npm run build:release` with the dev `.env` refuses at step 1 (three URL
  lines fail; the key line asks for a check by hand).

The gate ran twice: after the merge, and after the review fixes. The
first website run had one failure, `net::ERR_NETWORK_IO_SUSPENDED` in the
landing's feedback-window test (untouched by B3), which passed when re-run; and the second extension run had one test time out at 90 s yet take 11 minutes (the machine paused mid-run), which passed with the rest, 12 of 12, when re-run.
The button was screenshotted in Chromium with the extension loaded, on the
e2e's fixture job page.

**Not verified:**
- Nothing against real services, by design (B4).
- The button on real job boards.
- The release build's own path: activeTab after the popup's click, on a board
  outside `host_permissions`. The e2e's page is on a host-permission origin.
- The release zip itself: it needs production's `.env` (B6).
- The wipe on an install updated from 1.0.2 by the store.

**Open questions at the checkpoint:**
1. The button's wording and placement (the screenshot). It sits 6 px under
   the field's left edge, and on the fixture it covers the next field's
   label. Keep it, or move it: to the right end of the field's label line, or
   inside the field's bottom-right corner?

**Owner's answer at the checkpoint:**
1. The button: **moved inside the field's bottom-right corner**, so it never
   covers the next field's label. It sits 8 px from the field's bottom and
   20 px from a resizable textarea's right edge (clear of its grip), on the
   part of a tall field that is on screen, and centred on the right end of a
   field too short to hold it. The cost: it covers the last words of a long
   letter typed into that corner; × hides it. Checked after the move: lint
   0 errors / 0 warnings, `npm test` 994/0/2, the extension build,
   `test:e2e:extension` 12 of 12 (the handoff test now checks the corner),
   and a new screenshot on the fixture page. The website e2e was not re-run:
   it does not load `content.js`. A field too short for the button (a
   single-line input) is not in the e2e.

**Next:** batch B4, the owner session on the dev project (about 90 minutes).
Open a new session and paste: `Run batch B4 of
docs/plans/completed/completion-plan.md.` It applies migration 007 to the dev
project first.

### Checkpoint 14 (2026-10-18, session 11): B4, prep only; the owner's checks move to B5

At the start, the owner chose to queue every check that needs them and run
them during B5's session. This checkpoint is B4's prep and the checks that
need no owner. Nothing was applied to any project, and no code changed.

**Done and verified:**
- Key check (`dotenv`, pass/fail only): both env files on the same project,
  not `itqaozltgsyvjhlcllic`; a `sb_secret_` service key and an
  `sb_publishable_` anon key; Dodo `test_mode`, its key, webhook key and
  product set, no base URL; `CLIENT_URL` exactly `http://localhost:5173`; the
  `VITE_*` URLs on localhost; Groq and Gemini keys set. `server/.env` also
  holds `VITE_API_URL` and `VITE_DASHBOARD_URL`: harmless, since that file is
  never bundled. `GENERATE_LIMIT_PER_HOUR` and `GEMINI_RANK_MODELS` are unset
  there (code defaults: 30 an hour, and the five-model chain).
- Baseline on `06c5582`: lint 0 errors / 0 warnings; `npm test` 994/0/2.
- The dev project, by a read-only probe through the service client:
  `profiles`, `credit_transactions` and `generation_rate_limit` answer, with
  **0 accounts**; `generation_allowances` answers `PGRST205`, so **007 is
  not applied there**. There is no 008 (B2 needed none; the plan's mentions
  are corrected).
- Check 20: `npm run build:release` with the dev `.env` refuses at step 1
  (three URL lines fail, the key line asks for a check by hand), nothing
  zipped.
- Check 19, the rank chain: all five ids of the default
  `GEMINI_RANK_MODELS` are on the dev Gemini key (models.list, read-only).
  `npm run evals` without `RUN_LLM_EVALS`: 8 pass, 0 fail, 2 skipped (the LLM
  evals). "HTML" matching "HTML5" is unit-covered
  (`test/matching/versionedNames.test.js`).
- `npm run build`: `dist/` is 1.0.4 with dev values. The API answered
  `/api/health` 200 with an `X-Request-Id`, directly and through a Cloudflare
  quick tunnel; an unsigned `POST /api/webhook` through the tunnel got 400.
  The servers and the tunnel were then stopped.

**Not verified (queued for B5's session, with the owner):** applying 007 to
dev, then checks 1 to 18 of the plan's B4 table and the rest of 19 (Improve
against Groq, three rank timings from a signed-in rank). Nothing in §5 or §7
changes until they run.

**Open questions for the owner (asked, not yet answered):**
1. Does the dev project have the Google provider on, with
   `http://localhost:5173/dashboard/` in its Redirect URLs (checks 2 and 14)?
2. The go-ahead for check 7: N+1 concurrent charges at the dev database for
   a free test account holding N credits.

**Next:** batch B5, with B4's checks in the same session. Open a new session
and paste: `Run batch B5 of docs/plans/completed/completion-plan.md.` The plan's
Status notes say how to resume B4's checks.

**Owner's answers (at the start of B5's session):** the Google provider "is
on" (it was not, see checkpoint 15); go ahead with check 7.

### Checkpoint 15 (2026-10-20, session 12): B5, with B4's owner checks against real services

The owner ran B4's queued checks at the keyboard, against the dev project:
the dev Supabase project, Dodo in test mode, real Groq and Gemini, the API
reached by Dodo through a Cloudflare quick tunnel, 1.0.4 (`dist/`) loaded in
a Chrome profile of its own and the store's 1.0.2 in Profile 1. Every result
was checked against the dev database (a read-only probe printing balances
and row counts) and the API's debug log, not taken on the owner's word: three
times an answer said a step was done that had not reached the server, and
the step was run again. The session paused overnight between the e2e gate
and the checks. B5's own work (the deploy checklist, the docs, the final
review) ran around them.

**B4's checks** (the plan's table; §5 has the results):
- Migration 007 applied to the dev project by the owner, the whole file in
  the SQL Editor; a read-only probe passes (the table answers, the service
  role sees both functions, the anon key reads no allowance rows).
  `supabase/migrations/README.md` updated.
- All twenty pass. Google sign-in passed only after the owner turned the
  provider on: the dev project had it off ("Unsupported provider"). The steps
  are now `docs/google-sign-in-setup.md`, written at the owner's request.
- Charging with real rows: a charge and its improvements, a cover letter's
  re-run keyed to its description, "Explain my fit" spending first, the
  hourly ceiling at 2 (200, 200, 429, 429, refusals free), Premium never
  charged, and check 7's four concurrent spends with three credits (three
  charged, one `no_credits`, the balance 2, 1, 0). Account A's balance was
  topped up twice on the owner's request, dev only, each with a `bonus`
  ledger row (a script outside the repo; nothing in the product does this).
- Billing: a real double checkout (the second subscription cancelled as a
  duplicate, both ids in the log, Premium kept), a resent activation (still
  one link), Switch to Standard (the end of the period scheduled), Dodo's
  immediate cancel (Premium off).
- Extension: sync with 1.0.4 ("Saved and synced"), 1.0.2's out-of-date
  notice and resume upload through the API, the popup's read-only Cover tab,
  deletion wiping 1.0.4 and leaving 1.0.2 ("this browser only"), the
  job-page button on Greenhouse and Lever with the handoff through sign-in.

**Found during the checks, and fixed here:**
- **Job Matches' default rank scored nothing with the model.** With the
  owner's profile, a 30-job reply ran past `RANK_MAX_TOKENS` (5,000) and was
  cut off; the lenient parser then took the first finished job's
  `matchedSignals` for the answer, so all 30 jobs were keyword scored and 3
  results shown, twice in a row. Reproduced against real Gemini with a
  smaller budget. `parseJsonArrayLenient()` (`server/llmJson.js`) now keeps a
  cut-off array's finished entries: the next real rank had 29 of 30 scored by
  the model and 26 results. Unit tests first (`test/server/llmJson.test.js`,
  `test/jobs/rank.test.js`). The budget itself is an open question.
- **The handoff's description was the application form** (B5-C, a builder).
  Lever's `/apply` page has no job ad, so the scrapers fell back to the whole
  page: the cookie notice and every question. On Greenhouse, `<main>` (ad
  and form) beat the ad's own element. Both scrapers now skip a candidate
  that is or holds an application control, and use the page's text only on a
  page without one; on a form-only page the description is empty and the
  dashboard says to paste it. After the final review, "application control"
  is a textarea or a file input only, so a search box or a filter no longer
  counts (rule 5's behaviour tests hold both scrapers to it).
- The popup's profile dropdown opened behind the tab buttons (the header and
  the content were both `z-10`; the header is `z-20`). Pre-existing.
- **The owner's product call: one credit buys an answer and two free
  improvements, not three.** `ANSWER_FREE_IMPROVEMENTS` in
  `server/lib/generationSpend.js`, the dashboard's rule line, tests and docs.
  Cover letters are unchanged (one re-run). The SQL comments in 007 and
  `schema.sql` still say three: they are what was applied, and the server
  decides the number.
- "New answer" puts the cursor in the Question field (the owner found the
  greyed-out buttons unexplained).

**B5's own work:**
- B5-A, docs (a builder): `docs/app-flow.md` reconciled with the real run
  (each section says what the run found and what it did not check);
  `docs/extension-protocol.md` final for 1.0.4 (who sends what today, the
  scrapers' rule, the release allowlist); CLAUDE.md under 2,000 tokens, with
  the server layout, the protocol document, `test/rules/`, the release
  command and the e2e variables, its "Unverified" section settled (the
  branch is a key fact, merging into `main` or pushing to `origin` is in
  Escalate; Node 22.15+ is on the test line); the count of free
  improvements in README, PRODUCT.md, the PRD and the dashboard README;
  the privacy page's wording on sync (it stays in the browser) and on
  deletion (1.0.4's copy is cleared, 1.0.2's is not). PRODUCT.md also lost
  three claims the code contradicts (one React tree, Answer Studio reading
  the open tab, personal data never leaving the device).
- B5-B, `docs/deploy-checklist.md` and `scripts/smoke-prod.mjs` (a builder):
  the owner's order of operations for production (Vercel's watched branch
  first; the owner's private Supabase runbook, then 006 and 007 with
  read-only checks and the ledger; Redirect URLs; Vercel's variable names;
  Dodo live; the smoke run and `POST /api/credits/refund` answering 404;
  rollback; the 1.0.4 submission; a compatibility matrix). The smoke script
  sends GET requests only and refuses anything else; it runs against the
  harness-served app in `test/release/smoke.test.js`.
- The final review: the `code-review` skill at `xhigh` over `4593018..HEAD`
  (11 findings; the owner said to apply them all: ten fixed, one needed no
  change, §7 items 32 to 39) and the `security-review` skill (no HIGH or MEDIUM
  finding; two pre-existing low ones noted in §7). Fixed: a stale
  `subscription.active` no longer turns Premium back on (Dodo is asked on a
  redelivery; the first `premium_since` kept); `verify-premium` ends Premium
  only when the subscription can no longer bill, as the webhook does; the
  rank's output budget is 6,500 tokens; a cover letter with no description
  grants no re-run; an unsaved answer and its improvements survive a reload
  (sessionStorage, this tab); the server undoes a spend once; the parser's
  salvage falls through to the wrapped-object recovery; the scrapers'
  narrower control list; the webhook's unresolved-user log prints ids, not
  the payload (which carries the customer's email); a cascade comment. No
  change: the wipe accepted from any allowed origin (§7 item 39).
- `docs/plans/active/server-side-generation-charging.md` moved to
  `docs/plans/completed/`.

**Verified:** the full gate, on the final tree (`8c91751` on `batch/5`): lint 0
errors, 0 warnings; `npm test` 1058 pass, 0 fail, 2 skipped; both builds;
`test:e2e` 203 pass, 10 skipped; `test:e2e:extension` 13 of 13 (the legacy
project included); `/api/health` 200 with an `X-Request-Id`;
`build:release` refusing the dev `.env` (three variables not production's,
nothing zipped). The e2e gate also ran before the dev servers started (200 /
10 skipped; 12 of 12), and after each change to the scrapers.

**Not verified:** the review fixes against real services (the stale
activation, `verify-premium` on `on_hold`, the 6,500-token rank budget: each
is unit- or e2e-tested only); an Ashby board; the button inside the MyGreenhouse portal
(the form is not in the top frame: §7 item 37); the end-of-period
cancellation reaching `subscription.cancelled` on its date (the immediate
cancel was tested); Improve's retry branch on a real reply (the guard ran;
its added claims were all in the draft, so no retry); anything in
production.

**Owner's answer during the checkpoint:** apply all eleven review findings
with the minimal edits. That settled what were going to be questions: the
stale activation and `verify-premium`'s `on_hold` (webhook handling and
Premium gating, both CLAUDE.md escalations, approved this way), the rank's
budget, and the unsaved answer's improvements.

**Open questions for the owner:**
1. **MyGreenhouse** (§7 item 37): its application form is out of the
   button's reach. Reaching it would need host permissions for the board
   (CLAUDE.md asks first). Leave it?
2. **College pages**: since B5-C an essay container that wraps its own
   textarea gives no description (the prompt beside the textarea still
   does). Accept?

**Owner's answers after the checkpoint (2026-10-21):**
1. MyGreenhouse: "it works as intended". No change; §7 item 37 stays as
   recorded.
2. College pages: "will turn the options on soon. so plan for that". The
   other application types become a switch in B6-1 (the plan): pickers that
   show only when more than one type is listed, the dashboard following the
   type, the essay pages' description, prompts, and tests with the types on.
   §7 item 22 is no longer out of scope.

**New work for B6 (the owner, at this checkpoint):** an Onextap-branded
confirmation email instead of Supabase's; Google's sign-in screen naming
Onextap; and the browser-tab and extension icons as the transparent ring
mark the landing and dashboard draw. In the plan as B6-0. Not GitHub
issues (the owner: "plan is enough").

**Next:** batch B6. Open a new session and paste:
`Run batch B6 of docs/plans/completed/completion-plan.md.`

### Checkpoint 16 (2026-10-21, session 13): B6, branding and the application-type switch; deploy-ready

**The owner's answers at the start of B6:** 1.0.4 ships with **Job only**
(no type picker anywhere); the dashboard's type choice does **not** reach
the extension (each surface keeps its own; `extension/profileSync.js`
untouched); the auth emails' templates now, custom SMTP later; Google's
screen through the consent screen only (a Supabase custom domain optional,
not planned).

**What was done.**

- **B6-0 (a), Onextap's auth emails.** Four branded templates in
  `supabase/templates/` (confirm sign-up, reset password, magic link,
  change email), in the site's palette, email-safe (tables, inline styles,
  no images, only Supabase's variables), with a README naming each slot
  and subject; `test/supabase/authEmailTemplates.test.js` holds them.
  Supabase won't let a project edit its templates until it has custom SMTP
  (found on dev): at the owner's call they were rendered locally with sample
  values and shown to the owner instead, never pasted on dev, and no real
  email was sent. The deploy checklist now sets the sender first (§3 step
  11, custom SMTP through Resend, sender "Onextap"), then the templates (step
  12), both after the deploy, since the new privacy page is the one that
  names Resend for account emails (it now does, in "The services we use").
- **B6-0 (b), Google's sign-in screen.** Checklist §12: the consent screen's
  name, logo (`docs/brand/google-consent-logo-120.png`), links and
  authorized domain, Search Console, brand verification (days); the custom
  domain as optional. Dev's steps in `docs/google-sign-in-setup.md`. The
  landing's tab title is now "Onextap" (the owner), so the home page names
  the app before any script runs.
- **B6-0 (c), the icons.** The ring mark as the favicon (an SVG with a dark
  variant, and a 32 px PNG), linked from all ten pages, and as the
  extension's icons at 16, 32, 48 and 128 px (olive `#7F9A1E`, which reads
  on light and dark toolbars; a heavier stroke at 16 and 32). The manifest's
  `icons` and `action.default_icon` point at them; no permission change.
  `icon.png` is the transparent mark too. `scripts/make-icons.mjs`
  regenerates every PNG from the one SVG; `test/release/icons.test.js`. The
  owner looked at the toolbar, the popup header and a tab: "ring is fine".
- **B6-1, the application types as one switch.** `src/applicationTypes.js`
  keeps all four types (`ALL_APPLICATION_TYPES`); `LISTED_TYPE_IDS` (Job
  only) is the switch, and uncommenting an id lists it on both surfaces.
  Pickers render only with more than one type listed: the popup's dropdown,
  the dashboard's "Applying for" rows in the settings menu. The dashboard
  follows the type: workspaces by `features` (Job Matches hidden for
  College and Scholarship; a link to a hidden one lands on Overview), labels
  by type, the tour and the home cards. Answer Studio and the Cover Letter
  workspace send `applicationType`; the server words College and Scholarship
  as an essay for a committee (system prompt, the context's label, the
  Improve rule, the guard's retry turn), and Job and Internship exactly as
  before (byte for byte, tested). The scraper reads an essay wrapper that
  holds one textarea as the prompt (`content.js` only). The switch is
  tested on: `ONEXTAP_E2E_APPLICATION_TYPES` (a Vite define,
  `scripts/applicationTypesOverride.js`; a release build refuses it) runs
  the website e2e's `types-on` project on port 5191 and an all-types
  extension build.
- **The release guide**, `docs/release-guide.md` (also kept as a shared doc
  for the person who runs the release): ten steps, the release build
  included (step 9).
- **The release zip was not built** (the owner's call, 2026-10-21): whoever
  runs the release builds it from production's values in
  `.env.production.local` (guide step 9, checklist §9 step 1) and records
  its SHA-256 there.
- **Commit messages** were reworded at the owner's request (2026-10-21):
  every commit after `bae4abc` on `merge/web-dashboard` has a new id, and
  the ids in this file and the plan were updated to match. `latest` was
  force-pushed once for it.

**Verified** (the gate on the final tree): `npm run lint` 0 errors, 0
warnings; `npm test` 1170 pass, 0 fail, 2 skipped; both builds; `test:e2e`
211 pass, 10 skipped (the `types-on` project and the Job-only "no picker"
checks among them); `test:e2e:extension` 14 of 14 (4 `cover-handoff`, 7
`extension` with the all-types popup, 3 `legacy` against the real store
1.0.2); `/api/health` 200 with an `X-Request-Id`; `build:release` refuses
the dev `.env`. After the last changes (the privacy line and the title):
lint, `npm test` 1170/0/2, the website build and `pages.spec.js` 57 pass,
3 skipped.

**Review.** `code-review` at high: six findings, four fixed (an essay
wrapper around a whole form read as a job description; the Improve retry
worded for a job on an essay; the types-on server reused when stale; the
type toast), two recorded (§7 items 40 and 41). The auditor: 7 pass, 1
partial (the retry wording, already fixed), 0 fail; its drift findings
fixed (the privacy page and Resend, the checklist's order, docs).

**Not verified:** a real branded email (no custom SMTP on dev); the
dashboard picker against real services (the types are off in this
release); the release zip itself.

**For the owner:** a list of every website line that still says "job" only
is in the session notes (`b6-job-only-lines.md`), for when the other types
are turned on; the landing's copy stays the owner's call.

**After the checkpoint (2026-10-27), the owner:** the site is already live,
and this code will be pushed to the live repository. The release guide now
treats the release as an in-place update of the live site: the push to the
live repository is the deploy (step 5, a checked fast-forward, never forced),
steps 2 to 4 come before it, and a new section says what live users notice
(sessions, saved profiles and old links carry over; no downtime; by design
and in tests, not watched live). A GET-only check of the live site that day:
still the old build (the smoke script 7 of 9, failing only `/privacy-policy`
and the not-found page). Before pushing anywhere, the tracked files were
scanned: no key-shaped strings, no private findings, only the two
`.env.example` files with placeholders.

**Next:** the release, `docs/release-guide.md`, when the owner decides.

---

### 2026-12-22: Job Matches replaced

The owner's decision: the page and system of another of their projects replace
both the AI ranking tab and the unreleased "Matched for you" feed.

- Matching runs in the browser over a static index (`docs/job-index.md`). The
  index is built by a separate public repo, so this one can stay private.
- Removed: `server/jobs/`, the job routes and cron, `collector/`, `matching/`,
  the `embed` Edge Function, and their tests. No database was touched: the old
  tables are still there, unused (`docs/backend-schema.md` §2.7).
- New: Customise CV, 1 credit like Explain my fit (`server/routes/jobMatch.js`).
- The index went online the same day and `vercel.json` rewrites `/jobs-index/`
  to it.
- Open: the Opik wrapper has no caller left.

Entries above and sections below that describe ranking, ingest or
`job_listings` are history.

---

### 2026-12-30: Job Matches lists the country that was picked

US jobs were listed with India picked, and a refresh dropped the pick.

- The profile editor's built-in "United States" no longer becomes the filter,
  and neither does an English browser. The Filters card is kept across visits.
- With a country chosen, jobs that state no country are left out; remote ones
  need "Show remote jobs from other countries" (`docs/app-flow.md` §7).
- US "City, ST ZIP" addresses, and towns like "Lebanon, IN", are read as the US;
  UK, Canadian and Indian postcodes fill in a missing country
  (`docs/job-index.md`).
- **Open:** the address reading runs in the collector. Until
  `node scripts/sync-collector.mjs` has been run, its repo pushed, and the
  nightly run is done, the index keeps the old countries
  (`extractorVersion` "1"; the new one is "2").

---

## 1. What was asked, and what was decided

Take the backend repo (`Aiko002/Onextap`) and put it behind the new frontends:
the landing page (`UncannySteel/DEMO_WEB`, kept as it is) and the dashboard
(`UncannySteel/DEMO_DASH`, whose four workspaces were empty placeholders and
are now built out with the backend's features, in the dashboard's design).

Decisions made with the owner before starting:

| Question | Decision |
| --- | --- |
| Layout | One repo, one site: landing at `/`, dashboard at `/dashboard/`, API at `/api/`. Base is the backend repo, keeping its env var names, routes, storage keys, message types and `vercel.json` build settings, so it can replace the live folder |
| Dashboard tooling | Vite added; still plain JS (no React) |
| Extension popup | Left as it is (React/Tailwind), only its dashboard links repointed |
| Testing | Against dev/staging keys the owner supplies (supplied 2026-10-10: a dev Supabase project and Dodo test mode; checkpoint 9) |
| Server additions | Real account deletion, a billing portal, the renewal date |
| Cancelling Premium | At the end of the paid period, not immediately |
| Avatar | Kept on the device (browser storage); Google photo, else initials |
| Copy | Fix wording that contradicts the backend: landing privacy page, landing pricing, dashboard plan list (words only, no design changes) |

---

## 2. Layout

```
/                               landing page            web/index.html, web/src/
/about/  /contact/  /privacy/   its company pages       web/{about,contact,privacy}/
/dashboard/                     dashboard               web/dashboard/
/dashboard/contact/ …/privacy/  dashboard's pages       web/dashboard/{contact,privacy}/ (+ web/dashboard/site/)
/api/*                          Express app             api/index.js → server/index.js
/privacy-policy(.html)          308 → /privacy/         vercel.json (the Web Store listing likely links it)
```

```
web/                    the website (Vite root; vite.dashboard.config.js builds it to dist-dashboard/)
  index.html, src/        landing page (from DEMO_WEB), plus src/app/backend.js + src/app/wire.js
  dashboard/              dashboard (from DEMO_DASH)
    js/services.js          the backend boundary (auth, account, plan, avatar, extension sync)
    js/ws/*.js              the four workspaces: job-matches, my-profiles, answer-studio, cover-letter
    js/ui/*.js              shared UI: dom builder, controls, switchers, file drop, fabrication notice
    css/workspaces.css      the workspaces' styles (dashboard tokens only)
    site/                   the dashboard's variants of the landing's company pages
  tests/, playwright.config.js   landing e2e tests (tests/stubs.js stands in for Supabase and the API)
src/                    shared client modules (auth, credits, profile/resume stores, matching…) + the popup
server/                 Express API (routes added and changed, see §4)
extension/, public/     Chrome extension (unchanged)
```

The website imports the shared modules through the `@app` alias (→ `src/`),
so the dashboard, the popup and the server use one copy of the matching code,
the profile store and the resume store.

---

## 3. Running it

```bash
npm install && npm run server:install
# put .env and server/.env in place — same variable names as before
npm run server:dev          # API on :3001
npm run dev                 # whole site on :5173 (landing /, dashboard /dashboard/)
```

- Keep the site on **port 5173** in development: it is the only local origin
  `extension/manifest.json` lets talk to the extension (`externally_connectable`).
- `npm run build` builds the extension into `dist/`. It needs `.env` in place
  first: a build without one has no Supabase address (§7, item 13).
- `npm run build:dashboard` builds the whole website into `dist-dashboard/`,
  which is what Vercel runs. The script name is kept so the Vercel project
  needs no change.
- `npm run dev:extension` is the old `npm run dev` (the crx dev server).
- `npm test`: see §5 and §7 for its state on this machine.

Env values keep their meaning:

- `VITE_DASHBOARD_URL` is still the site's origin (e.g. `https://www.onextap.com`).
  `src/config.js` appends `/dashboard/`, and accepts a value that already ends
  in `/dashboard`.
- `CLIENT_URL` is likewise still the origin. The server builds the checkout
  return URL as `<CLIENT_URL>/dashboard/?payment=success`.

---

## 4. What changed

### Server: `server/index.js`

| Route | Change |
| --- | --- |
| `GET /api/verify-premium` | Adds `nextBillingDate` and `cancelAtPeriodEnd` (read from Dodo; omitted if Dodo is unreachable) |
| `POST /api/cancel-subscription` | An **active** subscription is cancelled at the end of the period (`cancel_at_next_billing_date: true`); Premium stays on until Dodo's `subscription.cancelled` webhook turns it off. On hold, pending or past due: cancelled immediately, as before |
| `POST /api/resume-subscription` | **New.** Withdraws a scheduled cancellation ("Keep Pro") |
| `POST /api/create-portal-session` | **New.** Returns a link to Dodo's hosted billing portal |
| `DELETE /api/account` | **New.** Cancels every billable subscription of the account at Dodo first, not only the linked one (checkpoint 9; aborts if Dodo can't confirm), then deletes the Supabase auth user. `profiles`, `credit_transactions`, `rank_cache` and `rank_rate_limit` go with it by cascade |
| checkout | `return_url` now goes to `/dashboard/?payment=success` (`dashboardUrl()`) |

Schema: one new migration, `006_generation_rate_limit.sql`, for the hourly
draft ceiling (`server/generateLimit.js`, checkpoint 5; the generate route
answers 429 past it). Webhook handler: unchanged until checkpoint 9; since
then it acts only on the account's own subscription and cancels a second one
as it activates (`server/subscriptionGuard.js`, §7 item 30).

### Shared client: `src/`

- `config.js`: adds `DASHBOARD_PATH` and `SITE_URL`; `DASHBOARD_URL` now points at `/dashboard/`.
- `auth.js`: `signInWithOAuth(provider, { redirectTo })`.
- `creditManager.js`: adds `getAccount`, `getSubscription` (returns `error` rather than passing a failure off as "not premium"), `resumeSubscription`, `createPortalSession` and `deleteAccount`.
- `fabricationCorpus.js`: `loadFabricationCorpus` moved out of the React component so the dashboard can share it; `FabricationNotice.jsx` re-exports it.
- Popup: `components/OnextapDashboard.jsx` is popup-only now; `popup.jsx` sends anything outside the extension (including the old `?mode=dashboard`) to the web dashboard.
- **Deleted**, all replaced by `web/` and all still in git history:
  - the old React landing and dashboard: all of `src/components/dashboard/`;
  - `src/components/shared/ResumeSwitcher.jsx` and `useFileDrop.js` (only those pages used them);
  - `privacy-policy.html` (its content is now the landing's privacy page).

### Landing: `web/`, from DEMO_WEB

Behaviour only; the design is untouched.

- **Sign-in window**: real Supabase (email and Google) through `src/app/backend.js`.
  - Errors are shown in plain words.
  - A project that requires email confirmation gets "Check your email."
  - Sign-up uses the backend's password rule: 8+ characters with upper and lower case letters and a number.
  - "Continue" goes to the dashboard.
  - Supabase's SDK is loaded only when someone actually signs in.
- **Buttons**:
  - "Add to Chrome" (header and closing) opens the Chrome Web Store.
  - "Get started free" opens sign-up, or goes to the dashboard if already signed in.
  - "Upgrade to Premium" does the same, landing on the dashboard's plan panel.
  - Signed in, the header's "Log in" reads "Dashboard" and goes there.
- **Arriving to sign in**: the dashboard sends signed-out visitors to `/?login=1&next=…`. `next` may only point inside `/dashboard/`.
- **Forwarding script** (in the `<head>` of `web/index.html`): `?extensionId=`, `?view=`, `?payment=`, `?code=` and `#access_token=` are passed on to `/dashboard/`. That covers the published extension, checkouts started before the move, and Supabase redirects to the site root.
- **Feedback form** (Contact, on both the landing and the dashboard): posts to `POST /api/feedback`.
- **Copy changes.** Approved: pricing lists and privacy page. Added for consistency, needs review: FAQ and feature showcase.
  - Pricing lists: "5 autofills a day", "cloud backup", "high-quality / two-pass" removed. Premium is described as what it is, unlimited credits.
  - Privacy page: rewritten from the backend's privacy policy, in the landing's layout. Account deletion from the dashboard is added.
  - FAQ: three answers (what Premium adds, where data goes, whether you need an account).
  - Feature showcase: the storage tab, the "two-pass" note, and the mock window's "cloud backup" row.

### Dashboard: `web/dashboard/`, from DEMO_DASH

- **Real account.** The session is checked first, and anyone signed out is sent to sign in. The name comes from the account, then the profile, then the email. Credits show "Unlimited" on Premium.
- **Workspaces**, ported from the backend's React pages rule for rule:
  - **My Profiles**: the full profile editor; resume upload by picker or drop, merged over the form and filed in the resume library; save and sync to the extension; profile switcher (create, rename, delete, with Default protected).
  - **Answer Studio**: generate or improve with AI; tones; the credit rule (1 credit buys an answer plus 3 free improvements); the fabrication notice; saved answers.
  - **Cover Letter**: templates (10 per profile, from a file or pasted); personalise; saved versions per application; copy.
  - **Job Matches**: resume library; draft/applied filters; sort; ranked cards with evidence counts and matched/missing skills; every degraded-state notice; "Explain my fit" (1 credit, reopening is free); "how this run worked"; the last result survives leaving the page.
- **Settings**: change avatar (on this device); a subscription panel with four states (Standard, Pro renewing, Pro ending with "Keep Pro", Pro without dates); billing portal; log out; delete account (the dialog copy now says what is actually deleted).
- **Returning from checkout**: re-checks every 8 seconds for up to 2 minutes, as before. Since checkpoint 9, the plan panel shows "Payment received … no need to pay again" in place of "Upgrade" until Pro arrives, for up to 15 minutes, in every tab of that browser.
- **Other**:
  - The popup's old `?view=vault|cover|jobs|profiles` links open the right workspace.
  - `?upgrade=1` opens the plan panel.
  - The first-run tour is shown only to accounts made in the last 2 minutes.
  - The dashboard's Contact and Privacy pages are rebuilt from the landing's source instead of a hand-made copy.

### Config

- `package.json`:
  - scripts: `dev` (the website), `dev:extension`, `preview`, `test:e2e`;
  - added `gsap` and `lenis` (the landing's versions, pinned) and `@playwright/test`.
- `vite.dashboard.config.js`: rewritten. The Vite root is `web/`, env files load from the repo root, `@app` → `src/`, Tailwind's PostCSS is kept out, and the port is fixed at 5173.
- `vercel.json`: redirects for `/privacy-policy`, `/privacy-policy.html` and `/dashboard`; the single-page-app catch-all removed; build settings and cron unchanged.
- `.env.example` and `server/.env.example`: comments only.

---

## 5. What is verified, and what is not

**Verified**

- The website builds (`npm run build:dashboard`).
- The extension builds (done into a scratch folder, not `dist/`). The popup bundle points at `/dashboard/` and contains no old dashboard code.
- In a browser, against a local mock of the API and of Supabase's auth endpoints (the mock lived in a temp folder and is not in the repo):
  - **Landing**:
    - signed-out visit to the dashboard → sign-in window;
    - wrong password message;
    - sign-in → "You're in." → dashboard;
    - weak sign-up password;
    - "Check your email" sign-up;
    - "Upgrade to Premium" → sign-up → dashboard with the plan panel open;
    - Google (simulated) → dashboard;
    - log out;
    - forwarding of `?extensionId=…&view=vault` to Answer Studio;
    - header reading "Dashboard" when signed in;
    - feedback form.
  - **Dashboard**:
    - tour; settings menu;
    - My Profiles: resume drop → fields filled → save (same storage keys and shape as before); create, switch and delete profiles;
    - Answer Studio: generate (credits 3 → 2, 3 free improvements), free improve, fabrication notice, save, edit, delete;
    - Cover Letter: template, personalise (no credit spent, as it was before checkpoint 3's credit rule), save version;
    - Job Matches: ranking, notices, cards, explain (1 credit, reopening free), filters draft/apply, thin-pool empty state, restored result on return, refresh failure keeping results;
    - plan panel: upgrade → checkout return → Pro; renewal date; switch → pending → "Keep Pro"; billing portal in a new tab;
    - avatar; delete account; phone-width layouts.

- With the extension loaded unpacked in Chromium, against the same stubs
  (`npm run test:e2e:extension`, checkpoint 7):
  - dashboard save → the extension's profile store → the popup → autofill
    of a form with the dashboard's latest edit (§7 item 1);
  - signed out, the popup's Cover Letter tab → the dashboard's workspace →
    a saved version → back in the popup, filled into a form (checkpoint 8);
    the tab read-only since checkpoint 13 (templates, saved versions, Open,
    Copy, Fill);
  - the job-page button (checkpoint 13): a fixture job page → the button →
    the dashboard prefilled → personalise → save → the popup → Fill; the
    handoff through sign-in, read once; no button without a cover-letter
    field or on the Onextap site;
  - deleting the account wipes the extension's keys and nothing else; a
    deletion the server refuses leaves it alone; a failed wipe is told to
    the user (checkpoint 13).

**Against real services, 2026-10-10** (a dev Supabase project, Dodo in test
mode, real Groq and Gemini; checkpoint 9 has the detail):

- email sign-up with confirmation, the profile row, the name, 3 credits;
- resume upload (Gemini), Answer Studio generate and its credit, a free
  improvement, the hourly ceiling;
- cover-letter credits: charge, free re-run, a new description charges;
- Job Matches on a real pool (1,751 listings) and "Explain my fit" (after
  the checkpoint 9 fix, on a Pro account);
- Dodo test checkout → webhook → Premium, the billing portal, Switch to
  Standard → Keep Pro;
- delete account: the user, the rows, the linked subscription;
- profile sync with this branch's extension loaded and a real sign-in, and
  forgot password with a real inbox (both by the owner, who reported them
  working).

**Against real services, 2026-10-20** (the plan's B4 checks, run in B5's
session; the dev project with migration 007, Dodo in test mode through a
Cloudflare quick tunnel, real Groq and Gemini, 1.0.4 loaded and store 1.0.2
in another Chrome profile; each result read back from the database and the
API's debug log; checkpoint 15 has the detail):

- **Accounts:** email sign-up and confirmation (two accounts: the row, 3
  credits, the name); Google sign-in, once the dev project's provider was
  turned on (`docs/google-sign-in-setup.md`); the job-page handoff through
  an email sign-in.
- **Charging (server-side, 007):** an answer's charge, its free improvements
  (two since this checkpoint), then a charge; a cover letter's charge, its
  free re-run on the same description, a charge for another; at 0 credits
  the page refuses without calling; "Explain my fit" spends first (6.3 s);
  Premium never charged; the hourly ceiling at 2 (200, 200, 429, 429, the
  refusals free); four concurrent spends with three credits, exactly three
  charged and the balance never below zero. Every usage row has its
  allowance row.
- **Billing:** a real double checkout (the second subscription cancelled as
  a duplicate, both ids logged, Premium kept); a resent activation (still
  one link); Switch to Standard (the end of the period scheduled, the
  pending end shown); Dodo's immediate cancel (Premium off).
- **Extension 1.0.4:** "Saved and synced", and the popup shows the edit; the
  popup's Cover tab read-only, "Manage templates" opens the Cover workspace;
  the job-page button on Greenhouse and Lever (the field's corner, the
  dashboard prefilled, Fill puts the saved version in the field); deleting
  the account sends the popup back to Welcome.
- **Store 1.0.2:** the out-of-date notice after a save; the resume parsed
  through the API (16 s); deletion's dialog says this browser only.
- **AI:** the Improve guard ran (its added claim was in the draft, so no
  retry); rank timings 23.0 s and 14.7 s for the whole pool before the parse
  fix (0 of 30 scored by the model), 8.4 s for a filtered 13, 23.1 s after it
  (29 of 30), cache hits ~0.37 s.

**Not verified**

- **Still open against real services**: Dodo's `subscription.cancelled` at
  the end of a real period (the immediate cancel was tested); an Ashby
  board; Improve's retry branch on a real reply; Google with production's
  allowlist and its consent screen (B6-0); anything in production.
- **The store extension (1.0.2) itself**: never against real services. Since
  checkpoint 11 it runs in the legacy e2e (an unpacked copy, the site on
  localhost, the API stubbed): its "Unknown action" handshake, the sync, the
  out-of-date copy, a resume parsed without it. Its installed files were
  read while planning (`docs/plans/completed/completion-plan.md` §2: the four
  messages its worker answers, its manifest, its links); before that, this
  document's claims came from reading `main` (§7 item 1). Checkpoint 10 keeps
  an unpacked copy for the legacy e2e tests B1 adds.
- **The popup's cover-letter AI**: removed at checkpoint 13 (no popup
  sign-in, D5; §7 item 27). Nothing to check.
- **The job-page button on real job boards**: checked at checkpoint 15 on
  Greenhouse and Lever with the dev build (whose `host_permissions` hold
  neither board, so activeTab after the popup's click is the path the
  release build takes). Not on Ashby, and not inside MyGreenhouse (§7 item
  37).
- Safari and Firefox.

**Unit tests (`npm test`) on this machine** (Node 25, Windows):

- At the first handover: 505 pass, 39 fail, 2 skipped out of the box; the 4
  that survived `--no-experimental-webstorage` fail the same way on the
  untouched original clone (§7, item 11).
- Checkpoint 1: 541 pass, 3 fail (the missing fixture file).
- Checkpoint 3: 562 pass; checkpoint 4: 564 pass.
- Checkpoint 5: 572 pass, 0 fail, 2 skipped, with
  `server/data/cached_jobs.json` in place (untracked; without it, 3 fail).
- **Checkpoint 9: 577 pass, 0 fail, 2 skipped** (the 5 new ones are
  `test/server/subscriptionGuard.test.js`). The e2e suites were not re-run.
- **Checkpoint 10: 660 pass, 0 fail, 2 skipped.** The 83 new ones are
  `test/rules/`: CLAUDE.md rules 4, 5, 7, 9 and 10, and every route answering
  through `test/server/harness.js`, which imports the real app with dummy env,
  no `server/.env` and no network. **Lint** (`npm run lint`, new): 0 errors,
  1 warning.
- **Checkpoint 11: 741 pass, 0 fail, 2 skipped.** The 81 new ones: the
  extension protocol (the worker's routing and sender checks, 1.0.2's four
  messages, the website's client, resume parsing), the landing's session key
  and the Job Matches label. The ones that load `src/` need Node 22.15+.
- **Checkpoint 12: 864 pass, 0 fail, 2 skipped.** The 123 new ones: the spend
  rules and their SQL (`generationSpend.test.js`), the charging routes through
  the harness with a fake Supabase and Groq on loopback
  (`generationCharging.test.js`), subscription linking and the webhook, the
  Improve guard (unit and route), versioned skill names, and rank timings.
  Keyless evals (`npm run evals`) unchanged: 8 pass, 2 skipped (the LLM
  evals, opt-in), fabrication recall 100%, false positives 0%, profile
  fields 94.6%.
- **Checkpoint 13: 994 pass, 0 fail, 2 skipped.** The 130 new ones: the
  cover-letter handoff (sanitising, expiry, the one-time read, the sender
  and top-frame checks, static checks on the button), the wipe and its key
  list, the worker's imports, the release manifest, scanner and script, and
  "Explain my fit" spending first through the harness. **Lint:** 0 errors,
  0 warnings.
- **Checkpoint 15: 1058 pass, 0 fail, 2 skipped.** The new ones: the smoke script
  (`test/release/smoke.test.js`), the scrapers on application pages (rule 5's
  behaviour tests), the parser's cut-off arrays (`test/server/llmJson.test.js`)
  and a cut-off rank reply, a handoff with no description; the charging
  tests now pin two improvements. **Lint:** 0 errors, 0 warnings.
- **Checkpoint 16: 1170 pass, 0 fail, 2 skipped.** The new ones: the
  application types' switch and its override, the type storage, the
  dashboard's type logic, the essay prompts and the route that passes the
  type, the scrapers on essay pages, the auth-email templates, the icons.
  **Lint:** 0 errors, 0 warnings.

**E2E (`npm run test:e2e`)**, at checkpoint 5, and again at checkpoint 10: 188 pass, 10 skipped
(197 at checkpoint 11, with the new copy tests; 200 at checkpoint 12, with Answer Studio's server-side charging; 200 at checkpoint 13; 203 at checkpoint 15, with the reload-safe draft and "New answer"; 211 at checkpoint 16, with a `types-on` project on port 5191 and the Job-only checks)
(keyboard and wheel tests on the phone profile), 0 fail, across desktop
Chromium, phone Chromium and WebKit. It covers the landing page, its company
pages, the 404 page, the account flows (sign-up's name, forgot password, the
reset page) and one dashboard flow (cover-letter credits, signed in through
the stubs). WebKit on Windows is slow enough to catch a page mid-transition;
two such flakes were fixed at checkpoint 1. A lesson from checkpoint 5: assert
that a card is *visible* before trusting its words, since words already in
the markup pass `toHaveText` while the card is hidden.

**E2E with the extension (`npm run test:e2e:extension`)**, from checkpoint 7:
3 tests since checkpoint 8, 15 of 15 over five repeats (3 of 3 again at checkpoint 10; since
checkpoint 11 a `legacy` project adds 3 against the real store 1.0.2, skipped unless
`E2E_LEGACY_EXTENSION_PATH` is set: 6 of 6; 12 of 12 at checkpoint 13, with
`cover-handoff.spec.js` and the delete-account tests; 13 of 13 at checkpoint 15, with a
form-only application page; 14 of 14 at checkpoint 16, with an all-types build of the popup), in Chromium with the
extension loaded unpacked. It builds its own copy of the extension with unresolvable
addresses, runs the website on 5173 (it stops if something is already
there), and uses the same stubs. The job page is served by a route on
`localhost:3001`, a `host_permissions` origin of the dev manifest.

---

## 6. Before going live

**`docs/deploy-checklist.md` is the order of operations**, written at
checkpoint 15 (B5-B): it is the owner's to run, step by step, and nothing in
it has been done. In short:

1. **B6 is done** (checkpoint 16). `docs/release-guide.md` is the release
   step by step; the 1.0.4 zip is built in its step 9, from production's
   `VITE_*` values, and its SHA-256 recorded there.
2. **Which repo and branch Vercel watches**, before anything is merged:
   merging into `main` may deploy.
3. **Production Supabase**: the owner's private runbook first (kept outside
   the repo), then migrations 006 and 007 **before** the server that needs
   them (without 007 every generation answers 503), each verified read-only
   and recorded in `supabase/migrations/README.md`; the Redirect URLs for
   `/dashboard/` and `/reset-password/` (a wildcard `/**` where the handoff
   passes a query string), keeping the extension's `chromiumapp.org` entry;
   Google's provider (`docs/google-sign-in-setup.md` has the steps on dev).
4. **Vercel's environment variables** (names in the checklist; never a
   server secret behind `VITE_*`) and **Dodo live**: the webhook at
   `https://www.onextap.com/api/webhook` with its secret, the live key, the
   customer portal.
5. **The deploy, then `node scripts/smoke-prod.mjs https://www.onextap.com`**
   (GET only) and `POST /api/credits/refund` answering 404 (§7 item 26).
   Rollback is Vercel's instant rollback; the migrations are additive.
6. **The Chrome Web Store**: the zip built at that point, the privacy URL at `/privacy/`,
   permissions unchanged from 1.0.2, a staged rollout if offered. The
   checklist's compatibility matrix covers the old and new site with 1.0.2
   and 1.0.4.

---

## 7. Problem areas: found and still open

Ordered by priority. "Pre-existing" means the backend repo already had it
before this work.

### High

**1. The extension never receives profile edits made on the web dashboard after its popup has opened once.** Pre-existing.
- **Cause:**
  - The dashboard sends `ONEXTAP_SYNC_DATA`, and the service worker writes only `user_profile` (`extension/background.js`).
  - The popup reads the profile store, `onextap_profiles`, through `loadProfileStore()`.
  - `onextap_profiles` is created the first time the popup opens, and `user_profile` is ignored from then on.
- **Result:** autofill keeps using the popup's own copy, and the dashboard's "Saved and synced" does not reach it.
- **Fixed in code at checkpoint 2** (§0), with the owner's go-ahead: the handler files the payload into `onextap_profiles` and makes it active (`extension/profileSync.js`, unit-tested against `src/profileStore.js`). **Checked at checkpoint 7 with the extension loaded**, against stubs (`npm run test:e2e:extension`): the dashboard's second edit is what the popup's autofill fills, and with the old worker it is not. **Checked at checkpoint 9 with a real sign-in**, the local build loaded: passes.
- **But the owner said at checkpoint 9 that the site has to plug into the store extension**, then thought to be 1.0.3 and in fact 1.0.2, with no release planned (since session 6: 1.0.4 is built and tested, submission is the owner's later call). That build has the old worker, so for its users this item stays open, and the website cannot work around it: 1.0.2's worker accepts `ONEXTAP_SYNC_DATA`, `PARSE_RESUME`, `SCRAPE_ACTIVE_TAB` and `GENERATE_IMPROVED_ANSWER`, and none of them writes `onextap_profiles`. In practice: install, click the icon (the store is created, empty), set up the profile on the website, and the popup still says "Welcome to Onextap". The website meanwhile says "Saved and synced to the extension", because the old worker answers `success: true` regardless. Production, if it runs `main`'s website, has the same today. **Options:** a minimal 1.0.4 with only this fix (`extension/background.js` + `extension/profileSync.js`, a version bump); and in any case, the website's copy should stop claiming the sync (§0 checkpoint 9, option a).
- **Checkpoint 11 (B1): the website stopped claiming it.** It asks the extension `ONEXTAP_HELLO` first (`docs/extension-protocol.md`): 1.0.2 answers "Unknown action", and after a save the status says the extension is out of date, with a link to the store; the sync is still sent, which helps a fresh install. A current build answers with its version and `profile-sync`, and only then does the status say "Saved and synced". Store users still need 1.0.4 for the sync itself (batch B3). The legacy e2e checks this against the real 1.0.2.

**2. ~~Never run against real services.~~ Run at checkpoint 9, and again at checkpoint 15**, against a dev Supabase project and Dodo in test mode. At checkpoint 9 every line below passed except Google sign-in, not tried. At checkpoint 15 (the plan's B4 checks, with server-side charging on migration 007, 1.0.4 loaded and store 1.0.2 beside it) every line passes, Google sign-in included once the dev project's provider was turned on, and "Explain my fit" on a free account; §5 has the list. Production itself has not been touched. The list, for the next real-service run:
- email sign-up with confirmation;
- email sign-in and Google sign-in (after adding the redirect URL, §6);
- resume upload (Gemini);
- Answer Studio generate (Groq), including a credit deduction;
- cover letter personalise;
- Job Matches rank and "Explain my fit" (with its credit; at checkpoint 9 checked on a Pro account only);
- Dodo test checkout → webhook → Premium in the dashboard;
- billing portal;
- switch to Standard → the panel shows the end date → "Keep Pro";
- delete account (check the Supabase user, `profiles` row and Dodo subscription are gone);
- profile sync with the extension loaded (keep item 1 in mind).

**3. ~~The landing's Playwright suite is broken by the wiring.~~ Fixed at checkpoint 1** (§0). The four tests that expected the old `onextap:login` / `onextap:feedback` stubs now stub the network (`web/tests/stubs.js`) and assert the request bodies. Playwright 1.63 and its browsers are installed on this machine.

**4. ~~Docs.~~ Done:** updated at checkpoint 2, and `docs/app-flow.md` rewritten from the code at checkpoint 4. **Reconciled with the real run at checkpoint 15** (B5-A), along with `docs/extension-protocol.md`, README, CLAUDE.md and the privacy page's wording on sync and deletion.

**29. The dashboard trusts `?extensionId=` from the link.** Pre-existing (`src/extensionClient.js`, the same on `main`). Whatever ID the link names gets the active profile, and through `PARSE_RESUME` the resume file and the Supabase access token (`web/dashboard/js/services.js`, `src/resumeParse.js`). Chrome delivers only if that extension lists the site's origin in its own `externally_connectable`, so an attack needs an installed extension that does, plus a crafted link. Found at checkpoint 9. **Fixed at checkpoint 11 (B1), option b:** `resolveExtensionId()` in `src/extensionClient.js`. Outside `localhost` and `127.0.0.1` the site only messages `EXTENSION_ID_FALLBACK`, whatever the link says; on localhost `?extensionId=` wins if it has an extension ID's shape (32 letters a–p), for unpacked builds. Inside the extension it addresses itself, never the store ID. The resume no longer goes to the extension at all (item 31). Unit-tested; not deployed.

**30. One account could end up with two Dodo subscriptions. Fixed in code at checkpoint 9; tested with a real double checkout at checkpoint 15:** two tabs, two test payments, the second subscription cancelled as a duplicate with both ids in the log, Premium kept, and its own `renewed` and `cancelled` events ignored as foreign. Checkout refuses an account that is already Pro, but an account becomes Pro only when the first `subscription.active` lands, so two checkouts in that window (two tabs, a slow or failing webhook) made two subscriptions, and the app tracks one. It was worse than double billing: every webhook acted on the account whatever subscription it named, so cancelling the stray one switched Pro off, and deleting the account cancelled only the linked one. The fix (`server/subscriptionGuard.js`, the webhook and `DELETE /api/account`, now in `server/routes/webhook.js` and `server/routes/account.js`, `web/dashboard/js/subscription.js`) is in §0, checkpoint 9. **Left open:**
- the cancelled duplicate's payment is refunded by hand in Dodo (the log names both subscriptions); automating it needs the payment id from `payment.succeeded`. **Out of scope by owner decision, 2026-10-16:** it stays manual;
- two activations processed in the same instant can both link; account deletion cleans that up. **Fixed in code at checkpoint 12 (B2):** linking is one conditional write (`supabaseLinkStore()` in `server/subscriptionGuard.js`, lands only if the link is still what was read), so one activation links and the other re-reads and cancels itself as a duplicate; if Dodo can't be asked on that re-read, the webhook answers 500 and Dodo redelivers;
- a linked subscription on hold is not cancelled when a new one replaces it. **Fixed in code at checkpoint 12 (B2):** the new one links first, then the stalled one (on hold, paused, past due or pending) is cancelled through Dodo, so the cancel's own `subscription.cancelled` is foreign to the account and can't switch Pro off. A failed cancel is logged with both ids for a manual cancel.

Both are unit-tested with Dodo and Supabase faked. The real double checkout at checkpoint 15 took the first path (the duplicate cancelled); the on-hold replacement has not met real subscriptions.

**26. Any account could mint credits through `POST /api/credits/refund`. Fixed at checkpoint 4 on this branch; production keeps the hole until this branch is deployed.** Pre-existing since the first commit (Feb 2026): the route added a credit for any signed-in, non-Premium account, with no check that a charge had happened, no limit, and no caller anywhere in the product. Removed, with `test/server/routes.test.js` to keep it out (§0).

### Medium

**5. The pending cancellation is not stored locally.** **Out of scope by owner decision, 2026-10-16.** The dashboard learns about it from Dodo, via `verify-premium`. If Dodo can't be reached, the panel shows plain "Pro" with no dates, and "Switch to Standard" can be pressed again (at checkpoint 15 it was pressed twice, and both scheduled the same end). Ending Premium depends on Dodo sending `subscription.cancelled` at the period's end (unverified; the immediate cancel was tested at checkpoint 15).

**6. Account deletion can fail halfway.** **Out of scope by owner decision, 2026-10-16.** If Dodo cancels the subscription and then Supabase `deleteUser` fails, the user has no subscription but still has an account. The user is told to try again, and a retry completes it (the subscription is no longer billable, so the Dodo step is skipped).

**7. Supabase redirect allowlist.** Google sign-in and email confirmation depend on the configuration in §6. Without `/dashboard/` on the allowlist, Supabase falls back to the site root and the landing forwards the tokens. At checkpoint 9, email confirmation and the reset link worked on the dev project with the `localhost` entries. **At checkpoint 15 Google sign-in passed on the dev project**, with the entry `http://localhost:5173/**` (the wildcard, because the job-page handoff returns with a query string; `docs/google-sign-in-setup.md`). The production allowlist is untested.

**8. ~~Cover-letter personalisation never spends a credit.~~ Done at checkpoint 3**, by the owner's decision: 1 credit buys a personalisation plus 1 free re-run, on the dashboard and in the popup (§0). The dashboard's half passed against real services at checkpoint 9; the popup's half reaches no store user (item 27). The popup's half was never reachable (item 27) and was removed at checkpoint 13: personalising is on the dashboard only.

**27. The popup cannot sign in, so its cover-letter AI is unreachable.** Pre-existing. Found at checkpoint 7. (Since checkpoint 9, with no release planned, the fix below reaches no store user; the same goes for item 28.) **The owner chose a) at checkpoint 8, and it is done:** signed out, the popup's Cover Letter tab says personalising is on the dashboard and opens its Cover Letter workspace (with `?extensionId=`, so versions saved there sync back to the popup's "Saved versions", ready to fill). The signed-in path was kept, dormant, for a sign-in later (option b), **and removed at checkpoint 13** (D5: no popup sign-in; it stays in git history). Reaches users with the next extension release (1.0.4).
- **Cause:** the popup keeps its own Supabase session in `chrome.storage.local` (`src/supabaseClient.js`), and nothing in it signs in: `signIn` and the extension's Google flow in `src/auth.js` (`chrome.identity.launchWebAuthFlow`) have no caller. Signing in on the website stores the session in the website's `localStorage`, which the extension cannot read. At `bae4abc` the only caller was the old dashboard rendered inside the extension at `?mode=dashboard`, which no button opened; this branch sends that address to the website.
- **Result:** in the popup's Cover Letter tab, "Personalize" stays greyed out, with no word of why. Templates, saved versions and "Fill page" still work. Autofill needs no session and is unaffected.
- **Options (the owner's call):**
  - **a)** Say so in the popup and send the user to the dashboard's Cover Letter workspace (`?view=cover`) to personalise. Smallest; honest; the popup's AI path stays dormant.
  - **b)** A sign-in in the popup: email and password, plus Google through the existing `launchWebAuthFlow` path (needs `https://<extension-id>.chromiumapp.org/` on Supabase's Redirect URLs, §9). The user signs in twice, once per surface; logging out of one leaves the other signed in.
  - **c)** Hand the website's session to the extension over `externally_connectable`. One sign-in, but both clients would then hold one refresh token, and Supabase rotates refresh tokens and can revoke the whole session when a used one comes back, signing out both. It also puts tokens on the extension's message channel. Not recommended without a design of its own.

**28. A cover-letter template made in the popup is lost at the next dashboard save.** Found at checkpoint 8. A side effect of checkpoint 2's sync fix (item 1); not released yet. **Fixed at checkpoint 13 with option a (D6):** the popup's templates are read-only, with "Manage templates on the dashboard"; nothing is made or edited there, so nothing is lost. Reaches users with 1.0.4.
- **Cause:** `fileSyncedProfile()` (`extension/profileSync.js`) replaces the extension profile's `coverLetters` with the dashboard's list, and the dashboard's list never holds the popup's templates: nothing syncs from the extension to the website.
- **Result:** a template added or uploaded in the popup, or an edit made to one there, disappears the next time the user saves on the dashboard (profile, answers or cover letters) with the extension connected. Templates and versions made on the dashboard are fine, and that is now where item 27 sends people.
- **Options (the owner's call; CLAUDE.md asks first for changes to the sync):**
  - **a)** Make the popup's templates read-only: no Upload, Add or editing there, and a pointer to the dashboard to manage them. Fits the popup's stance of not being a profile editor (`docs/app-flow.md` §1). Small; no change to the sync.
  - **b)** Merge by id in `fileSyncedProfile()`, keeping templates the dashboard does not have. But then a template deleted on the dashboard would live on in the extension, unless deletions are recorded (tombstones): more design than it looks.
  - **c)** Leave it, and say in the popup that templates made there are not kept.

**9. Logging out deletes this browser's profiles** (`user_profile` and `onextap_profiles`). Resumes and the avatar stay. **Decided at checkpoint 2: keep it** (the backend's behaviour).

**10. "Delete account" clears only this browser.** The extension's `chrome.storage` copy and other devices keep their local data. The dialog now says so. **Fixed at checkpoint 13 for 1.0.4 (D10):** after `DELETE /api/account` succeeds, the dashboard sends `ONEXTAP_WIPE_LOCAL`, and 1.0.4 removes every key on `src/localKeys.js`. The dialog says which case applies (cleared, kept by an older extension, none here), and a failed wipe is told in a toast. Store 1.0.2 can't be cleared from the page, and other devices still keep their copies.

**11. `npm test` failed on this machine for three environmental reasons.** All pre-existing, and all reproduce on the untouched original:
- ~~**Node 25 exposes a global `localStorage`**~~ — fixed at checkpoint 1 (`src/storage.js` checks for `getItem`).
- **`server/data/cached_jobs.json` is not in git.** `.gitignore` has `server/data/`, and git history has no such file, though `server/jobs/adapters/cache.js` and 3 tests expect ~40 synthetic listings there. At checkpoint 3 the owner put the file in place on this machine and chose to keep it untracked, so the 3 tests pass here and fail on a clone without it: copy it by hand (§9). To track it instead, `.gitignore`'s `server/data/` has to become `server/data/*` + `!server/data/cached_jobs.json` (a negation cannot re-include a file inside an ignored directory). Mind the hazard in `cache.js`'s header: with the file present, a local ingest against a real project seeds fake listings unless `ALLOW_CACHE_SOURCE=false` (which `server/.env.example` already sets).
- ~~**Windows line endings** break `test/server/logger.test.js`~~ — fixed at checkpoint 1 (splits on `/\r?\n/`).

**12. The published extension (1.0.2) still opens `onextap.com/?extensionId=…`.** (Checked in its installed files at checkpoint 10: it opens `https://www.onextap.com?extensionId=<id>`.) The landing forwards it to the dashboard (tested). A new release links straight to `/dashboard/`. Publishing is the owner's call.

**13. `dist/` was built here without a `.env`** at checkpoints 1 to 3; since checkpoint 6 with a `.env`, the production one until checkpoint 8 and the dev one since checkpoint 9. The rule below stands: build after the `.env` you mean. That build has no Supabase address, so its Supabase client cannot start (the dev dashboard without a `.env` stops on `supabaseUrl is required`; the popup uses the same `src/supabaseClient.js`). Run `npm run build` again once `.env` is in place, before loading the unpacked extension. **Checkpoint 13:** the store build has its own command, `npm run build:release`, which refuses unless `.env` holds production's addresses, so a release can't be built from the wrong one.

**33. ~~A stale `subscription.active` turns Premium back on.~~ Fixed at checkpoint 15, at the owner's request.** Found in B5's final review. A redelivered or resent activation of the account's linked subscription re-links it and sets Premium, `active` and a new `premium_since`, without asking Dodo (`activateSubscription()` in `server/subscriptionGuard.js`: "a redelivered activation … asks Dodo nothing"). The webhook answers 500 on purpose so Dodo redelivers, so an activation that failed, then a cancellation, then the redelivery, leaves a cancelled account Premium until the next dashboard load's `verify-premium` asks Dodo and turns it off; generations in between are free. A manual Resend from Dodo's delivery log does the same (it was done at checkpoint 15, while the subscription was still active). **Fixed:** on a redelivery `activateSubscription()` asks Dodo for the subscription's status and writes nothing if it has ended (outcome `ended`); if Dodo can't be asked it re-links as before. A redelivery keeps the first `premium_since`. Unit-tested.

**34. ~~`verify-premium` and the webhook disagree about `on_hold`.~~ Fixed at checkpoint 15, at the owner's request.** Found in B5's final review. Pre-existing logic, moved in B1. `subscription.on_hold` keeps Premium on during Dodo's payment retry; `GET /api/verify-premium` turns Premium off for any status but `active` and `trialing`, so a dashboard load during the retry ends Premium, and only a later `renewed` or `active` event restores it. **Fixed:** `verify-premium` ends Premium only when the subscription can no longer bill (`endsPremium()` in `server/subscriptionGuard.js`: cancelled, failed, expired), as the webhook does. Unit-tested; the route itself has no test (the harness has no database).

### Low

**14. ~~Landing copy that is still aspirational.~~ Rewritten at checkpoint 11 (B1)**, words only, after checking each claim against the code: an unknown field is left empty (nothing is flagged or bound), a profile custom field named the way forms print it fills it from then on, and Premium only skips the credit charge (same models, no support tier). The before → after list is in §0, checkpoint 11. The site does not say Premium uses the same AI as Free (the owner's call at checkpoint 11). **Still not quite true, kept by the owner's call at checkpoint 11:** "every field, on every board" (hero, About, FAQ 1); "activates automatically" (it is injected on demand); the demo's "Mapped" `work_authorization` and `years_of_experience` (no built-in match); "No limits on the AI" and "Unlimited AI answers" (every plan has an hourly ceiling of 30 drafts). What it said before:
- **The feature showcase's "Mapping" tab** describes flagging an unmapped field and binding it in one click. No such flow exists; custom profile fields are the closest thing.
- **The FAQ** says a new field is "flagged, never guessed".
- **"Priority support and early access"** is not something code can verify.

**15. ~~No "forgot password" flow.~~ Fixed at checkpoint 5:** "Forgot password?" in the sign-in window, and the `/reset-password/` page (§0). Needs `<site>/reset-password/` on Supabase's Redirect URLs. Tried with a real inbox on the dev project at checkpoint 9 (the owner reported it working).

**16. ~~The landing's sign-up form has no name field.~~ Fixed at checkpoint 5:** an optional name, stored as the account's `full_name`. Without one, the dashboard's name still falls back to the profile's, then the email's local part.

**17. The web dashboard can't read the open job page or fill a form.** It has no tab access, so job descriptions are pasted. The popup keeps both abilities. Since checkpoint 13, the job-page button hands a page's job to the dashboard (checked on real boards at checkpoint 15); **the rest is out of scope by owner decision, 2026-10-16** (the dashboard still can't fill forms).
- This also fixes a bug: the old dashboard's "scrape the active tab" scraped the dashboard itself, and for cover letters that overrode what the user pasted.
- The service worker's `SCRAPE_ACTIVE_TAB` is unchanged; it only makes sense from the popup.

**18. ~~Preview deployments call the production API.~~ Fixed at checkpoint 4:** with `VITE_API_URL` empty, a production website build calls its own origin, and the extension `https://www.onextap.com` (`src/config.js`).

**19. Leftover code.**
- ~~`src/index.css` still holds the old dashboard's CSS: dead but harmless.~~ Not dead (checked at checkpoint 11): `src/popup.jsx` imports it as the popup's Tailwind entry. Kept.
- `src/consent.js` is unused, and kept on purpose as the future analytics consent gate.

**20. ~~Unknown URLs get Vercel's default 404.~~ Fixed at checkpoint 4:** `web/404.html` (a Vite entry, so it shares the site's styles), built to `dist-dashboard/404.html`.

**21. ~~Job Matches shows "Scoring 30 of 30 jobs" immediately.~~ Fixed at checkpoint 11:** the label claims no running count. It reads "Scoring the closest of N jobs in the pool", with N from `/api/jobs/meta` and only while no filter is applied, else "Scoring the closest jobs in the pool" (`web/dashboard/js/ws/job-matches-label.js`, unit-tested). Real ranks ran at checkpoint 15; the label itself was not looked at, and no e2e covers Job Matches.

**22. ~~No application-type picker on the web dashboard.~~ Ready at checkpoint 16, switched off.** Back in at checkpoint 15 (the owner, 2026-10-21: "will turn the options on soon"). B6-1 made the types one switch: uncomment the ids in `LISTED_TYPE_IDS` (`src/applicationTypes.js`) and both surfaces show a picker and follow the type; tested with all four listed. 1.0.4 ships Job only (the owner's call): the extension's list is in the store zip, so turning the types on there is a new store release; on the website, a deploy.

**23. The landing's "signed in?" check reads Supabase's default storage key** (`sb-<ref>-auth-token`), in `web/src/app/backend.js`. A custom `storageKey` would break it. **Checkpoint 11:** worked out in one pure place, `web/src/app/session.js`, and `test/web/session.test.js` builds real supabase-js clients with `src/supabaseClient.js`'s options and fails if the keys ever differ, a custom `storageKey` included. Loading the SDK on the landing just to ask would cost its first paint. **Fixed at checkpoint 13:** `src/supabaseSessionKey.js` computes the key once; `src/supabaseClient.js` passes it as its `storageKey` (the same value as supabase-js's default, so no session moved), and the landing and the extension's wipe import it.

**24. ~~The website never installs the client logger's global handlers.~~ Fixed at checkpoint 3:** every website entry calls `installGlobalErrorHandlers()`, so uncaught errors go through the logger and `__onextapIssues()` works in the console there too.

**31. Resume upload goes through the extension when it is installed.** `src/resumeParse.js` sends `PARSE_RESUME` to the service worker, which posts to the API address built into the extension. With the store build on a local site, that is production's API with a dev token: a 401. In production it works, but it ties the website to the old worker (the store's 1.0.2 replies with `data` but no `text`, so it drops the resume text, and the page falls back to a rougher parse). `parseResumeViaApi()` already does the same without the extension. Found at checkpoint 9. **Proposed:** always call the API directly. Decided at planning (session 6): option c. **Fixed at checkpoint 11 (B1):** `src/resumeParse.js` always calls `POST /api/parse-resume` itself, on every surface; the website never sends `PARSE_RESUME`, and the worker still answers it for the website already deployed. The legacy e2e parses a resume with store 1.0.2 installed, transcription included.

**32. Seen during the real-service run, not fixed.** From one run each, so impressions, not measurements:
- Answer Studio's "Improve" left a draft with more claims the resume does not back (1 → 4). The claim check flagged all four; the improvement prompt invents figures.
- Job Matches lists "HTML · required" as not in the resume beside a matched "HTML5".
- A rank took 27s; the page says "usually 5-20 seconds".

**Addressed in code at checkpoint 12 (B2), none of it measured against a real service yet:**
- Improve (Answer Studio's, an explicit `kind: 'answer'` with a draft): the prompt carries `IMPROVE_FACTS_RULE` (`server/prompts/answerVault.js`): no number, employer, title or tool that is in neither the profile nor the draft, though the target organisation and role may be named. After the model answers, `server/lib/improveGuard.js` counts unbacked claims in the old draft and the new one; more in the new one means one retry, with the offending sentences listed, and the answer with fewer flags is kept. No retry starts after 30 s into the request, and the retry has a 15 s timeout. It's not charged again, and the flags returned are those of the answer kept. Cover letters and old clients get exactly the old prompt.
- HTML vs HTML5: an explicit list of versioned names (`VERSIONED_NAMES` in `src/matching/lexicon.js`: html, css, php, vue, angular, bootstrap, webpack, java, swift, oauth) folds `html5`, `html-5`, `css3`, `vue3` and the like in extraction, in stored job terms and in the claim check. S3, EC2, Web3, ES6, D3, K8s, C++ and Python 2/3 are unchanged (tests). Plain "HTML5" already matched through an alias, so the chip seen in the real run may have been the model's.
- The 27 s: a default rank is one model call writing ~3,600 tokens, so there is nothing independent to parallelise (splitting the batch would cost more of the 20-a-day Gemini quota and move scores). The likely cause is the model order: `server/.env.example`'s commented `GEMINI_RANK_MODELS` listed the slowest model first, and a model that can't finish 30 jobs inside `GEMINI_RANK_TIMEOUT_MS` (25 s) times out before the next one answers. The example line now matches the code's default order. Every stage is timed (debug logs and `meta.timings`); a broadening loop no longer re-scores jobs an earlier loop scored. The page now says "usually takes 10–30 seconds, and longer when the AI service is busy". To check in B4: the dev env's `GEMINI_RANK_MODELS` order (pass/fail only) and `meta.timings` from a real rank.

**Measured against real services at checkpoint 15:**
- The rank chain: `GEMINI_RANK_MODELS` unset on dev, so the code's order; all five ids on the dev key (checkpoint 14).
- **A real fault, fixed:** with the owner's profile, the whole pool's 30-job reply ran past `RANK_MAX_TOKENS` (5,000) and was cut off, and the parser took the first job's `matchedSignals` for the answer: 0 of 30 scored by the model, 3 results, twice (23.0 s, 14.7 s). `parseJsonArrayLenient()` now keeps a cut-off array's finished entries: the next rank had 29 of 30, 26 results, 23.1 s. A filtered 13 took 8.4 s, all scored; cache hits ~0.37 s.
- **The budget, raised at checkpoint 15 at the owner's request:** 30 jobs with the owner's profile needed ~5,200 output tokens, so `RANK_MAX_TOKENS` is 6,500 (not 8,000: a longer reply nears `GEMINI_RANK_TIMEOUT_MS`, 25 s). Not measured against Gemini since. A richer profile still loses only its tail, to keyword scoring, thanks to the parse fix.
- The Improve guard ran (its added claim was in the draft, so no retry); its retry branch has not met a real reply. "HTML" vs "HTML5" was not seen in a real rank's chips this time.

**25. ~~Answer Studio and cover letters are charged by the client, after the fact.~~ Charged on the server since checkpoint 12, and verified against real services at checkpoint 15** (migration 007 on the dev project: §5). Since checkpoint 15, by the owner's call, an answer's charge grants two free improvements, not three. The history: pre-existing for Answer Studio, and cover letters now follow the same pattern: the page calls `POST /api/answer-vault/generate`, which charges nothing, and then `POST /api/credits/deduct`. A modified client can skip the second call and generate for free. The balance itself cannot be tampered with (rule 6), and "Explain my fit" is charged inside its own route, so this is the one gap. Closing it means charging in the generate route and keeping the free improvements and re-runs on the server: a pricing-adjacent change, so the owner's call. Found at checkpoint 3. **Design written at checkpoint 4:** `docs/plans/completed/server-side-generation-charging.md`. **The owner chose "not now" at checkpoint 5**; the hourly ceiling added then (`server/generateLimit.js`) bounds the quota damage, not the free drafts. **Decided at planning (D7), fixed in code at checkpoint 12 (B2), not applied anywhere:** the generate route spends before the model through `spend_generation()` (migration 007), gives the spend back through `undo_generation()` if the generation fails, and keeps the free improvements and re-runs on the server as allowances; `POST /api/credits/deduct` is a no-op that answers with the balance. "Explain my fit" spends through the same function, and since checkpoint 13 (B3-D) before its analysis, like the generate route. Until 007 is applied, both routes refuse with a 503 (fail closed). Details in §0, checkpoint 12. **Left open:** `kind` is the client's word, so a modified client can send cover letters as `answer` and get 2 untied follow-ups instead of 1 re-run (1 credit buys at most 3 generations, under the hourly cap; accepted by the owner at checkpoint 12); a request the client gives up on after the server spent is charged with nothing shown (the 90 s client timeout; the Improve retry is bounded to stay well inside it); a refused generation still uses an hourly slot; and cover letters with an empty description all share one re-run key (`applicationKey('')`), so an old or modified client could spend one such letter's re-run on another (the dashboard won't personalise without a description). **Fixed at checkpoint 15:** a cover letter with no description grants no re-run.

**35. ~~An unsaved answer's improvements are lost on a reload.~~ Fixed at checkpoint 15, at the owner's request.** Seen at checkpoint 15. The allowance id a paid answer gets is kept only with a saved answer; reload the page (or start a new question) before saving, and the next Improve on that text is charged, while the allowance stays in the database, unused. **Fixed:** the unsaved answer, its question and its allowance are kept in `sessionStorage` for the tab (on the device, rule 8) and come back after a reload; saving, "New answer", a new question or another profile drops them. e2e: `web/tests/dashboard.spec.js`.

**36. The API's CORS check matches origins by prefix.** Found by B5's security review; pre-existing (moved in B1). `startsWith` accepts `https://onextap.com.evil.example` as an allowed origin. The impact is small: the API authenticates with Bearer tokens, not cookies, so a foreign page gets nothing it couldn't ask for itself. Worth an exact-origin comparison when that code is next touched.

**37. The job-page button can't reach a form inside an iframe.** Seen at checkpoint 15 on MyGreenhouse (`my.greenhouse.io`), Greenhouse's job-seeker portal: no button, while the same posting on the board's own page works. `content.js` runs in the top frame only (activeTab reaches the tab's own origin), by design; company career sites that embed a board's form in an iframe behave the same. Reaching them would need host permissions for the boards (CLAUDE.md asks first). **The owner, 2026-10-21: "it works as intended". No change.**

**38. `undo_generation()` gives a free follow-up its use back without a receipt. Guarded in the server at checkpoint 15.** Found in B5's final review. Unlike a charge's refund (gated by deleting its allowance row), undoing a follow-up adds a use back each time it is called. Latent: each route undoes a failed generation once. Since checkpoint 15 `undoGeneration()` (`server/lib/credits.js`) sends one undo per spend, whatever asks again (tested). The function itself still has no receipt: a caller that retried after a timeout could not tell whether the first landed. A real fix is a new migration, if that ever matters.

**39. Any page on an allowed origin can wipe the extension's local data. No change, checkpoint 15.** Found in B5's final review. `ONEXTAP_WIPE_LOCAL` is accepted from any `site` sender, by the plan's §3 design (the dashboard sends it after `DELETE /api/account`). A script running on `www.onextap.com` (or, on a dev build, anything on `localhost:5173`) could erase a user's profiles from 1.0.4. No change, because the gate would protect nothing: a script on those origins can already overwrite the extension's profile with `ONEXTAP_SYNC_DATA` (as since 1.0.2) and delete the account through the API with its token. The release manifest narrows the origins to onextap.com.

**40. Switching the application type remounts the open workspace.** Found in B6's review; only reachable once more than one type is listed. Picking a type in the settings menu redraws the open workspace under its new name, so an unsaved Answer Studio draft or Cover Letter edit is lost without a prompt. Worth a confirm (or keeping the draft) before the types are turned on.

**41. Job-worded fields under the essay types.** Found in B6's review. Under College or Scholarship, Answer Studio's fields still say "Company" and "Job description", and that is what the request's context lines carry, while the task hint talks about the programme. The labels are on the owner's list of job-only lines (B6); the landing's copy is the owner's call.

**42. The scraper reads an essay-classed question on a job page.** A trade-off since B6-1 (`docs/extension-protocol.md`, the scrapers): the scraper does not know the application type, so a job application page whose single question sits in an `essay` or `personal-statement` class with its textarea gives that question as the description. A wrapper holding more than one textarea is treated as the form and skipped.

**43. ~~A signed-in user could set their own credits and Premium.~~ Fixed on production 2026-11-03 (migration 008).** Pre-existing; found in B2 (checkpoint 12) and kept out of the repo until production was fixed. `schema.sql`'s "Users can update own profile" policy limited rows, not columns, and Supabase grants UPDATE on every column to `authenticated` by default, so a signed-in browser could PATCH its own `credits` or `is_premium` through the REST API with the public anon key, defeating server-side charging. No client wrote `profiles`. **Fixed:** the policy is dropped and INSERT/UPDATE/DELETE on `profiles` and `credit_transactions` revoked from `anon` and `authenticated` (dev 2026-10-17, production 2026-11-03, before the deploy); `schema.sql` carries the same statements, and `test/rules/rule6-no-browser-writes.test.js` fails if a write policy or a browser write grant comes back.

### Found and fixed along the way (for the record)

- The old dashboard sent the dashboard's own page text to the AI as "the job description" (item 17).
- The popup's Dashboard button passed its click event as the `?view=` value.
- A redirect loop between the landing and the dashboard when a stored session is dead is prevented: the dashboard drops the session before redirecting, and the landing always opens the sign-in window.
- Cover-letter edits no longer get lost when leaving the workspace or switching profile mid-save.
- "Explain my fit" cut off mid-JSON by a token cap that `gpt-oss-120b`'s reasoning shares (checkpoint 9).
- An ERROR logged on every Pro account's deletion, for a webhook that arrives after the profile is gone (checkpoint 9).
- Job Matches' whole-pool rank keyword-scored every job when the model's reply was cut off at its token budget: the parser read a list nested in the first job (checkpoint 15).
- The job-page handoff sent the application form's text as the job description (Lever's `/apply`, Greenhouse's `<main>`); the scrapers skip application controls now (checkpoint 15).
- The popup's profile dropdown opened behind the tab buttons (checkpoint 15).
- The webhook logged the raw payload, the customer's email included, when it could not resolve a user (checkpoint 15).
- A redelivered `subscription.active` could switch a cancelled subscription's Premium back on; `verify-premium` ended Premium during Dodo's payment retry (checkpoint 15, items 33 and 34).

---

## 8. Housekeeping

- The mock servers and scratch builds lived outside the repo, and their `.claude/launch.json` entries were removed. `.claude/launch.json` now has `web` (the site on 5173), `api` (the server on 3001) and `web-preview`.
- Committed on the branch `merge/web-dashboard`, one commit per checkpoint, and pushed to `latest` (`github.com/UncannySteel/OneXtap-latest`) from checkpoint 4 on. Nothing has been deployed.

---

## 9. Setting up on another machine

The code travels through GitHub. These things do not, and the next machine
needs them before anything can be tested against real services.

### Getting the code

- It is on GitHub: `https://github.com/UncannySteel/OneXtap-latest` (public),
  branch `merge/web-dashboard`, which is the repo's default branch. So
  `git clone https://github.com/UncannySteel/OneXtap-latest.git` is all it
  takes.
- On this machine the remote is `latest` (`origin` is still the backend's
  repo, `Aiko002/Onextap`, and was never pushed to). New commits here go up
  with `git push latest merge/web-dashboard`.

### Software

- Git, and Node.js **21 or later** with npm (22 LTS is fine; this machine ran
  25.8). Node 18 runs the app but not `npm test`, which passes a glob to
  `node --test`.
- Google Chrome, to load the unpacked extension.
- For `npm run test:e2e`, Playwright's browsers, once:
  `npx playwright install chromium webkit`. That also installs the full
  Chromium that `npm run test:e2e:extension` needs (extensions do not load in
  the headless shell). If it fails to start with "side-by-side configuration
  is incorrect", as on the first machine, copy its `chrome-win64` folder
  to `%USERPROFILE%\onextap-e2e\chrome-win` and set `E2E_CHROMIUM_PATH` to
  the copy's `chrome.exe`. Not to a folder directly under `%LOCALAPPDATA%`:
  on the first machine a copy there fails the same way.

### Files that are not in git

| File | Holds | From |
| --- | --- | --- |
| `.env` | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_URL=http://localhost:3001`, `VITE_DASHBOARD_URL=http://localhost:5173` | `.env.example`, with the dev project's values |
| `server/.env` | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, the Dodo test-mode key, webhook secret and product id, `CLIENT_URL=http://localhost:5173`, `RESEND_API_KEY` | `server/.env.example`, which documents the optional rest |

Never commit either `.env` (both are gitignored; CLAUDE.md rule 10).

### Accounts and settings, on a dev project

- **Supabase**, a dev project, not production (CLAUDE.md asks first for
  anything against production):
  - SQL Editor: `supabase/schema.sql`, then
    `supabase/migrations/002_rank_cache.sql` and
    `supabase/migrations/006_generation_rate_limit.sql` (`schema.sql` already
    includes 001, 003, 004 and 005, and since checkpoint 12 007's block;
    a project made before that runs `007_generation_charges.sql` itself, or
    every generation answers 503). Record it in
    `supabase/migrations/README.md`.
  - Authentication: the email provider (decide whether addresses must be
    confirmed), and Google if Google sign-in is to be tested:
    `docs/google-sign-in-setup.md` has the steps (it was off on the dev
    project until checkpoint 15).
  - URL Configuration → Redirect URLs: `http://localhost:5173/**` (the
    wildcard: the job-page handoff comes back with a query string), which
    covers `/dashboard/` and `/reset-password/` (the reset email's link), and
    `https://<extension-id>.chromiumapp.org/` with the unpacked extension's ID
    (shown at `chrome://extensions`), for Google sign-in from the popup if
    §7 item 27 gives it one (nothing in the popup signs in today).
- **Dodo Payments**, test mode: a subscription product, an API key, a webhook
  secret, and the customer portal enabled. For webhooks to reach a local
  server, point the webhook at a tunnel to `http://localhost:3001/api/webhook`.
  What worked at checkpoint 9, on Windows:
  - `winget install --id Cloudflare.cloudflared`, then, in a **new** terminal
    (the old one keeps its PATH; the binary is in
    `C:\Program Files (x86)\cloudflared\`),
    `cloudflared tunnel --url http://localhost:3001`. No account needed. It
    prints a `https://<words>.trycloudflare.com` address; the first request
    can time out, so run it again.
  - Dodo's endpoint is that address **plus `/api/webhook`**. The address
    changes every time the tunnel restarts, so update the endpoint then.
  - Copy the signing secret with Dodo's copy button into
    `DODO_PAYMENTS_WEBHOOK_KEY`: `whsec_` and then base64. Restart the API
    after changing `server/.env` (`node --watch` does not watch it).
  - If Premium does not arrive, read the API log: a 404 on the webhook path
    is the endpoint URL; "Base64Coder: incorrect characters for decoding" is
    the secret itself, not the signature. Then resend from Dodo's delivery
    log.
  - At checkpoint 15, a new tunnel meant **editing** the existing endpoint's
    URL in Dodo, which keeps its signing secret, so `server/.env` did not
    change. Resending from the delivery log: the newest event of a type may
    not be listed first, so pick it by its subscription id.
- **Groq** and **Gemini** keys. Check which Groq model ids the key can reach
  (`server/.env.example` says how).
- **Resend**, to test the feedback form (mind its sandbox limit, in
  `server/.env.example`).
- **A job index** for Job Matches: `docs/job-index.md` (or the made-up sample).

### First run

```bash
npm install && npm run server:install
# put .env, server/.env and server/data/cached_jobs.json in place
npm run lint          # expect 0 errors, 0 warnings
npm test              # expect 0 fail (see §5 for the current count)
npm run test:e2e      # expect every test to pass
npm run test:e2e:extension   # needs port 5173 free; E2E_CHROMIUM_PATH and E2E_LEGACY_EXTENSION_PATH on this machine
npm run build         # after .env: then Load unpacked → dist/ at chrome://extensions
npm run server:dev    # API on :3001
npm run dev           # the site on :5173
```

Open the dashboard from the extension's popup: it passes the unpacked
extension's ID, which the sync needs. A tab opened any other way (the
confirmation email's link, say) has no `?extensionId=`, so the site looks
for the store's ID and says "Saved on this device" (seen at checkpoint 15;
production always uses the store's ID).

In the Claude desktop app, `.claude/launch.json` also has `api-debug` (the
API with `LOG_LEVEL=debug`, which logs `rank timings`) and `api-limit2`
(`GENERATE_LIMIT_PER_HOUR=2` for the hourly-ceiling check), set in the
launch environment rather than `server/.env`.

### Then check by hand

Nothing automated covers these. The list in §7 item 2, plus what later
sessions added. At checkpoint 9 all of it passed except where marked
(profile sync and forgot password on the owner's word; the sub-checks
inside forgot password were not reported one by one). At checkpoint 15 the
plan's B4 table ran in full against the dev project (§5): its list is the
fuller one for a next run (`docs/plans/completed/completion-plan.md`, B4).

Keep test data fictional: a made-up resume and job description go to Gemini
and Groq like real ones would (CLAUDE.md rule 8).

- **Profile sync, with the extension loaded** (§7 item 1): save a profile on
  the dashboard, open the popup: the dashboard's profile is the active one,
  and autofill uses it. Automated against stubs since checkpoint 7; by hand,
  it adds a real sign-in.
- **Cover-letter credits** (§7 item 8), on the dashboard: the first
  personalisation spends a credit, its re-run is free, and a new job
  description spends again. The popup's Cover tab is read-only since
  checkpoint 13: "Manage templates on the dashboard" opens that workspace,
  and a version saved there is offered to fill on a real job page.
- **Forgot password, with a real inbox** (§7 item 15): ask for a link, open
  it, set a new password, sign in with it. Also an expired link (use one
  twice) and the "wait a minute" answer (ask twice quickly).
- **A name on sign-up** (§7 item 16): the dashboard greets the new account by
  it.
- **The draft ceiling** (passed at checkpoint 15): with `GENERATE_LIMIT_PER_HOUR=2` on the dev server,
  the third draft in Answer Studio says to try again later, and no credit is
  spent on it. Then check the server log has no "generation limit
  unavailable" warning (the migration is in). Remove the setting and restart
  the API afterwards.
- `__onextapIssues()` answers in the dashboard's console.
- **One account, one subscription** (§7 item 30). **Passed at checkpoint 15.** Open the
  dashboard in two tabs, Manage subscription in both. Tab 1: Upgrade, pay
  with the test card, come back. Tab 2, not refreshed: Upgrade and pay
  again. Expect: Pro on the account; a warning in the API log that the
  second subscription was cancelled, naming both; Dodo showing one active
  and one cancelled. Refund the second payment in Dodo's test dashboard.
  Back in tab 1, Manage subscription should say "Payment received" until
  Pro arrives, not "Upgrade".
- **With the store extension (1.0.2)**, if you want to see §7 item 1 for
  yourself. Install it from the store, open its popup once, save a profile
  on `localhost:5173/dashboard/` (the store build's `externally_connectable`
  allows that origin, checked at checkpoint 10), and reopen the popup.
  Expected, from the code: still "Welcome to Onextap". At checkpoint 15 the
  dashboard's side passed with 1.0.2 (the out-of-date notice, resume upload
  through the API, deletion's "this browser only"); the popup's stale copy
  was not looked at again.

### Deploying (Vercel)

**`docs/deploy-checklist.md` is the order of operations** (written at
checkpoint 15, nothing in it done yet); this section is the background.

This repo deploys as it is: `vercel.json` builds the website
(`vite build --config vite.dashboard.config.js` → `dist-dashboard/`), serves
`api/index.js` as one function under `/api/` (60 s limit), and runs the
ingest cron daily at 06:00 UTC. What the Vercel project needs:

- **Build-time variables** (inlined into the website): `VITE_SUPABASE_URL`,
  `VITE_SUPABASE_ANON_KEY`, `VITE_DASHBOARD_URL` (the site's origin). Leave
  `VITE_API_URL` empty: the site then calls its own `/api/`.
- **Server variables**: everything in `server/.env` above, with
  `CLIENT_URL` set to the site's origin (checkout returns there, and it is the
  API's allowed CORS origin), `CRON_SECRET` set (Vercel sends it to the cron
  route; unset, the route answers 503), `ALLOW_CACHE_SOURCE=false`, and
  `DODO_PAYMENTS_ENVIRONMENT=live_mode` only when taking real payments.
- **The domain matters for the extension.** `extension/manifest.json` lets
  only `https://www.onextap.com`, `https://onextap.com` and
  `http://localhost:5173` message the extension. On any other domain the
  dashboard still works, but cannot sync profiles to the extension. Serving
  it elsewhere means widening `externally_connectable` and a new extension
  release (CLAUDE.md: ask first).
- **Supabase** (the production project, this time; CLAUDE.md: ask first):
  Redirect URLs for `https://<domain>/dashboard/**` and
  `https://<domain>/reset-password/` (the Site URL can stay the root), and
  migrations **006** (`generation_rate_limit`) and **007**
  (`generation_charges`): production has 001–005
  (`supabase/migrations/README.md`). **007 must be applied before the server
  that needs it**: without it every generation and "Explain my fit" answers
  503. 006 can lag (the ceiling fails open). Record each apply in the
  ledger. The checklist starts these steps with the owner's private runbook.
- **Optional server variable**: `GENERATE_LIMIT_PER_HOUR` (default 30).
- **Dodo**: the webhook pointed at `https://<domain>/api/webhook`, and the
  customer portal enabled.
- **The extension**: `npm run build:release` with `.env` holding the
  production values (it refuses anything else) for the Web Store release:
  batch B6 builds the zip, the owner submits it (§6).
- **Order**: deploying fixes the credit-minting route (§7 item 26) on the
  website's API at once. The extension's changes (profile sync, the job-page
  button, the read-only Cover tab, the wipe) reach users only with the 1.0.4
  release; 1.0.4 keeps answering everything the site already deployed sends,
  so either can go first (the checklist's compatibility matrix).

### For Claude on that machine

- Claude's memory from this machine does not travel: this file is the record.
  Start with "read HANDOVER.md and proceed"; §0's last entry is where things
  stand.
- Claude may not type credentials into Supabase's sign-in (a hosted service).
  The owner signs up or in, and clicks confirmation emails and "Delete
  account"; Claude drives the rest, and asks before a Dodo test-mode checkout.
- `.claude/launch.json` (in the repo) has the preview configurations: `web`,
  `api` and `web-preview`.
