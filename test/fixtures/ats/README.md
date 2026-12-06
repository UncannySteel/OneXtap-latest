# ATS fixtures

Real responses from the public ATS job-board APIs, fetched on 2026-12-05 with the collector's User-Agent: `greenhouse-figma.json` and `greenhouse-stripe.json` from `https://boards-api.greenhouse.io/v1/boards/{figma,stripe}/jobs?content=true`, and `lever-spotify.json` from `https://api.lever.co/v0/postings/spotify?mode=json`. Each response envelope is kept as it was and every kept posting is byte-for-byte unmodified (only pretty-printed); the only trimming is the job list, cut to 8-9 postings chosen for varied locations, workplace types and country formats. `meta.total` in the Greenhouse files is therefore the live board size (132 and 750), not the number of postings in the file. Used offline by `test/collector/sources.test.js`; do not edit by hand, re-fetch instead.

## Ashby

`ashby-ramp.json` (14 postings, about 200 KB) and `ashby-notion.json` (7 postings), fetched on 2026-12-05 from `https://api.ashbyhq.com/posting-api/job-board/{ramp,notion}` with the collector's User-Agent. The envelope (`jobs`, `apiVersion`) is kept and every kept posting is byte-for-byte unmodified (only pretty-printed), but the `jobs` list is a subset of the live board (185 and 177 postings), chosen as the smallest postings covering: Hybrid with `isRemote: true` and no remote location; `workplaceType` Remote; OnSite; Hybrid with `Remote (...)` secondary locations; titles with a leading space (ramp); `addressCountry` names ("USA", "United States", "United Kingdom", "Japan"). `workplaceType: null` exists only on notion, so that case comes from the second file. Used offline by `test/collector/ashby.test.js`; do not edit by hand, re-fetch instead.

## SmartRecruiters

Fetched on 2026-12-06 with the collector's User-Agent from `https://api.smartrecruiters.com/v1/companies/{slug}/postings` (list) and `.../postings/{id}` (detail). Every kept entry is byte-for-byte unmodified (only pretty-printed).

- `smartrecruiters-list-mixed.json`: 15 entries **combined from two live list pages** (`?limit=100&offset=0`): 10 from Freshworks (envelope kept from that page: `offset` 0, `limit` 100, `totalFound` 111, which is the Freshworks board size, not the number of entries here) and 5 from Ubisoft2 (238 live). Chosen to cover: remote (`remote: true`), hybrid (`hybrid: true`), on-site (both false), empty-part locations ("Bengaluru, , India", "Guarulhos, , Brazil"), `language.code` `en`, `en-GB`, `fr` and `fr-CA`, and the lowercase ISO-2 `location.country`. All are `visibility: PUBLIC`.
- `smartrecruiters-detail-freshworks.json` (Freshworks `744000164381398`, a remote posting with all four `jobAd.sections`) and `smartrecruiters-detail-ubisoft2.json` (Ubisoft2 `744000165328800`, French text with `&#xa0;` entities and an empty `additionalInformation`): the full detail responses.

An unknown posting id answers 404 with `{"httpCode":404,"code":"RESOURCE_NOT_FOUND",...}`, and an unknown slug answers 200 with `totalFound: 0`; neither is saved as a file. Used offline by `test/collector/smartrecruiters.test.js`; do not edit by hand, re-fetch instead.
