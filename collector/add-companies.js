// CLI: add job boards to the collector by careers URL, "ats:slug" or bare slug.
//
//   node collector/add-companies.js [--dry-run] <slug-or-url>...
//
// Each input is resolved with detect.js, then fetched once to prove the board
// exists and lists at least one posting (an empty or unknown board would only
// fail five collector runs and be parked). Valid boards are upserted with
// source = 'manual'; a board that already exists is reactivated. A bare slug
// has no ATS, so every source is probed in turn and the first with postings
// wins. --dry-run needs no database. Output is one line per input, written
// with `out` (stdout in the CLI): slugs and counts only.

import { pathToFileURL } from 'node:url';
import { detectAts } from './detect.js';

const USAGE = 'usage: node collector/add-companies.js [--dry-run] <slug-or-url>...';

async function resolveBoard(input, sources, http) {
  const found = detectAts(input);
  if (!found) return { error: 'not recognised' };

  const candidates = found.ats ? [found.ats] : Object.keys(sources);
  if (found.ats && !Object.hasOwn(sources, found.ats)) {
    return { error: `${found.ats} ats not supported yet`, ats: found.ats, slug: found.slug };
  }

  let lastReason = 'no board found';
  for (const ats of candidates) {
    // A source that can check a board more cheaply than reading it says so.
    const source = sources[ats];
    const result = await (source.probeBoard ?? source.fetchBoard).call(source, http, found.slug);
    if (result.ok && result.postings.length > 0) {
      return { ats, slug: found.slug, count: result.postings.length, name: result.companyName || null };
    }
    lastReason = result.ok ? 'no postings' : result.reason;
  }
  return { error: lastReason, ats: found.ats, slug: found.slug };
}

export async function addCompanies({ inputs, dryRun, sources, http, db, out }) {
  if (!inputs.length) {
    out(USAGE);
    return 1;
  }
  let failed = false;
  for (const input of inputs) {
    let board;
    try {
      board = await resolveBoard(input, sources, http);
    } catch (err) {
      board = { error: `fetch failed (${err?.message ?? err})` };
    }
    if (board.error) {
      failed = true;
      const label = board.slug ? ` ${board.ats ? `${board.ats}:` : ''}${board.slug}` : '';
      out(`${input}${label}: invalid: ${board.error}`);
      continue;
    }
    const label = `${board.ats}:${board.slug}`;
    if (dryRun) {
      out(`${input} ${label} ${board.count} postings: dry run`);
      continue;
    }
    try {
      const { created } = await db.upsertCompany({
        ats: board.ats,
        slug: board.slug,
        name: board.name,
        source: 'manual',
      });
      out(`${input} ${label} ${board.count} postings: ${created ? 'added' : 'already present (reactivated)'}`);
    } catch (err) {
      failed = true;
      out(`${input} ${label} ${board.count} postings: invalid: database error (${err?.message ?? err})`);
    }
  }
  return failed ? 1 : 0;
}

async function main() {
  await import('../server/load-env.js');
  const { log } = await import('../server/logger.js');
  const clog = log.child('collector');

  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const inputs = args.filter((a) => a !== '--dry-run');
  const out = (line) => process.stdout.write(`${line}\n`);

  if (!inputs.length) {
    out(USAGE);
    process.exitCode = 1;
    return;
  }

  let db = null;
  if (!dryRun) {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      clog.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must both be set (or use --dry-run)');
      process.exitCode = 1;
      return;
    }
    const [{ supabaseAdmin }, { createDb }] = await Promise.all([
      import('../server/supabase.js'),
      import('./db.js'),
    ]);
    db = createDb(supabaseAdmin);
  }

  const [{ SOURCES }, { createHttpClient }] = await Promise.all([
    import('./sources/index.js'),
    import('./http.js'),
  ]);
  process.exitCode = await addCompanies({ inputs, dryRun, sources: SOURCES, http: createHttpClient(), db, out });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    process.stdout.write(`add-companies crashed: ${err?.message ?? err}\n`);
    process.exitCode = 1;
  });
}
