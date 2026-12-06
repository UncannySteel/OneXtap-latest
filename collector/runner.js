// One collector run, with everything injected (db, sources, http, clock) so a
// test can drive a whole run with fakes. collector/run.js is the thin entry
// that wires the real pieces.
//
// Shape of a run: record it, make sure the seed boards exist, walk the active
// companies (oldest-checked first, so a run cut short by the time budget
// resumes where the last one stopped), sync each, then trim the table and
// record the totals and the database size.
//
// Embeddings (optional): with an `embedder` ({ embed(texts) }, plus `embedText`
// and `embeddingKey`), every sync embeds its stale postings, all drawing on
// one run-wide budget of `embedMaxPerRun` texts. The run starts by asking the
// database for the cap cutoff (the posted_at of the maxActive-th newest
// active job) so that new postings older than it are not inserted only to be
// cleaned up again; a failure there means no cutoff, not a failed run.
//
// A source with `wantsKnownJobs` (SmartRecruiters: a list with no descriptions)
// is given the board's stored jobs as `known`, so it can skip the detail call
// for a posting that has not changed; the same rows go on to syncCompany as
// `existingRows`. `srMaxDetails` caps its detail calls per board.

import { syncCompany } from './sync.js';

const MB = 1024 * 1024;
const WARN_MB = 400; // free tier is 500 MB

// Round-robin across ATSs, keeping each ATS's own order, so concurrent
// workers spread over hosts instead of queueing on one.
// The board's stored jobs by external_id, in the shape a wantsKnownJobs source
// reads. `fresh`: nothing needs embedding again, so the row can be carried.
function knownJobs(rows, embedder, embeddingKey) {
  const checkKey = Boolean(embedder && embeddingKey);
  return new Map(rows.map((row) => [row.external_id, {
    title: row.title,
    location_raw: row.location_raw,
    posted_at: row.posted_at,
    apply_url: row.apply_url,
    content_hash: row.content_hash,
    fresh: !checkKey || row.embedding_key === embeddingKey(row.content_hash),
  }]));
}

function interleave(companies) {
  const lanes = new Map();
  for (const c of companies) {
    if (!lanes.has(c.ats)) lanes.set(c.ats, []);
    lanes.get(c.ats).push(c);
  }
  const out = [];
  const queues = [...lanes.values()];
  for (let i = 0; out.length < companies.length; i += 1) {
    for (const q of queues) if (i < q.length) out.push(q[i]);
  }
  return out;
}

export async function runCollector({
  db,
  sources,
  http,
  seedRows,
  log,
  now = () => new Date(),
  budgetMs = 40 * 60_000,
  maxActive = 150_000,
  inactiveDays = 7,
  concurrency = 8,
  extract,
  embedder,
  embedText,
  embeddingKey,
  embedMaxPerRun = 20_000,
  srMaxDetails = 400,
}) {
  const stats = {
    companies_total: 0,
    companies_ok: 0,
    companies_failed: 0,
    companies_skipped_budget: 0,
    jobs_new: 0,
    jobs_updated: 0,
    jobs_unchanged: 0,
    jobs_deactivated: 0,
    jobs_deleted: 0,
    seed_inserted: 0,
    embeddings_generated: 0,
    embed_failed: 0,
    embed_deferred: 0,
    jobs_skipped_cap: 0,
    detail_calls: 0,
    jobs_carried: 0,
  };

  let runId;
  try {
    runId = await db.startRun();
  } catch (err) {
    log.error('could not start the run', { err });
    return { exitCode: 1, stats };
  }
  log.info('collector run started', { runId, sources: Object.keys(sources) });

  const notes = [];
  let runError = null;

  try {
    stats.seed_inserted = await db.seedCompanies(seedRows ?? []);
    const companies = interleave(await db.listCompanies({ ats: Object.keys(sources) }));
    stats.companies_total = companies.length;

    let cutoff = null;
    try {
      cutoff = (await db.capCutoff(maxActive)) ?? null;
    } catch (err) {
      log.warn('could not read the cap cutoff; inserting without one', { err });
    }
    const embedBudget = { remaining: embedMaxPerRun };

    const runIso = now().toISOString();
    const today = Math.floor(now().getTime() / 86_400_000);
    const startedAt = now().getTime();
    let next = 0;


    // One board: read (if the source wants them) the stored jobs, fetch,
    // sync. A source with wantsKnownJobs gets { known, cutoff, today,
    // maxDetails }; the others are called as ever, with (http, slug).
    const processCompany = async (company) => {
      const source = sources[company.ats];
      if (!source.wantsKnownJobs) {
        const result = await source.fetchBoard(http, company.slug);
        const outcome = await syncCompany({
          db, company, source, result, runIso, log, extract, cutoff, embedder, embedText, embeddingKey, embedBudget,
        });
        return { result, outcome };
      }
      let existingRows;
      try {
        existingRows = await db.listCompanyJobs(company.id);
      } catch (err) {
        // Our database, not the board's fault: no fetch, no failure streak.
        log.error('could not read the stored jobs', { ats: company.ats, slug: company.slug, err });
        return { result: null, outcome: { status: 'failed', reason: 'db' } };
      }
      const known = knownJobs(existingRows, embedder, embeddingKey);
      const result = await source.fetchBoard(http, company.slug, { known, cutoff, today, maxDetails: srMaxDetails });
      stats.detail_calls += result?.stats?.detailed ?? 0;
      const outcome = await syncCompany({
        db, company, source, result, runIso, log, extract, cutoff, embedder, embedText, embeddingKey, embedBudget,
        existingRows,
      });
      return { result, outcome };
    };

    const worker = async () => {
      for (;;) {
        if (next >= companies.length) return;
        if (now().getTime() - startedAt >= budgetMs) return;
        const company = companies[next];
        next += 1;
        let outcome;
        try {
          const done = await processCompany(company);
          const { result } = done;
          outcome = done.outcome;
          if (outcome.status === 'failed' && result) {
            log.warn('board failed', {
              ats: company.ats,
              slug: company.slug,
              reason: outcome.reason,
              status: result.status,
            });
          }
        } catch (err) {
          // fetchBoard and syncCompany should not throw; if one does, one
          // company fails, not the run.
          log.error('company crashed', { ats: company.ats, slug: company.slug, err });
          outcome = { status: 'failed' };
        }
        if (outcome.status === 'ok') {
          stats.companies_ok += 1;
          stats.jobs_new += outcome.jobsNew;
          stats.jobs_updated += outcome.jobsUpdated;
          stats.jobs_unchanged += outcome.jobsUnchanged;
          stats.jobs_deactivated += outcome.jobsDeactivated;
          stats.embeddings_generated += outcome.embedded ?? 0;
          stats.embed_failed += outcome.embedFailed ?? 0;
          stats.embed_deferred += outcome.embedDeferred ?? 0;
          stats.jobs_skipped_cap += outcome.jobsSkippedCap ?? 0;
          stats.jobs_carried += outcome.jobsCarried ?? 0;
        } else {
          stats.companies_failed += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
    stats.companies_skipped_budget = companies.length - next;

    try {
      const { deletedInactive, deletedOverCap } = await db.cleanup({ inactiveDays, maxActive });
      stats.jobs_deleted = deletedInactive + deletedOverCap;
    } catch (err) {
      log.error('cleanup failed', { err });
      notes.push(`cleanup failed: ${err?.message ?? err}`);
    }

    let sizeMb = null;
    try {
      sizeMb = (await db.databaseSizeBytes()) / MB;
    } catch (err) {
      log.warn('could not read database size', { err });
    }

    const http_stats = http?.stats?.() ?? {};
    notes.unshift(
      sizeMb === null ? 'db_size=unavailable' : `db_size_mb=${sizeMb.toFixed(1)}`,
      `http_requests=${http_stats.requests ?? 0}`,
      `http_retries=${http_stats.retries ?? 0}`,
      `http_not_found=${http_stats.notFound ?? 0}`,
      `companies_total=${stats.companies_total}`,
      `companies_skipped_budget=${stats.companies_skipped_budget}`,
      `seed_inserted=${stats.seed_inserted}`,
      `embed_invocations=${embedder?.stats?.()?.invocations ?? 0}`,
      `embed_failed=${stats.embed_failed}`,
      `embed_deferred=${stats.embed_deferred}`,
      `jobs_skipped_cap=${stats.jobs_skipped_cap}`,
      `detail_calls=${stats.detail_calls}`,
      `jobs_carried=${stats.jobs_carried}`,
    );
    if (sizeMb !== null && sizeMb > WARN_MB) {
      const warning = `WARNING: database is ${sizeMb.toFixed(1)} MB, above the ${WARN_MB} MB warning line (free tier 500 MB)`;
      log.warn(warning);
      notes.push(warning);
    }

    await db.finishRun(runId, {
      companies_ok: stats.companies_ok,
      companies_failed: stats.companies_failed,
      jobs_new: stats.jobs_new,
      jobs_updated: stats.jobs_updated,
      jobs_deactivated: stats.jobs_deactivated,
      jobs_deleted: stats.jobs_deleted,
      embeddings_generated: embedder ? stats.embeddings_generated : null,
      notes: notes.join('; '),
    });
  } catch (err) {
    // A run-level database error (seed, list, finish).
    runError = err;
    log.error('collector run aborted', { err });
    try {
      await db.finishRun(runId, { notes: `aborted: ${err?.message ?? err}` });
    } catch (finishErr) {
      log.error('could not record the aborted run', { err: finishErr });
    }
  }

  const outage = stats.companies_ok === 0 && stats.companies_failed > 0;
  const exitCode = runError || outage ? 1 : 0;
  log.info('collector run finished', { runId, exitCode, ...stats });
  return { exitCode, stats };
}
