/**
 * Copies the files the job collector shares with this repo into its own
 * (public) repo: the word lists that read a posting, and the job-board readers.
 * This repo is the original. Skill and role ids must match on both sides, or
 * matches go missing without an error, so run it after changing any of them.
 *
 *   node scripts/sync-collector.mjs <collector folder>           copy
 *   node scripts/sync-collector.mjs <collector folder> --check   only say what differs (exit 1)
 */
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Never add candidate.js, score.js, experience.js or data/scoring.js: scoring stays out of the public repo.
const SHARED = {
  'src/jobmatch': ['lists', ['extract.js', 'titles.js', 'level.js', 'requirements.js', 'skills.js', 'location.js', 'language.js',
    'data/roles.js', 'data/roles-tech.js', 'data/roles-business.js', 'data/skills.js', 'data/locations.js']],
  'src/jobdetail': ['sweep', ['html.js', 'detect.js', 'sources/index.js', 'sources/fields.js', 'sources/greenhouse.js', 'sources/lever.js', 'sources/ashby.js']],
};

const root = fileURLToPath(new URL('..', import.meta.url));
const [target, flag] = process.argv.slice(2);
if (!target || !existsSync(join(target, 'sweep', 'run.js'))) {
  console.error('usage: node scripts/sync-collector.mjs <collector folder> [--check]');
  process.exit(2);
}
const text = (file) => (existsSync(file) ? readFileSync(file, 'utf8').replaceAll('\r\n', '\n') : null);
let changed = 0;
for (const [from, [to, files]] of Object.entries(SHARED)) {
  for (const file of files) {
    const a = join(root, from, file);
    const b = join(target, to, file);
    if (text(a) === text(b)) continue;
    changed += 1;
    console.log(`${flag === '--check' ? 'differs' : 'copied'}: ${to}/${file}`);
    if (flag !== '--check') copyFileSync(a, b);
  }
}
console.log(changed ? `${changed} file(s)` : 'in step');
if (changed && flag === '--check') process.exitCode = 1;
