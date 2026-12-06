# Supabase Edge Functions

## `embed`

Turns text into 384-number `gte-small` embeddings for the job feed
(`docs/plans/active/job-feed.md`, "`embed` Edge Function"). The collector
embeds job postings with it, and `server/routes/feed.js` embeds a resume
profile with it, both through `server/lib/embedClient.js`.

`POST { "texts": ["..."] }` (1 to 32 strings, each cut to 8,000 characters)
returns `{ "embeddings": [[...384 numbers...], ...] }`, in the order sent.
Answers: 405 not POST, 401 key missing or wrong, 400 bad body, 413 body over
1 MB, 500 `{ "error": "embedding failed" }` (no details). The function
accepts only a project secret, in `Authorization: Bearer <key>` or `apikey:
<key>`, compared in constant time with `SUPABASE_SERVICE_ROLE_KEY` or a value
of `SUPABASE_SECRET_KEYS`. It never echoes or logs a text; it logs counts.

Files: `embed/index.ts` (Deno entry: the model session and `Deno.serve`),
`embed/handler.js` (auth, validation, the loop; runs unchanged under Node,
where `test/embedFunction/handler.test.js` tests it).

### Deploy

```
supabase functions deploy embed --no-verify-jwt --project-ref <ref>
```

`--no-verify-jwt` because the caller is a server holding a secret key, not a
signed-in user: the handler checks the key itself. The function needs no
secrets of its own; the Edge runtime provides `SUPABASE_SERVICE_ROLE_KEY` and
`SUPABASE_SECRET_KEYS`. Callers set `EMBED_URL` (default
`${SUPABASE_URL}/functions/v1/embed`) and use `SUPABASE_SERVICE_ROLE_KEY`.

### Smoke test

```
curl -sS -X POST "https://<ref>.supabase.co/functions/v1/embed" \
  -H "Authorization: Bearer <your-service-role-key>" \
  -H "Content-Type: application/json" \
  -d '{"texts":["Senior test engineer. Skills: Python, Selenium."]}' \
  | head -c 200
```

Expect `{"embeddings":[[0.0...`; a wrong key gives `401 {"error":"unauthorized"}`.
Do not paste a real key into a file or a shell history you keep.

### Limits

- 2 s CPU per invocation and 150 s wall clock (free plan), 256 MB. The model
  runs one text per call, 16 texts of about 1,800 characters take about 3 s
  wall locally. Whether hosted inference counts toward the CPU limit is not
  documented, so a batch that hits it answers **546**; the client then halves
  the batch and retries the halves, down to single texts, and only a single
  text that still fails is an error.
- Invocation budget: the free plan allows 500,000 invocations a month. A
  collector run sends `ceil(texts / EMBED_BATCH)` invocations (16 texts a
  batch: `EMBED_MAX_PER_RUN` 20,000 texts is at most 1,250). A first full
  load of 150,000 jobs is about 9,400 invocations, spread over several daily
  runs by `EMBED_MAX_PER_RUN`; later runs only embed new and changed postings.
  Each resume update is one invocation. Splitting after 546 multiplies a
  batch's invocations, so watch `embed_invocations` in `collector_runs.notes`.

### Privacy

Text built from a resume (titles, skills, summary, experience bullets) passes
through this function transiently: it is embedded and the vector is returned;
nothing is stored or logged by this code (CLAUDE.md rule 8). It is still a
destination for profile data, so the privacy page
(`web/src/pages/privacy/privacy.html`) must say so before the feed ships.
