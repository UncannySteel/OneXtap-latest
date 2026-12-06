// FEED_SOURCES (server/lib/feedSources.js) must know every ATS the collector
// stores jobs from: a job the feed lists but job-detail cannot read is a dead
// "View details" and an unexplainable "Why this match?".
import test from 'node:test';
import assert from 'node:assert/strict';
import { FEED_SOURCES } from '../../server/lib/feedSources.js';
import { SOURCES } from '../../collector/sources/index.js';

test('every collector source can serve a live job detail', () => {
  assert.deepEqual(Object.keys(FEED_SOURCES).sort(), Object.keys(SOURCES).sort());
  for (const [ats, source] of Object.entries(FEED_SOURCES)) {
    assert.equal(typeof source.fetchPosting, 'function', `${ats}.fetchPosting`);
    assert.equal(typeof source.postingHtml, 'function', `${ats}.postingHtml`);
  }
});

test('SmartRecruiters detail HTML is built from the posting sections', () => {
  const html = FEED_SOURCES.smartrecruiters.postingHtml({
    jobAd: { sections: {
      jobDescription: { title: 'Job Description', text: '<p>Build <strong>tests</strong></p>' },
      qualifications: { title: 'Qualifications', text: '<ul><li>Playwright</li></ul>' },
    } },
  });
  assert.match(html, /<h3>Job Description<\/h3><p>Build <strong>tests<\/strong><\/p>/);
  assert.match(html, /Playwright/);
});
