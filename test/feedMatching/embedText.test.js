import test from 'node:test';
import assert from 'node:assert/strict';
import { compileEmbedding, jobEmbeddingText, resumeEmbeddingText } from '../../matching/embedText.js';
import { createExtractor, loadMatchingConfig } from '../../matching/index.js';

const config = loadMatchingConfig();
const base = { ...config.embedding };
const compiled = compileEmbedding(base);
const job = (description, extra = {}) => jobEmbeddingText(
  { title: 'Senior SDET', seniority: 'senior', skillLabels: ['Python', 'Selenium'], description, ...extra }, compiled);

test('compileEmbedding accepts the shipped file', () => {
  assert.equal(compiled.version, base.version);
  assert.equal(compiled.model, 'gte-small');
  assert.equal(compiled.maxChars, 1800);
});

test('compileEmbedding rejects bad values, naming embedding.json', () => {
  const bad = [
    { version: 0 }, { version: 'x' }, { model: '' }, { model: 3 },
    { max_chars: 199 }, { max_chars: 8001 }, { max_chars: 1.5 },
    { start_window: -0.1 }, { start_window: 1.1 }, { start_window: 'a' },
    { role_section_headings: 'x' }, { role_section_headings: [''] }, { role_section_headings: [1] },
  ];
  for (const patch of bad) {
    assert.throws(() => compileEmbedding({ ...base, ...patch }), /^Error: embedding\.json: /, JSON.stringify(patch));
  }
  for (const v of [null, undefined, [], 'x']) assert.throws(() => compileEmbedding(v), /embedding\.json/);
  assert.doesNotThrow(() => compileEmbedding({ ...base, role_section_headings: [], start_window: 0 }));
});

test('job layout: title, seniority, skills, description, in that order', () => {
  assert.equal(job('Build tests.'), 'Senior SDET. Seniority: senior. Skills: Python, Selenium. Build tests.');
});

test('missing parts are left out, odd input never throws', () => {
  assert.equal(jobEmbeddingText({ title: 'T' }, compiled), 'T.');
  assert.equal(jobEmbeddingText(null, compiled), '');
  assert.equal(jobEmbeddingText({ title: 5, seniority: {}, skillLabels: 'x', description: [] }, compiled), '');
  assert.equal(resumeEmbeddingText(undefined, compiled), '');
  assert.equal(resumeEmbeddingText({ titles: 'x', bullets: [1, null] }, compiled), '');
});

test('whitespace is collapsed', () => {
  assert.equal(job('a \n\n  b\t\tc'), 'Senior SDET. Seniority: senior. Skills: Python, Selenium. a b c');
});

test('the description starts at a role heading that begins a line, inside the start window', () => {
  const text = `Welcome to Acme, the best.\nAbout the role\nYou will write tests. ${'x '.repeat(40)}`;
  assert.match(job(text), /Selenium\. About the role You will write tests\./);
  assert.ok(!job(text).includes('Welcome'));
});

test('a heading after sentence punctuation counts; mid-sentence does not', () => {
  const after = `We are Acme. A great place. Responsibilities: build. ${'y '.repeat(60)}`;
  assert.match(job(after), /Selenium\. Responsibilities: build\./);
  const mid = `We love the work and your role in shaping it. ${'y '.repeat(60)}`;
  assert.match(job(mid), /Selenium\. We love/);
});

test('the heading match is case-insensitive and takes a curly apostrophe', () => {
  const text = `Intro text here.\nWHAT YOU’LL DO\nShip it. ${'z '.repeat(40)}`;
  assert.match(job(text), /Selenium\. WHAT YOU’LL DO Ship it\./);
});

test('a heading beyond the start window is ignored, and the earliest valid one wins', () => {
  const late = `${'intro words '.repeat(30)}\nAbout the role\nlate.`;
  assert.match(job(late), /Selenium\. intro words/);
  const two = `x\nResponsibilities\nfirst. ${'p '.repeat(30)}\nAbout the role\nsecond.`;
  assert.match(job(two), /Selenium\. Responsibilities first\./);
});

test('start_window 0 never uses a heading', () => {
  const c = compileEmbedding({ ...base, start_window: 0 });
  const out = jobEmbeddingText({ title: 'T', description: 'intro\nAbout the role\nbody' }, c);
  assert.equal(out, 'T. intro About the role body');
});

test('output is cut to max_chars at a word boundary', () => {
  const c = compileEmbedding({ ...base, max_chars: 200 });
  const out = jobEmbeddingText({ title: 'T', description: 'word '.repeat(200) }, c);
  assert.ok(out.length <= 200);
  assert.ok(out.endsWith('word'), out.slice(-10));
  const long = jobEmbeddingText({ title: 'T', description: 'a'.repeat(500) }, c);
  assert.equal(long.length, 200);
});

test('resume layout: up to 3 titles, summary preferred over bullets', () => {
  const r = { titles: ['A', 'B', 'C', 'D'], seniority: 'mid', skillLabels: ['Go'], summary: 'Sum.', bullets: ['b1'] };
  assert.equal(resumeEmbeddingText(r, compiled), 'A / B / C. Seniority: mid. Skills: Go. Sum.');
  assert.equal(resumeEmbeddingText({ ...r, summary: '  ' }, compiled), 'A / B / C. Seniority: mid. Skills: Go. b1');
  assert.equal(resumeEmbeddingText({ ...r, summary: undefined, bullets: ['b1', 'b2'] }, compiled).endsWith('b1 b2'), true);
});

test('createExtractor adds labels, embedding texts, version and key', () => {
  const x = createExtractor(config);
  assert.equal(x.labels.get('python'), 'Python');
  assert.equal(x.embeddingVersion, `s${config.skills.version}.l${config.seniority.version}.e${config.embedding.version}:gte-small`);
  assert.equal(x.embeddingKey('abc'), `abc:${x.embeddingVersion}`);
  const j = { title: 'Senior QA Engineer', description_text: 'You will write Python and Selenium tests.' };
  const e = x.extractJob(j);
  const text = x.jobEmbeddingText(j, e);
  assert.match(text, /^Senior QA Engineer\. Seniority: senior\. Skills: .*Python.*\. You will write/);
  const r = x.resumeEmbeddingText({ titles: ['QA Engineer'], summary: 'Tester.' }, x.extractResume({ titles: ['QA Engineer'], text: 'Python' }));
  assert.match(r, /^QA Engineer\. Seniority: \w+\. Skills: .*Python.*\. Tester\.$/);
  assert.equal(x.jobEmbeddingText(null, null), '');
});

test('loadMatchingConfig validates embedding.json by compiling it', () => {
  assert.throws(() => createExtractor({ ...config, embedding: { ...base, max_chars: 5 } }), /embedding\.json: max_chars/);
});
