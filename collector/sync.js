// Per-company diff for the job collector: take one board's fetch outcome,
// work out which postings are new, changed, unchanged or gone, and write the
// result through an injected `db` (collector/db.js in production, an
// in-memory fake in tests).
//
// The rules that matter (plan: docs/plans/active/job-feed.md):
//   * A failed fetch never touches a job. A board that is down must not wipe
//     its postings; it only counts toward the company's failure streak.
//   * Jobs are deactivated only after every upsert succeeded, so a partial
//     write never hides postings that are still live.
//   * Descriptions are hashed and thrown away. They are never stored.
//   * Embeddings (optional, Phase 3): after the board's writes succeeded,
//     every posting whose stored embedding_key differs from the expected one
//     (`embeddingKey(hash)`: content hash plus dictionary/model versions) is
//     embedded and saved; unchanged content keeps its vector. It runs within
//     a run-wide `embedBudget` ({ remaining }); the excess waits for the next
//     run. A failure leaves the key stale (so the next run retries) and never
//     fails the board; one warning per board, counts only, never a text.
//   * A posting with `carried: true` (SmartRecruiters: unchanged since the
//     last run, so no detail call was made and there is no description) keeps
//     its stored hash, skills, role_families and seniority; it is counted as
//     unchanged and carried, and is never embedded. With no stored row it is
//     skipped (`jobsSkippedCarry`): there is nothing to keep. `existingRows`
//     is the board's stored rows when the caller already read them.
//   * With a `cutoff` (the posted_at of the newest-N boundary), a NEW posting
//     older than it, or undated, is not inserted: cleanup would delete it and
//     the next run would insert it again. Existing rows are never touched.

import { createHash } from 'node:crypto';

// Five bad runs in a row (about five days) and the company is parked.
const FAILURE_LIMIT = 5;

export function contentHash({ title, description_text, location_raw }) {
  return createHash('sha256')
    .update(`${title}\n${location_raw ?? ''}\n${description_text ?? ''}`)
    .digest('hex');
}

function empty(status, reason) {
  return {
    status,
    ...(reason ? { reason } : {}),
    jobsNew: 0,
    jobsUpdated: 0,
    jobsUnchanged: 0,
    jobsDeactivated: 0,
    jobsSkippedCap: 0,
    jobsCarried: 0,
    jobsSkippedCarry: 0,
    embedded: 0,
    embedFailed: 0,
    embedDeferred: 0,
    changed: [],
  };
}

const NO_EXTRACTION = () => ({ skills: [], role_families: [], seniority: null });

const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

// extract(job, company) -> { skills, role_families, seniority }. Anything
// else, a throw, or no extractor gives empty values for that posting; a bad
// extractor never fails a board. Returns { value, threw }.
function extraction(extract, job, company) {
  if (typeof extract !== 'function') return { value: NO_EXTRACTION(), threw: false };
  try {
    const r = extract(job, company);
    const valid = r && typeof r === 'object'
      && isStringArray(r.skills)
      && isStringArray(r.role_families)
      && (r.seniority === null || typeof r.seniority === 'string');
    if (!valid) return { value: NO_EXTRACTION(), threw: false };
    return { value: { skills: [...r.skills], role_families: [...r.role_families], seniority: r.seniority }, threw: false };
  } catch {
    return { value: NO_EXTRACTION(), threw: true };
  }
}

// Postings embedded and saved together (see embedStale).
const EMBED_CHUNK = 128;

// The row for a carried posting: what the list says now, plus everything the
// last run stored (hash, extraction). Null when nothing is stored.
function carriedRow({ job, before, company, runIso }) {
  if (!before || typeof before.content_hash !== 'string') return null;
  return {
    company_id: company.id,
    ats: company.ats,
    external_id: job.external_id,
    title: job.title,
    location_raw: job.location_raw ?? null,
    countries: job.countries ?? [],
    remote_type: job.remote_type ?? null,
    apply_url: job.apply_url,
    posted_at: job.posted_at ?? null,
    content_hash: before.content_hash,
    is_active: true,
    last_seen_at: runIso,
    role_families: Array.isArray(before.role_families) ? before.role_families : [],
    seniority: before.seniority ?? null,
    skills: Array.isArray(before.skills) ? before.skills : [],
  };
}

const BELOW_CUTOFF = (job, cutoffMs) => {
  const at = job.posted_at ? Date.parse(job.posted_at) : NaN;
  return Number.isNaN(at) || at < cutoffMs;
};

export async function syncCompany({
  db, company, source, result, runIso, log, extract,
  cutoff = null, embedder = null, embedText, embeddingKey, embedBudget, existingRows,
}) {
  if (!result.ok) {
    const failures = company.consecutive_failures + 1;
    try {
      await db.markCompanyFailure(company.id, {
        checkedAt: runIso,
        failures,
        deactivate: failures >= FAILURE_LIMIT,
      });
    } catch (err) {
      log?.error('could not record board failure', { ats: company.ats, slug: company.slug, err });
      return empty('failed', 'db');
    }
    return empty('failed', result.reason);
  }

  // A throw from normalize counts as an unusable posting, not a failed run.
  const jobs = new Map();
  for (const posting of result.postings) {
    let job = null;
    try {
      job = source.normalize(posting, { slug: company.slug });
    } catch {
      job = null;
    }
    // First wins: Postgres rejects an upsert that touches one row twice.
    if (job && !jobs.has(job.external_id)) jobs.set(job.external_id, job);
  }

  // Postings came back but none parsed: the ATS most likely changed its
  // schema. That is our bug, not the board's, so write nothing and leave the
  // company's failure count alone.
  if (result.postings.length > 0 && jobs.size === 0) {
    log?.error('no posting could be normalized', {
      ats: company.ats,
      slug: company.slug,
      count: result.postings.length,
    });
    return empty('failed', 'normalize');
  }

  const out = empty('ok');
  try {
    const stored = Array.isArray(existingRows) ? existingRows : await db.listCompanyJobs(company.id);
    const existing = new Map(stored.map((row) => [row.external_id, row]));

    const cutoffMs = cutoff ? Date.parse(cutoff) : NaN;
    const rows = [];
    const kept = []; // { job, hash, extracted, before } of every row written
    let extractThrows = 0;
    for (const job of jobs.values()) {
      if (job.carried === true) {
        const row = carriedRow({ job, before: existing.get(job.external_id), company, runIso });
        if (!row) {
          out.jobsSkippedCarry += 1;
        } else {
          out.jobsUnchanged += 1;
          out.jobsCarried += 1;
          rows.push(row);
        }
        continue;
      }
      const hash = contentHash(job);
      const before = existing.get(job.external_id);
      if (!before && !Number.isNaN(cutoffMs) && BELOW_CUTOFF(job, cutoffMs)) {
        out.jobsSkippedCap += 1;
        continue;
      }
      if (!before) {
        out.jobsNew += 1;
        out.changed.push({ external_id: job.external_id, content_hash: hash });
      } else if (before.content_hash !== hash) {
        out.jobsUpdated += 1;
        out.changed.push({ external_id: job.external_id, content_hash: hash });
      } else {
        out.jobsUnchanged += 1;
      }
      const { value: extracted, threw } = extraction(extract, job, company);
      if (threw) extractThrows += 1;
      kept.push({ job, hash, extracted, before });
      // Identical keys on every row: PostgREST bulk upserts need them. No
      // description_text (never stored); id and first_seen_at are left to the
      // column defaults / existing values. role_families, seniority and
      // skills are written on every row of every run, so a dictionary edit
      // applies on the next run.
      rows.push({
        company_id: company.id,
        ats: company.ats,
        external_id: job.external_id,
        title: job.title,
        location_raw: job.location_raw ?? null,
        countries: job.countries ?? [],
        remote_type: job.remote_type ?? null,
        apply_url: job.apply_url,
        posted_at: job.posted_at ?? null,
        content_hash: hash,
        is_active: true,
        last_seen_at: runIso,
        role_families: extracted.role_families,
        seniority: extracted.seniority,
        skills: extracted.skills,
      });
    }
    if (extractThrows > 0) {
      log?.warn('extract threw for some postings', { ats: company.ats, slug: company.slug, count: extractThrows });
    }

    if (rows.length > 0) await db.upsertJobs(rows);

    const vanished = [];
    for (const row of existing.values()) {
      if (row.is_active && !jobs.has(row.external_id)) vanished.push(row.external_id);
    }
    if (vanished.length > 0) {
      out.jobsDeactivated = Number(await db.deactivateJobs(company.id, vanished)) || 0;
    }

    await db.markCompanySuccess(company.id, {
      checkedAt: runIso,
      jobCount: jobs.size,
      name: company.name ? undefined : (result.companyName || undefined),
    });

    if (embedder && typeof embedText === 'function' && typeof embeddingKey === 'function') {
      await embedStale({ db, company, embedder, embedText, embeddingKey, embedBudget, kept, out, log });
    }
  } catch (err) {
    log?.error('could not write board', { ats: company.ats, slug: company.slug, err });
    return empty('failed', 'db');
  }
  return out;
}

// Embeds the postings whose stored key is stale and saves the vectors. Never
// throws: whatever goes wrong is counted in out.embedFailed.
async function embedStale({ db, company, embedder, embedText, embeddingKey, embedBudget, kept, out, log }) {
  const stale = kept.filter(({ hash, before }) => before?.embedding_key !== embeddingKey(hash));
  if (stale.length === 0) return;
  const room = embedBudget ? Math.max(0, Math.floor(embedBudget.remaining)) : stale.length;
  const take = Math.min(stale.length, room);
  if (embedBudget) embedBudget.remaining -= take; // before any await: workers share it
  out.embedDeferred = stale.length - take;
  const todo = stale.slice(0, take);
  // Chunks, each embedded and saved on its own: a text that still fails after
  // the client's retries and splits costs its chunk, not the whole board (847
  // postings at one board today), and the next run redoes only what failed.
  let lastErr = null;
  for (let i = 0; i < todo.length; i += EMBED_CHUNK) {
    const batch = todo.slice(i, i + EMBED_CHUNK);
    try {
      const texts = batch.map(({ job, extracted }) => embedText(job, extracted));
      const vectors = await embedder.embed(texts);
      if (!Array.isArray(vectors) || vectors.length !== batch.length) throw new Error('embedder returned the wrong count');
      const updated = await db.setEmbeddings(company.id, batch.map(({ job, hash }, j) => (
        { external_id: job.external_id, embedding: vectors[j], key: embeddingKey(hash) })));
      out.embedded += Number.isFinite(updated) ? updated : batch.length;
    } catch (err) {
      out.embedFailed += batch.length;
      lastErr = err;
    }
  }
  if (lastErr) {
    // Counts and the error only: the message of an EmbedError holds no text.
    log?.warn('could not embed some postings', {
      ats: company.ats, slug: company.slug, count: out.embedFailed,
      errName: lastErr?.name, reason: lastErr?.reason, status: lastErr?.status,
    });
  }
}
