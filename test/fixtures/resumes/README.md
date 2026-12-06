# Resume fixtures

Fictional parsed resumes in the shape the client stores (`ParsedResume` in
`src/resumeStore.js`: `skills`, `titles` most recent first, `yearsExperience`,
`summary`, `experience`, `education`, plus `cvText`). Every name, email,
phone number and company ("Acme Payments", "Globex Commerce", ...) is made up;
`example.com` addresses only. No real person's data belongs here (CLAUDE.md
rule 8).

| File | Profile | Used for |
| --- | --- | --- |
| `sdet.json` | SDET, about 5 years: Selenium, Playwright, Java, Python, REST Assured, Postman, Jenkins, API testing; India | `scripts/feed-acceptance.mjs` (the SDET end-to-end check) and calibration |
| `backend.json` | Backend, about 6 years: Java, Spring Boot, Kafka, PostgreSQL, AWS | calibration: a second role family |
| `data.json` | Data engineer, about 4 years: Python, SQL, Spark, Airflow, dbt, Snowflake | calibration: a third role family |
| `frontend.json` | Frontend, about 5 years: React, TypeScript | calibration (optional extra) |

`scripts/calibrate-matching.mjs export` reads every `*.json` here by default.
