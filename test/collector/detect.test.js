// detectAts: every careers URL shape the CLI accepts, and everything it must
// refuse. No network.

import test from 'node:test';
import assert from 'node:assert/strict';
import { detectAts, ATS_IDS, SLUG_RE } from '../../collector/detect.js';

const gh = (slug) => ({ ats: 'greenhouse', slug });
const lv = (slug) => ({ ats: 'lever', slug });
const ab = (slug) => ({ ats: 'ashby', slug });
const sr = (slug) => ({ ats: 'smartrecruiters', slug });

function table(cases) {
  for (const [input, expected] of cases) {
    assert.deepEqual(detectAts(input), expected, `input: ${JSON.stringify(input)}`);
  }
}

test('ATS_IDS lists the four sources', () => {
  assert.deepEqual(ATS_IDS, ['greenhouse', 'lever', 'ashby', 'smartrecruiters']);
});

test('greenhouse board and job URLs', () => {
  table([
    ['https://boards.greenhouse.io/figma', gh('figma')],
    ['https://boards.greenhouse.io/figma/', gh('figma')],
    ['https://boards.greenhouse.io/figma/jobs/12345', gh('figma')],
    ['https://job-boards.greenhouse.io/stripe', gh('stripe')],
    ['https://job-boards.greenhouse.io/stripe/jobs/987?gh_src=abc#apply', gh('stripe')],
    ['https://boards.eu.greenhouse.io/acme', gh('acme')],
    ['https://job-boards.eu.greenhouse.io/acme/jobs/1', gh('acme')],
  ]);
});

test('greenhouse API and embed forms', () => {
  table([
    ['https://boards-api.greenhouse.io/v1/boards/figma/jobs', gh('figma')],
    ['https://boards-api.greenhouse.io/v1/boards/figma', gh('figma')],
    ['https://boards-api.greenhouse.io/v1/boards/figma/jobs?content=true', gh('figma')],
    ['https://boards.greenhouse.io/embed/job_board?for=figma', gh('figma')],
    ['https://boards.greenhouse.io/embed/job_board?for=figma&b=https%3A%2F%2Fx.com', gh('figma')],
    ['https://boards.greenhouse.io/embed/job_app?for=figma&token=1', gh('figma')],
    ['boards.greenhouse.io/embed/job_board/?for=figma', gh('figma')],
  ]);
  assert.equal(detectAts('https://boards.greenhouse.io/embed/job_board'), null);
  assert.equal(detectAts('https://boards.greenhouse.io/embed/other?for=figma'), null);
  assert.equal(detectAts('https://boards-api.greenhouse.io/v2/boards/figma'), null);
  assert.equal(detectAts('https://boards-api.greenhouse.io/figma'), null);
});

test('lever board and API URLs', () => {
  table([
    ['https://jobs.lever.co/spotify', lv('spotify')],
    ['https://jobs.lever.co/spotify/', lv('spotify')],
    ['https://jobs.lever.co/spotify/0a1b2c3d-1111-2222-3333-444455556666/apply', lv('spotify')],
    ['https://jobs.eu.lever.co/acme', lv('acme')],
    ['https://api.lever.co/v0/postings/spotify', lv('spotify')],
    ['https://api.lever.co/v0/postings/spotify?mode=json', lv('spotify')],
    ['https://api.eu.lever.co/v0/postings/acme?mode=json', lv('acme')],
  ]);
  assert.equal(detectAts('https://api.lever.co/spotify'), null);
});

test('ashby board and API URLs', () => {
  table([
    ['https://jobs.ashbyhq.com/ramp', ab('ramp')],
    ['https://jobs.ashbyhq.com/ramp/', ab('ramp')],
    ['https://jobs.ashbyhq.com/ramp/3f1e2d4c-aaaa-bbbb-cccc-ddddeeeeffff?utm_source=x', ab('ramp')],
    ['https://api.ashbyhq.com/posting-api/job-board/ramp', ab('ramp')],
    ['https://api.ashbyhq.com/posting-api/job-board/ramp?includeCompensation=true', ab('ramp')],
  ]);
  assert.equal(detectAts('https://api.ashbyhq.com/ramp'), null);
});

test('smartrecruiters board and API URLs keep slug case', () => {
  table([
    ['https://jobs.smartrecruiters.com/BoschGroup', sr('BoschGroup')],
    ['https://jobs.smartrecruiters.com/Ubisoft2/743999-some-title', sr('Ubisoft2')],
    ['https://careers.smartrecruiters.com/Canva', sr('Canva')],
    ['https://careers.smartrecruiters.com/Canva/', sr('Canva')],
    ['https://api.smartrecruiters.com/v1/companies/Wix2/postings?limit=1', sr('Wix2')],
    ['https://api.smartrecruiters.com/v1/companies/Wix2', sr('Wix2')],
  ]);
  assert.equal(detectAts('https://api.smartrecruiters.com/v1/postings/Wix2'), null);
});

test('scheme, host case, whitespace and fragments do not matter', () => {
  table([
    ['boards.greenhouse.io/figma', gh('figma')],
    ['jobs.lever.co/spotify/', lv('spotify')],
    ['HTTPS://JOBS.LEVER.CO/spotify', lv('spotify')],
    ['https://Jobs.Ashbyhq.COM/ramp', ab('ramp')],
    ['http://jobs.lever.co/spotify', lv('spotify')],
    ['  https://jobs.lever.co/spotify  ', lv('spotify')],
    ['https://jobs.lever.co/spotify#openings', lv('spotify')],
    ['https://jobs.lever.co/spotify?team=Eng&location=India', lv('spotify')],
    ['https://jobs.lever.co:443/spotify', lv('spotify')],
  ]);
});

test('slugs are URI-decoded and must match SLUG_RE', () => {
  table([
    ['https://jobs.lever.co/acme%2Dlabs', lv('acme-labs')],
    ['https://jobs.lever.co/acme%2Elabs', lv('acme.labs')],
    ['https://boards.greenhouse.io/embed/job_board?for=acme%2Dlabs', gh('acme-labs')],
    ['https://jobs.lever.co/a.b_c-d', lv('a.b_c-d')],
  ]);
  for (const bad of [
    'https://jobs.lever.co/acme%20labs',
    'https://jobs.lever.co/acme%2Flabs',
    'https://jobs.lever.co/acme%',
    'https://jobs.lever.co/acme%E0%A4%A',
    'https://jobs.lever.co/-leading',
    'https://jobs.lever.co/.dot',
    'https://jobs.lever.co/caf%C3%A9',
    `https://jobs.lever.co/${'a'.repeat(101)}`,
    'https://boards.greenhouse.io/embed/job_board?for=bad%20slug',
    'https://boards.greenhouse.io/embed/job_board?for=',
  ]) {
    assert.equal(detectAts(bad), null, bad);
  }
  assert.deepEqual(detectAts(`https://jobs.lever.co/${'a'.repeat(100)}`), lv('a'.repeat(100)));
  assert.ok(SLUG_RE.test('BoschGroup'));
  assert.ok(!SLUG_RE.test('a b'));
});

test('a host with no slug is null', () => {
  for (const input of [
    'https://boards.greenhouse.io',
    'https://boards.greenhouse.io/',
    'https://jobs.lever.co',
    'jobs.ashbyhq.com/',
    'https://careers.smartrecruiters.com',
    'boards.greenhouse.io',
  ]) {
    assert.equal(detectAts(input), null, input);
  }
});

test('bare slugs carry no ATS', () => {
  table([
    ['spotify', { ats: null, slug: 'spotify' }],
    ['BoschGroup', { ats: null, slug: 'BoschGroup' }],
    ['  acme-labs_2 ', { ats: null, slug: 'acme-labs_2' }],
    ['Ubisoft2', { ats: null, slug: 'Ubisoft2' }],
  ]);
  for (const bad of ['-acme', '_acme', 'a b', 'ac!me', 'ünï', 'a'.repeat(101)]) {
    assert.equal(detectAts(bad), null, bad);
  }
});

test('explicit ats:slug form', () => {
  table([
    ['lever:spotify', lv('spotify')],
    ['greenhouse:figma', gh('figma')],
    ['ashby:ramp', ab('ramp')],
    ['smartrecruiters:BoschGroup', sr('BoschGroup')],
    ['LEVER:spotify', lv('spotify')],
    [' ashby:ramp ', ab('ramp')],
    ['lever:acme.io', lv('acme.io')],
  ]);
  for (const bad of ['workday:acme', 'lever:', ':spotify', 'lever:bad slug', 'lever:-x', 'lever:a:b', 'lever:a/b']) {
    assert.equal(detectAts(bad), null, bad);
  }
});

test('unknown hosts and non-careers URLs are null', () => {
  for (const input of [
    'https://www.linkedin.com/jobs/view/123456',
    'linkedin.com/jobs/view/123456',
    'https://in.indeed.com/viewjob?jk=abc',
    'indeed.com/q-sdet-jobs.html',
    'https://www.greenhouse.io/careers',
    'https://example.com/lever',
    'https://jobs.lever.co.evil.com/spotify',
    'https://evil.com/jobs.lever.co/spotify',
    'https://notjobs.lever.co/spotify',
    'ftp://jobs.lever.co/spotify',
    'mailto:a@b.co',
    'javascript:alert(1)',
    'https://',
    'http://[bad',
  ]) {
    assert.equal(detectAts(input), null, input);
  }
});

test('empty and non-string input is null and never throws', () => {
  for (const input of [undefined, null, 5, 0, NaN, true, {}, [], ['lever:spotify'], () => 1, '', '   ', '\n', '/', '//', ':']) {
    assert.doesNotThrow(() => detectAts(input));
    assert.equal(detectAts(input), null, String(input));
  }
});
