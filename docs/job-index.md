# The job index

Job Matches reads a static index of open jobs: `manifest.json` and gzipped
shards. The browser downloads it from `/jobs-index/` and does all the matching
(`src/jobmatch/`). No database, no cron and no server route is involved.

## Who builds it

A separate **public** repo, `tidal-umber`, whose GitHub Action runs every night
(21:30 UTC), reads public job boards and publishes to GitHub Pages. It holds the
collector and the word lists only. Keep out of it: this product's name, anything
from `server/` or `web/`, and the scoring (`candidate.js`, `score.js`,
`experience.js`, `data/scoring.js`).

GitHub stops a public repo's schedule after 60 days without a commit. If the
index stops changing, open the repo's Actions tab and turn it back on.

## How the site gets it

- Production: `vercel.json` rewrites `/jobs-index/:path*` to the Pages address,
  so visitors only see this site. Without it, or when Pages is down, the page
  says the index is not available.
- `VITE_JOBS_INDEX_URL` overrides the address at build time.
- `?jobsIndex=/some-path/` overrides it for one visit, same origin only.
  `/dashboard/?jobsIndex=/jobs-index-sample/#/job-matches` shows made-up jobs.
- Locally: run `npm run sweep` in the collector's folder and copy its `out/`
  to `web/public/jobs-index/` (gitignored).

## How a posting gets its country

`src/jobmatch/location.js` reads the location text when the index is built, so a
change there shows on the site only after the collector has the new file and has
run. `extractorVersion` in `manifest.json` says which reader built the index
(`EXTRACTOR_VERSION` in `extract.js`: raise it with such a change).

- A US state code with a ZIP of that state is a US address ("Fort Wayne, IN
  46802" is not India). The state's ZIP ranges are `us_zips` in
  `data/locations.js`.
- A place that names no country is read by its postcode when only one country
  writes it that way: UK, Canada, or an Indian PIN code written "PIN 635109",
  "Hosur - 635109" or "635 109". A bare 5- or 6-digit number stays unknown.

## Changing the word lists

This repo holds the originals. Skill and role ids must match on both sides, or
matches go missing without an error, so after changing `src/jobmatch/` or
`src/jobdetail/`:

```powershell
node scripts/sync-collector.mjs ../tidal-umber
```

Then commit and push there; `--check` only reports differences. After a change
to the index's format, rebuild the sample: `node scripts/make-sample-index.mjs`.
