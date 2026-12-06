import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyApplyUrl, evaluateAcceptance, hostOf } from '../../scripts/lib/acceptance.js';

test('hostOf reads http(s) hosts only', () => {
  assert.equal(hostOf('https://Boards.Greenhouse.io/acme/jobs/1'), 'boards.greenhouse.io');
  assert.equal(hostOf('https://example.com./x'), 'example.com');
  for (const bad of ['', 'not a url', 'javascript:alert(1)', 'ftp://example.com/x', null, undefined, 5]) {
    assert.equal(hostOf(bad), null, String(bad));
  }
});

test('classifyApplyUrl: ATS and company hosts pass, job boards and junk fail', () => {
  for (const [url, kind] of [
    ['https://boards.greenhouse.io/acme/jobs/1', 'ats'],
    ['https://job-boards.greenhouse.io/acme/jobs/1', 'ats'],
    ['https://jobs.lever.co/acme/abc', 'ats'],
    ['https://jobs.eu.lever.co/acme/abc', 'ats'],
    ['https://jobs.ashbyhq.com/acme/abc', 'ats'],
    ['https://jobs.smartrecruiters.com/Acme/123', 'ats'],
    ['https://www.stripe.com/jobs/listing/x/1', 'company'],
    ['https://careers.example.com/jobs/1', 'company'],
  ]) {
    const c = classifyApplyUrl(url);
    assert.equal(c.ok, true, url);
    assert.equal(c.kind, kind, url);
  }
  for (const url of [
    'https://www.linkedin.com/jobs/view/1',
    'https://in.indeed.com/viewjob?jk=1',
    'https://www.naukri.com/job-listings-1',
    'https://wellfound.com/jobs/1',
    'https://angel.co/company/x/jobs',
    'https://www.glassdoor.com/job-listing/x',
    'https://foundit.in/job/1',
    'https://cutshort.io/job/1',
  ]) {
    const c = classifyApplyUrl(url);
    assert.equal(c.ok, false, url);
    assert.equal(c.kind, 'job_board', url);
  }
  assert.equal(classifyApplyUrl('nope').kind, 'invalid');
  // A lookalike is not the job board.
  assert.equal(classifyApplyUrl('https://notlinkedin.com/x').ok, true);
});

const good = (i) => ({
  match: 90 - i,
  role_families: ['sdet_qa', 'backend'],
  apply_url: i % 2 ? 'https://jobs.lever.co/acme/1' : 'https://careers.example.com/1',
});

test('evaluateAcceptance passes a clean SDET result set', () => {
  const rows = Array.from({ length: 30 }, (_, i) => good(i));
  const report = evaluateAcceptance(rows);
  assert.equal(report.ok, true, JSON.stringify(report.checks));
  assert.equal(report.checks.length, 4);
});

test('evaluateAcceptance names each failure', () => {
  const few = evaluateAcceptance(Array.from({ length: 19 }, (_, i) => good(i)));
  assert.equal(few.ok, false);
  assert.equal(few.checks[0].ok, false);

  const lowRows = Array.from({ length: 25 }, (_, i) => good(i));
  lowRows[24].match = 49;
  assert.equal(evaluateAcceptance(lowRows).checks[1].ok, false);

  const mixed = Array.from({ length: 25 }, (_, i) => good(i));
  for (const i of [0, 1, 2]) mixed[i].role_families = ['backend']; // 17 of 20 = 85%
  const share = evaluateAcceptance(mixed);
  assert.equal(share.checks[2].ok, false);
  mixed[2].role_families = ['sdet_qa']; // 18 of 20 = 90%
  assert.equal(evaluateAcceptance(mixed).checks[2].ok, true);

  const board = Array.from({ length: 25 }, (_, i) => good(i));
  board[3].apply_url = 'https://www.linkedin.com/jobs/view/1';
  const b = evaluateAcceptance(board);
  assert.equal(b.ok, false);
  assert.match(b.checks.at(-1).detail, /linkedin\.com/);
});

test('evaluateAcceptance without the SDET checks only runs the generic ones', () => {
  const rows = [{ match: 70, role_families: ['backend'], apply_url: 'https://jobs.ashbyhq.com/a/b' }];
  const report = evaluateAcceptance(rows, { sdet: false });
  assert.equal(report.ok, true);
  assert.equal(report.checks.length, 3);
  assert.equal(evaluateAcceptance([], { sdet: false }).ok, false);
});
