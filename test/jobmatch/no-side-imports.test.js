import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../src');
const allowed = [resolve(root, 'jobmatch') + sep, resolve(root, 'matching') + sep];
const files = readdirSync(resolve(root, 'jobmatch'), { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile() && d.name.endsWith('.js'))
  .map((d) => resolve(d.parentPath, d.name));

test('src/jobmatch imports only from src/jobmatch and src/matching', () => {
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const [, spec] of src.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const target = resolve(dirname(f), spec);
      assert.ok(spec.startsWith('.') && spec.endsWith('.js'), `${f}: ${spec} must be relative and end in .js`);
      assert.ok(allowed.some((a) => target.startsWith(a)), `${f}: ${spec} escapes jobmatch/matching`);
    }
  }
});
