// parseSeedCsv on small inputs, and the committed companies.seed.csv itself.
// No network: the live check of each board happened when the file was written.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSeedCsv, loadSeedFile, SEED_FILE } from '../../collector/seed.js';
import { ATS_IDS } from '../../collector/detect.js';

const H = 'ats,slug,name';

test('parses rows, trims fields, empty name becomes null', () => {
  const { rows, errors } = parseSeedCsv(`${H}\n lever , spotify , Spotify \ngreenhouse,figma,\nashby,ramp,Ramp\n`);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows, [
    { ats: 'lever', slug: 'spotify', name: 'Spotify' },
    { ats: 'greenhouse', slug: 'figma', name: null },
    { ats: 'ashby', slug: 'ramp', name: 'Ramp' },
  ]);
});

test('header must be exactly ats,slug,name and is the first real line', () => {
  for (const text of [
    'slug,ats,name\nlever,spotify,Spotify\n',
    'ats,slug\nlever,spotify,Spotify\n',
    'lever,spotify,Spotify\n',
    'ATS,slug,name\nlever,spotify,Spotify\n',
  ]) {
    const out = parseSeedCsv(text);
    assert.deepEqual(out.rows, [], text);
    assert.equal(out.errors.length, 1, text);
    assert.equal(out.errors[0].line, 1);
  }
});

test('comments and blank lines are skipped and do not shift line numbers', () => {
  const text = `# a comment\n\n${H}\n# another\n\nlever,spotify,Spotify\nlever,spotify,Again\n`;
  const { rows, errors } = parseSeedCsv(text);
  assert.equal(rows.length, 1);
  assert.deepEqual(errors, [{ line: 7, message: 'duplicate lever:spotify' }]);
});

test('empty or comment-only input is a missing-header error', () => {
  for (const text of ['', '\n\n', '# only a comment\n', undefined, null]) {
    const { rows, errors } = parseSeedCsv(text);
    assert.deepEqual(rows, []);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /header/);
  }
});

test('CRLF line endings and a BOM are accepted', () => {
  const { rows, errors } = parseSeedCsv(`\uFEFF${H}\r\nlever,spotify,Spotify\r\n`);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows, [{ ats: 'lever', slug: 'spotify', name: 'Spotify' }]);
});

test('quoted names: commas, escaped quotes, surrounding spaces', () => {
  const text = [
    H,
    'greenhouse,acme,"Acme, Inc."',
    'lever,bar,"The ""Bar"" Co"',
    'ashby,baz,"  padded  "',
    'ashby,qux,""',
    'ashby,quux,"a ""quoted, comma"" b" ',
  ].join('\n');
  const { rows, errors } = parseSeedCsv(text);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows.map((r) => r.name), ['Acme, Inc.', 'The "Bar" Co', 'padded', null, 'a "quoted, comma" b']);
});

test('malformed quoting and wrong field counts are per-line errors', () => {
  const text = [
    H, // 1
    'lever,a,"unterminated', // 2
    'lever,b,"x"junk', // 3
    'lever,c,Name,extra', // 4
    'lever,d', // 5
    'lever,e,Fine', // 6
  ].join('\n');
  const { rows, errors } = parseSeedCsv(text);
  assert.deepEqual(rows, [{ ats: 'lever', slug: 'e', name: 'Fine' }]);
  assert.deepEqual(errors.map((e) => e.line), [2, 3, 4, 5]);
});

test('bad ats is rejected, case-sensitive, and lists the valid ids', () => {
  const { rows, errors } = parseSeedCsv(`${H}\nworkday,acme,Acme\nLever,acme,Acme\n,acme,Acme\n`);
  assert.deepEqual(rows, []);
  assert.deepEqual(errors.map((e) => e.line), [2, 3, 4]);
  assert.match(errors[0].message, /workday/);
  assert.match(errors[0].message, /greenhouse/);
});

test('bad slug is rejected', () => {
  const text = [H, 'lever,-bad,A', 'lever,has space,A', 'lever,,A', `lever,${'a'.repeat(101)},A`, 'lever,ok.slug_1-x,A'].join('\n');
  const { rows, errors } = parseSeedCsv(text);
  assert.deepEqual(rows.map((r) => r.slug), ['ok.slug_1-x']);
  assert.deepEqual(errors.map((e) => e.line), [2, 3, 4, 5]);
});

test('duplicates: same (ats, slug) errors on the later line only', () => {
  const text = [
    '# top', // 1
    H, // 2
    'lever,acme,One', // 3
    'greenhouse,acme,Two', // 4 (different ats: fine)
    'lever,acme,Three', // 5 duplicate
    'lever,Acme,Four', // 6 slugs are case-sensitive: fine
    'lever,acme,Five', // 7 duplicate
  ].join('\n');
  const { rows, errors } = parseSeedCsv(text);
  assert.deepEqual(rows.map((r) => `${r.ats}:${r.slug}:${r.name}`), ['lever:acme:One', 'greenhouse:acme:Two', 'lever:Acme:Four']);
  assert.deepEqual(errors, [
    { line: 5, message: 'duplicate lever:acme' },
    { line: 7, message: 'duplicate lever:acme' },
  ]);
});

test('SEED_FILE is an absolute path to the committed csv', () => {
  assert.match(SEED_FILE, /collector[\\/]companies\.seed\.csv$/);
  assert.ok(SEED_FILE.startsWith('/') || /^[A-Za-z]:/.test(SEED_FILE));
});

test('loadSeedFile throws when the file is unreadable', () => {
  assert.throws(() => loadSeedFile('/nonexistent/path/seed.csv'), { code: 'ENOENT' });
});

test('the committed seed file is clean', () => {
  const { rows, errors } = loadSeedFile();
  assert.deepEqual(errors, []);
  assert.ok(rows.length >= 45, `only ${rows.length} rows`);
  for (const ats of ATS_IDS) {
    assert.ok(rows.some((r) => r.ats === ats), `no ${ats} rows`);
  }
  const keys = rows.map((r) => `${r.ats}:${r.slug}`);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(rows.every((r) => r.name), 'every seed row has a display name');
});
