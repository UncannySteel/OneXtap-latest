// Entry point for the daily collector run (GitHub Actions: collect-jobs.yml;
// locally: `node collector/run.js` with server/.env).
//
// load-env.js must be the first import: it fills process.env from
// server/.env locally (CI supplies real env and dotenv never overrides it),
// and the logger reads LOG_LEVEL when it loads. The Supabase client is built
// when server/supabase.js loads, so that, db.js and the sources are imported
// dynamically, only after the two required variables are known to be set.
// The matching dictionaries (matching/config/*.json) are loaded once per run.

import '../server/load-env.js';
import { log } from '../server/logger.js';

const clog = log.child('collector');

// '' , non-numeric and non-positive values fall back to the default.
function positiveNumber(raw, fallback) {
  const n = Number(raw);
  return raw !== undefined && raw !== '' && Number.isFinite(n) && n > 0 ? n : fallback;
}

async function main() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    clog.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must both be set');
    process.exitCode = 1;
    return;
  }

  const [
    { supabaseAdmin },
    { createDb },
    { SOURCES },
    { createHttpClient },
    { loadSeedFile },
    { runCollector },
    { createExtractor, loadMatchingConfig },
  ] = await Promise.all([
    import('../server/supabase.js'),
    import('./db.js'),
    import('./sources/index.js'),
    import('./http.js'),
    import('./seed.js'),
    import('./runner.js'),
    import('../matching/index.js'),
  ]);

  const seed = loadSeedFile();
  if (seed.errors.length) clog.warn('seed file has errors', { count: seed.errors.length, errors: seed.errors });

  // A malformed dictionary throws here, before anything is written: better no
  // run than a run that writes empty skills over every job.
  const extractor = createExtractor(loadMatchingConfig());
  clog.info('matching dictionaries loaded', { version: extractor.version });

  const { exitCode } = await runCollector({
    db: createDb(supabaseAdmin),
    sources: SOURCES,
    http: createHttpClient(),
    seedRows: seed.rows,
    extract: (job, company) =>
      extractor.extractJob({
        title: job.title,
        description_text: job.description_text,
        company: { name: company.name, slug: company.slug },
      }),
    log: clog,
    budgetMs: positiveNumber(process.env.COLLECTOR_BUDGET_MINUTES, 40) * 60_000,
    maxActive: positiveNumber(process.env.MAX_ACTIVE_JOBS, 150_000),
  });
  process.exitCode = exitCode;
}

main().catch((err) => {
  clog.error('collector crashed', { err });
  process.exitCode = 1;
});
