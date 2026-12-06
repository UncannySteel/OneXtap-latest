/**
 * Calibrates the job feed's scoring (matching/config/scoring.json) against
 * human judgement, in two steps.
 *
 *   node scripts/calibrate-matching.mjs export [--resumes test/fixtures/resumes]
 *        [--per-resume 100] [--out calibration.csv] [--seed 1]
 *        [--countries IN,US,GB,DE,CA]
 *     Builds a profile for each resume fixture (the way update-match-profile
 *     does), runs match_jobs with no score floor, samples --per-resume of the
 *     scored pairs at random and writes them to a CSV with a blank
 *     human_label column.
 *
 *   (open the CSV, fill human_label: 0-100, how worth applying to the job is
 *    for that resume. 50 is the line between "worth it" and "not worth it".)
 *
 *   node scripts/calibrate-matching.mjs suggest --in calibration.csv
 *     Reads the labeled CSV and suggests sim_low, sim_high and the weights
 *     that make a match of 50 the line, with the JSON to paste into
 *     matching/config/scoring.json.
 *
 * Needs server/.env (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY) and the embed
 * function for `export`. The pairs are the 400 jobs nearest each resume after
 * the hard filters, which is what the matcher scores, not the whole table.
 * Never prints resume text; the CSV holds job data and a resume's file name.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  hashSeed,
  parseCsv,
  rawSkillScore,
  readLabeledRows,
  sampleRows,
  scoringFragment,
  suggestParams,
  toCsv,
  matchFor,
} from './lib/calibration.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const COLUMNS = [
  'resume', 'job_id', 'company', 'title', 'apply_url', 'role_families', 'seniority', 'cosine',
  'skill_score_raw', 'skill_score', 'semantic_score', 'title_score', 'match', 'matched_skills',
  'missing_skills', 'human_label',
];
const out = (text) => process.stdout.write(`${text}\n`);
const err = (text) => process.stderr.write(`${text}\n`);

const USAGE = `Usage:
  node scripts/calibrate-matching.mjs export [--resumes DIR] [--per-resume N] [--out FILE] [--seed N] [--countries IN,US,...]
  node scripts/calibrate-matching.mjs suggest --in FILE
  node scripts/calibrate-matching.mjs --help

export   Score each resume in DIR (default test/fixtures/resumes) against the jobs table
         and write N random scored pairs per resume (default 100) to FILE (default
         calibration.csv), with a blank human_label column to fill in (0-100).
suggest  Read the labeled FILE and print the sim_low, sim_high and weights that make
         50% the line between "worth applying" and "not worth it".`;

async function exportPairs(values) {
  const dir = resolve(values.resumes ?? join(ROOT, 'test/fixtures/resumes'));
  const perResume = Number(values['per-resume'] ?? 100);
  const seed = Number(values.seed ?? 1);
  const outFile = resolve(values.out ?? 'calibration.csv');
  const countries = String(values.countries ?? 'IN,US,GB,DE,CA').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (!Number.isInteger(perResume) || perResume < 1) throw new Error('--per-resume must be a positive integer');
  if (!Number.isFinite(seed)) throw new Error('--seed must be a number');

  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  if (files.length === 0) throw new Error(`no resume .json files in ${dir}`);

  const { createMatchRuntime, loadResumeFile } = await import('./lib/matchRuntime.js');
  const runtime = createMatchRuntime();
  const minJobSkills = runtime.scoring.min_job_skills;

  const rows = [];
  for (const file of files) {
    const name = basename(file, '.json');
    const profile = await runtime.buildProfile(loadResumeFile(join(dir, file)), { countries, remote_ok: true });
    const scored = await runtime.matchJobs(profile, { minScore: 0, limit: runtime.scoring.candidates });
    const picked = sampleRows(scored, perResume, hashSeed(name, seed));
    for (const r of picked) {
      const matched = r.matched_skills ?? [];
      const missing = r.missing_skills ?? [];
      rows.push({
        resume: name,
        job_id: r.job_id,
        company: r.company_name,
        title: r.title,
        apply_url: r.apply_url,
        role_families: (r.role_families ?? []).join('|'),
        seniority: r.seniority,
        cosine: r.cosine,
        skill_score_raw: rawSkillScore(matched.length, missing.length, minJobSkills),
        skill_score: r.skill_score,
        semantic_score: r.semantic_score,
        title_score: r.title_score,
        match: r.match,
        matched_skills: matched.join('|'),
        missing_skills: missing.join('|'),
        human_label: '',
      });
    }
    out(`${name}: ${scored.length} candidates scored, ${picked.length} sampled`);
  }
  writeFileSync(outFile, toCsv(rows, COLUMNS));
  out(`wrote ${rows.length} rows to ${outFile}`);
  out('Fill in human_label (0-100) for each row, then: node scripts/calibrate-matching.mjs suggest --in <file>');
}

async function suggest(values) {
  if (!values.in) throw new Error('suggest needs --in <labeled csv>');
  const parsed = parseCsv(readFileSync(resolve(values.in), 'utf8'));
  const { rows, dropped } = readLabeledRows(parsed);
  if (rows.length === 0) throw new Error('no labeled rows: fill the human_label column (0-100)');

  // Only the config, no server env or network.
  const { loadMatchingConfig } = await import('../matching/index.js');
  const cfg = loadMatchingConfig().scoring;
  const current = { sim_low: cfg.sim_low, sim_high: cfg.sim_high, weights: cfg.weights };
  const result = suggestParams(rows, current);

  const worth = rows.filter((r) => r.human_label >= 50).length;
  out(`${result.n} labeled rows (${dropped} skipped); ${worth} worth applying, ${result.n - worth} not`);
  if (result.n < 100) out('warning: fewer than 100 labeled rows; the suggestion is noisy');
  if (worth === 0 || worth === result.n) out('warning: every label is on one side of 50; the suggestion is not informative');
  const withMatch = rows.filter((r) => r.match !== null);
  if (withMatch.length) {
    const same = withMatch.filter((r) => matchFor(r, current) === r.match).length;
    out(`current config reproduces the exported match on ${same} of ${withMatch.length} rows`);
  }

  const f = (x) => x.toFixed(2);
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  out('');
  out('                 current   suggested');
  out(`sim_low          ${f(current.sim_low).padEnd(9)} ${f(result.params.sim_low)}`);
  out(`sim_high         ${f(current.sim_high).padEnd(9)} ${f(result.params.sim_high)}`);
  for (const k of ['skill', 'semantic', 'title']) {
    out(`weight ${k.padEnd(9)} ${f(current.weights[k]).padEnd(9)} ${f(result.params.weights[k])}`);
  }
  out(`accuracy at 50   ${pct(result.baseline.accuracy).padEnd(9)} ${pct(result.accuracy)}`);
  out(`MAE vs label     ${result.baseline.mae.toFixed(1).padEnd(9)} ${result.mae.toFixed(1)}`);
  out('');
  out('Paste into matching/config/scoring.json (replaces sim_low, sim_high and weights):');
  out(scoringFragment(result.params));
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      resumes: { type: 'string' },
      'per-resume': { type: 'string' },
      out: { type: 'string' },
      seed: { type: 'string' },
      countries: { type: 'string' },
      in: { type: 'string' },
    },
  });
  const [command] = positionals;
  if (values.help || !command) {
    out(USAGE);
    return values.help ? 0 : 1;
  }
  if (command === 'export') await exportPairs(values);
  else if (command === 'suggest') await suggest(values);
  else {
    err(`unknown command "${command}"\n${USAGE}`);
    return 1;
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    err(`error: ${e?.message ?? e}`);
    process.exit(1);
  },
);
