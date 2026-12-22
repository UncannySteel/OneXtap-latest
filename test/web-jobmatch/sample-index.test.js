import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { skillLabel } from '../../src/jobmatch/index.js';
import { indexErrors } from './validate-index.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/public/jobs-index-sample');

test('sample index passes the index validator', () => {
  assert.deepEqual(indexErrors(dir), []);
});

test('every req/pref skill id in the sample is known to the matching core', () => {
  const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  for (const m of Object.values(manifest.groups)) {
    const { jobs } = JSON.parse(gunzipSync(readFileSync(path.join(dir, m.file))));
    for (const j of jobs) for (const id of [...j.req, ...j.pref]) assert.notEqual(skillLabel(id), id, `${j.id}: ${id}`);
  }
});
