/**
 * The owner's end-to-end check of the job feed.
 *
 *   node scripts/feed-acceptance.mjs [--resume FILE]
 *
 * Builds a profile for test/fixtures/resumes/sdet.json (countries ["IN"],
 * remote_ok true), calls match_jobs with p_min_score 50 and p_limit 50, and
 * checks: at least 20 results, all scoring at least 50; at least 90% of the
 * top 20 have sdet_qa in role_families; every apply_url is an ATS or company
 * domain and never a job board. Prints a report; exit 0 when every check
 * passes, 1 otherwise.
 *
 * --resume FILE runs another resume fixture with the same profile settings
 * and only the generic checks (at least one result, all >= 50, apply_url).
 *
 * Needs server/.env (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY), the embed
 * function and migration 011 applied. Never prints resume text.
 */
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { evaluateAcceptance } from './lib/acceptance.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const out = (text) => process.stdout.write(`${text}\n`);

const USAGE = `Usage: node scripts/feed-acceptance.mjs [--resume FILE]

Runs the SDET end-to-end check against the live match_jobs (needs server/.env, the
embed function and migration 011). With --resume FILE, runs that resume fixture and
only the checks that are not specific to SDET. Exit 0 when every check passes, else 1.`;

async function main() {
  const { values } = parseArgs({
    options: { help: { type: 'boolean', short: 'h' }, resume: { type: 'string' } },
  });
  if (values.help) {
    out(USAGE);
    return 0;
  }
  const sdet = !values.resume;
  const file = values.resume ? resolve(values.resume) : join(ROOT, 'test/fixtures/resumes/sdet.json');

  const { createMatchRuntime, loadResumeFile } = await import('./lib/matchRuntime.js');
  const runtime = createMatchRuntime();
  const profile = await runtime.buildProfile(loadResumeFile(file), { countries: ['IN'], remote_ok: true });
  const rows = await runtime.matchJobs(profile, { minScore: 50, limit: 50 });

  const report = evaluateAcceptance(rows, { sdet });
  out(`resume: ${file.split(/[\\/]/).pop()}  (${sdet ? 'SDET acceptance' : 'generic checks'})`);
  out(`profile: ${profile.role_families.join(', ')} | ${profile.seniority} | ${profile.skills.length} skills`);
  for (const c of report.checks) out(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}: ${c.detail}`);
  if (!report.ok) {
    out('');
    out('Top results:');
    for (const r of rows.slice(0, 10)) out(`  ${r.match}  ${r.company_name} | ${r.title} | ${(r.role_families ?? []).join(',')}`);
  }
  out(report.ok ? 'ACCEPTED' : 'NOT ACCEPTED');
  return report.ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`error: ${e?.message ?? e}\n`);
    process.exit(1);
  },
);
