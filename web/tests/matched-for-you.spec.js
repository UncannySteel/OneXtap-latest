// End-to-end checks for Job Matches' "Matched for you" tab, against stubs: the
// account from a stubbed Supabase sign-in, the credits API from stubApi, and
// the job feed (/api/feed/*) and /api/jobs/explain from stubFeed below.
// Nothing here reaches a real project, a real model or a real job.
import { test, expect } from '@playwright/test';
import { stubAuth, stubApi } from './stubs.js';
import { MATCHER_VERSION } from '../../src/matching/index.js';

// ---------- the world the stubs describe ----------

const ROLES = ['backend', 'frontend', 'fullstack', 'data', 'ml', 'devops', 'mobile', 'security', 'qa', 'product', 'design']
  .map((id) => ({ id, label: { backend: 'Backend Engineer', frontend: 'Frontend Engineer', fullstack: 'Full-stack Engineer', data: 'Data Engineer', ml: 'Machine Learning', devops: 'DevOps & Platform', mobile: 'Mobile Engineer', security: 'Security', qa: 'QA & Test', product: 'Product Management', design: 'Design' }[id] }));
const SKILLS = [
  { id: 'python', label: 'Python' }, { id: 'postgresql', label: 'PostgreSQL' }, { id: 'docker', label: 'Docker' },
  { id: 'kubernetes', label: 'Kubernetes' }, { id: 'react', label: 'React' }, { id: 'terraform', label: 'Terraform' },
];
const VOCAB = {
  version: 'v1', skills: SKILLS, role_families: ROLES,
  levels: ['intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'manager'],
  countries: ['US', 'GB', 'DE', 'CA'], max_roles: 3, min_score: 50, max_page_size: 50,
};

// Two openings of one job (the case differs), then one that is gone, one that
// does not say where it is, and filler to make a second page.
const JOBS = [
  { job_id: 'j1a', company_name: 'Acme', ats: 'greenhouse', title: 'Backend Engineer', location_raw: 'Berlin, Germany', countries: ['DE'], remote_type: 'hybrid', apply_url: 'https://boards.example.com/acme/1', posted_at: new Date(Date.now() - 3 * 86400000).toISOString(), seniority: 'senior', role_families: ['backend'], match: 91, matched_skills: ['python', 'postgresql', 'docker'], missing_skills: ['kubernetes', 'terraform'], location_unknown: false },
  { job_id: 'j2', company_name: 'Beta Corp', ats: 'lever', title: 'Platform Engineer', location_raw: '', countries: [], remote_type: 'remote', apply_url: 'https://jobs.example.com/beta/2', posted_at: new Date(Date.now() - 2 * 3600000).toISOString(), seniority: 'mid', role_families: ['devops'], match: 72, matched_skills: ['docker'], missing_skills: [], location_unknown: false },
  { job_id: 'j1b', company_name: 'ACME', ats: 'greenhouse', title: 'backend engineer', location_raw: 'berlin, germany', countries: ['DE'], remote_type: 'hybrid', apply_url: 'https://boards.example.com/acme/2', posted_at: new Date(Date.now() - 9 * 86400000).toISOString(), seniority: 'senior', role_families: ['backend'], match: 84, matched_skills: ['python'], missing_skills: [], location_unknown: false },
  { job_id: 'j3', company_name: 'Gamma', ats: 'ashby', title: 'Data Engineer', location_raw: '', countries: [], remote_type: 'unknown', apply_url: 'https://jobs.example.com/gamma/3', posted_at: null, seniority: 'mid', role_families: ['data'], match: 55, matched_skills: ['postgresql'], missing_skills: ['python'], location_unknown: true },
  ...Array.from({ length: 21 }, (_, i) => ({
    job_id: `f${i}`, company_name: `Filler ${i}`, ats: 'lever', title: `Filler Role ${i}`, location_raw: 'Austin, TX', countries: ['US'], remote_type: 'onsite',
    apply_url: `https://jobs.example.com/f/${i}`, posted_at: new Date(Date.now() - 86400000).toISOString(), seniority: 'mid', role_families: ['backend'],
    match: 60 - (i % 5), matched_skills: [], missing_skills: [], location_unknown: false,
  })),
];

const HOSTILE_HTML = [
  '<h2>About the role</h2>',
  '<p onclick="window.__pwned = 1">You will build <strong>payment</strong> systems. <a href="https://example.com/team">Meet the team</a> or <a href="javascript:window.__pwned=1">click here</a>.</p>',
  '<script>window.__pwned = 1</script>',
  '<img src="x" onerror="window.__pwned = 1">',
  '<iframe src="https://evil.example.com"></iframe>',
  '<svg><script>window.__pwned = 1</script><text>svg text</text></svg>',
  '<div style="color:red"><span class="x">Plain wrapped text</span></div>',
  '<ul><li>Python</li><li>PostgreSQL</li></ul>',
].join('');

const EXPLANATION = {
  fitAnalysis: 'You have shipped payment systems on Postgres.\n\nKubernetes is the gap.',
  strengths: [{ requirement: 'PostgreSQL', evidence: 'Six years of production use.' }],
  gaps: [{ requirement: 'Kubernetes', severity: 'significant', evidence: 'Not on your resume.' }],
  tailoringSuggestions: [],
};

const RESUME = {
  name: 'Ada CV', fileName: 'ada-cv.pdf', fileSize: 2048, mimeType: 'application/pdf',
  uploadedAt: '2026-12-01T10:00:00.000Z', sourceHash: 'e2e-hash-ada', parseSchemaVersion: 1, matcherVersion: MATCHER_VERSION,
  parsedAt: '2026-12-01T10:00:01.000Z',
  parsed: {
    skills: ['Python', 'PostgreSQL'], titles: ['Backend Engineer'], yearsExperience: 6, keywords: [], seniority: null, education: [],
    experience: [{ title: 'Backend Engineer', company: 'Norwick Labs', description: 'Built payment systems.' }], certificates: [], summary: 'Backend engineer.',
  },
  corpus: [{ ref: 'exp-0', kind: 'experience', text: 'Built payment systems.', sourceSpan: null, meta: {} }],
  cvText: 'Ada Tester. Backend engineer. Python, PostgreSQL.', needsReupload: false,
};

/* The job feed and the explain route. `o`:
     vocab:    'ok' (default) | 503
     roles:    the families the resume yields (default ['backend']; [] is a resume with no role)
     match:    'ok' (default) | 503
     explain:  'ok' (default) | 'no-credits'
   Resolves with `calls` ({ path, method, body }) and `state`. `api` is stubApi's, so an explain is charged. */
async function stubFeed(page, api, o = {}) {
  const calls = [];
  const state = { roles: o.roles ?? ['backend'], detailAttempts: {} };
  await page.route((url) => url.pathname.startsWith('/api/feed/') || url.pathname === '/api/jobs/explain', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const body = request.postData() ? request.postDataJSON() : null;
    calls.push({ path, method: request.method(), body });
    const json = (status, data) => route.fulfill({ status, json: data });

    if (path === '/api/feed/vocabulary') return o.vocab === 503 ? json(503, { error: 'not deployed' }) : json(200, VOCAB);
    if (path === '/api/feed/update-match-profile') {
      const edits = body.edits || {};
      const skills = new Set(['python', 'postgresql']);
      for (const id of edits.add_skills || []) skills.add(id);
      for (const id of edits.remove_skills || []) skills.delete(id);
      const chosen = edits.role_families;
      return json(200, { profile: {
        version: 'v1', skills: [...skills], role_families: chosen || state.roles, role_source: chosen ? 'chosen' : 'resume',
        seniority: edits.seniority || 'mid', countries: [], remote_ok: true, embedding: new Array(384).fill(0.01),
      } });
    }
    if (path === '/api/feed/match-jobs') {
      if (o.match === 503) return json(503, { error: 'not deployed' });
      const min = body.filters.min_score;
      const pool = JOBS.filter((job) => job.match >= min).filter((job) => !body.filters.remote_only || job.remote_type === 'remote');
      return json(200, { jobs: pool.slice(body.offset, body.offset + body.limit), total: pool.length, params_version: 'p1' });
    }
    if (path.startsWith('/api/feed/job-detail/')) {
      const id = decodeURIComponent(path.split('/').pop());
      state.detailAttempts[id] = (state.detailAttempts[id] || 0) + 1;
      if (id === 'j2') return json(410, { error: 'gone' });
      if (id === 'j3' && state.detailAttempts[id] === 1) return json(502, { error: 'upstream' });
      return json(200, { id, title: 'x', apply_url: 'https://example.com', html: HOSTILE_HTML });
    }
    if (path === '/api/jobs/explain') {
      if (o.explain === 'no-credits' || api.state.credits <= 0) return json(403, { error: 'No credits remaining' });
      api.state.credits -= 1;
      return json(200, { ...EXPLANATION, creditsRemaining: api.state.credits, isPremium: false });
    }
    return json(404, { error: 'not stubbed' });
  });
  return { calls, state };
}

// Signed in the way a reader is (as dashboard.spec.js does), then a resume put
// where the resume store keeps it, then the dashboard on Job Matches.
async function signIn(page, isMobile) {
  await page.goto('/contact/');
  await page.waitForFunction(() => document.fonts.status === 'loaded');
  await (isMobile ? page.tap('.hud [data-login]') : page.click('.hud [data-login]'));
  await page.fill('#loginEmail', 'reader@example.com');
  await page.fill('#loginPassword', 'hunter22');
  await (isMobile ? page.tap('#loginSubmit') : page.click('#loginSubmit'));
  await expect(page.locator('#loginDoneText')).toHaveText('Signed in as reader@example.com.');
}

async function open(page, isMobile, { resume = true, credits = 3, feed = {}, tab } = {}) {
  await stubAuth(page);
  const api = await stubApi(page, { credits });
  const stub = await stubFeed(page, api, feed);
  await signIn(page, isMobile);
  await page.evaluate(({ record, resume, tab }) => {
    if (resume) localStorage.setItem('onextap_resumes', JSON.stringify({ resumes: { r1: record }, activeResumeId: 'r1' }));
    if (tab) localStorage.setItem('dashboard.jobs.tab', JSON.stringify(tab));
  }, { record: RESUME, resume, tab });
  await page.goto('/dashboard/#/job-matches');
  return { api, ...stub };
}

const callsTo = (stub, path) => stub.calls.filter((c) => c.path === path);
const card = (page, title) => page.locator('article.feed-job').filter({ has: page.getByRole('heading', { name: title, exact: true }) });

test.describe('Matched for you', () => {
  test('builds the profile from the resume, lists grouped matches and keeps the profile on the device', async ({ page, isMobile }) => {
    const stub = await open(page, isMobile);

    await expect(page.getByRole('tab', { name: 'Matched for you' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.results-count')).toHaveText(/^\d+ jobs at 50% or more$/);

    const built = callsTo(stub, '/api/feed/update-match-profile');
    expect(built).toHaveLength(1);
    expect(built[0].body.edits).toBeUndefined();
    expect(built[0].body.resume).toMatchObject({ skills: ['Python', 'PostgreSQL'], titles: ['Backend Engineer'], yearsExperience: 6, summary: 'Backend engineer.' });
    expect(built[0].body.resume.cvText).toContain('Backend engineer');

    // The first page: 20 jobs asked for, the profile carries the filters' countries.
    const matched = callsTo(stub, '/api/feed/match-jobs');
    expect(matched[0].body).toMatchObject({ limit: 20, offset: 0, filters: { min_score: 50, remote_only: false, posted_within_days: null } });
    expect(matched[0].body.profile).toMatchObject({ role_families: ['backend'], remote_ok: true, countries: ['US'] });
    expect(matched[0].body.profile.embedding).toHaveLength(384);

    // Same company, title and place, ignoring case: one card, "2 openings", the better score.
    await expect(page.getByRole('heading', { name: /^backend engineer$/i, level: 4 })).toHaveCount(1);
    const acme = card(page, 'Backend Engineer');
    await expect(acme.getByRole('button', { name: '2 openings' })).toBeVisible();
    await expect(acme.locator('.tag', { hasText: '91%' })).toBeVisible();
    await expect(acme.locator('.tag-ink', { hasText: '91%' })).toHaveCount(1);
    await expect(card(page, 'Platform Engineer').locator('.tag-olive', { hasText: '72%' })).toHaveCount(1);
    await expect(card(page, 'Platform Engineer').getByText('Remote')).toBeVisible();
    // Labels come from the vocabulary; the missing ones are quiet text.
    await expect(acme.locator('.tag-olive', { hasText: 'PostgreSQL' })).toBeVisible();
    await expect(acme.getByText('Also asks for: Kubernetes, Terraform')).toBeVisible();
    await expect(card(page, 'Data Engineer').getByText('Location not stated')).toBeVisible();

    // The apply link opens the company site safely.
    const apply = acme.getByRole('link', { name: 'Apply on company site' });
    await expect(apply).toHaveAttribute('href', 'https://boards.example.com/acme/1');
    await expect(apply).toHaveAttribute('target', '_blank');
    await expect(apply).toHaveAttribute('rel', 'noopener noreferrer');
    await acme.getByRole('button', { name: '2 openings' }).click();
    await expect(acme.getByRole('link', { name: /^Opening [12]/ })).toHaveCount(2);

    // Device storage only, and nothing was sent anywhere but the API.
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('onextap_match_profile')));
    expect(kept.byResume.r1.profile.role_families).toEqual(['backend']);
  });

  test('the role picker: up to 3, from-resume marks, reset, and Update profile sends the edit', async ({ page, isMobile }) => {
    const stub = await open(page, isMobile);
    await expect(page.locator('.results-count')).toBeVisible();

    const pill = page.getByRole('button', { name: /Roles to list/ });
    await expect(pill).toContainText('Backend Engineer');
    await expect(pill).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText('Only jobs in these roles are listed. Your skills still come from your resume.')).toBeVisible();
    await pill.click();
    await expect(pill).toHaveAttribute('aria-expanded', 'true');

    const chip = (name) => page.locator('.rolepick-panel .chip', { hasText: name });
    await expect(page.locator('.rolepick-panel .chip')).toHaveCount(11);
    await expect(chip('Backend Engineer')).toHaveAttribute('aria-pressed', 'true');
    await expect(chip('Backend Engineer')).toContainText('from your resume');
    await expect(page.getByRole('button', { name: 'Update profile' })).toBeDisabled();

    await chip('Frontend Engineer').click();
    await chip('Data Engineer').click();
    await expect(page.getByText('3 of 3 chosen')).toBeVisible();
    // A fourth is refused, not silently swapped.
    await expect(chip('DevOps & Platform')).toHaveAttribute('aria-disabled', 'true');
    await chip('DevOps & Platform').click({ force: true });
    await expect(chip('DevOps & Platform')).toHaveAttribute('aria-pressed', 'false');
    await expect(pill).toContainText('Backend Engineer, Frontend Engineer, Data Engineer');

    await expect(page.getByText('Not applied yet')).toBeVisible();
    await page.getByRole('button', { name: 'Update profile' }).click();
    await expect.poll(() => callsTo(stub, '/api/feed/update-match-profile').length).toBe(2);
    expect(callsTo(stub, '/api/feed/update-match-profile')[1].body.edits).toEqual({ role_families: ['backend', 'frontend', 'data'] });
    await expect.poll(() => callsTo(stub, '/api/feed/match-jobs').at(-1).body.profile.role_families).toEqual(['backend', 'frontend', 'data']);
    await expect(page.getByRole('button', { name: 'Update profile' })).toBeDisabled();

    // Back to the resume's own roles: an update with no edits at all.
    await expect(pill).toHaveAttribute('aria-expanded', 'false');   // an update closes the panel
    await pill.click();
    await page.getByRole('button', { name: 'Use my resume’s roles' }).click();
    await expect(pill).toContainText('Backend Engineer');
    await expect(pill).not.toContainText('Frontend');
    await page.getByRole('button', { name: 'Update profile' }).click();
    await expect.poll(() => callsTo(stub, '/api/feed/update-match-profile').length).toBe(3);
    expect(callsTo(stub, '/api/feed/update-match-profile')[2].body.edits).toBeUndefined();

    // The edits survive a reload, per resume, from the device.
    await page.getByRole('button', { name: /Roles to list/ }).click();
    await chip('Design').click();
    await page.getByRole('button', { name: 'Update profile' }).click();
    await expect.poll(() => callsTo(stub, '/api/feed/update-match-profile').length).toBe(4);
    const before = callsTo(stub, '/api/feed/update-match-profile').length;
    await page.reload();
    await expect(page.getByRole('button', { name: /Roles to list/ })).toContainText('Backend Engineer, Design');
    expect(callsTo(stub, '/api/feed/update-match-profile').length).toBe(before);
  });

  test('skills: remove one, add one from the vocabulary, refuse an unknown one', async ({ page, isMobile }) => {
    const stub = await open(page, isMobile);
    await expect(page.locator('.results-count')).toBeVisible();

    await expect(page.locator('.skill-chips .chip')).toHaveText(['Python', 'PostgreSQL']);
    await page.getByRole('button', { name: 'Remove Python' }).click();
    await expect(page.locator('.skill-chips .chip')).toHaveText(['PostgreSQL']);

    const add = page.getByLabel('Add a skill');
    await add.fill('Underwater basket weaving');
    await add.press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: 'is not a skill we match on yet' })).toBeVisible();
    await add.fill('kubernetes');
    await add.press('Enter');
    await expect(page.locator('.skill-chips .chip')).toHaveText(['PostgreSQL', 'Kubernetes']);

    await page.getByRole('button', { name: 'Update profile' }).click();
    await expect.poll(() => callsTo(stub, '/api/feed/update-match-profile').length).toBe(2);
    expect(callsTo(stub, '/api/feed/update-match-profile')[1].body.edits).toEqual({ add_skills: ['kubernetes'], remove_skills: ['python'] });
  });

  test('a resume with no role opens the picker and calls no match until one is chosen', async ({ page, isMobile }) => {
    const stub = await open(page, isMobile, { feed: { roles: [] } });
    await expect(page.getByRole('button', { name: /Roles to list/ })).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Choose the roles you want listed.').first()).toBeVisible();
    await expect(page.locator('.empty-box')).toContainText('Choose the roles you want listed.');
    expect(callsTo(stub, '/api/feed/match-jobs')).toHaveLength(0);
    await expect(page.getByRole('button', { name: 'Update profile' })).toBeDisabled();

    await page.locator('.rolepick-panel .chip', { hasText: 'Data Engineer' }).click();
    await page.getByRole('button', { name: 'Update profile' }).click();
    await expect(page.locator('.results-count')).toBeVisible();
    expect(callsTo(stub, '/api/feed/match-jobs').at(-1).body.profile.role_families).toEqual(['data']);
  });

  test('filters apply at once: minimum match, countries, remote, posted within, and Show more pages by 20', async ({ page, isMobile }) => {
    const stub = await open(page, isMobile);
    await expect(page.locator('.results-count')).toHaveText('25 jobs at 50% or more');
    await expect(page.locator('article.feed-job')).toHaveCount(19);   // 20 listings, two of them one job

    await page.getByRole('button', { name: 'Show more' }).click();
    await expect.poll(() => callsTo(stub, '/api/feed/match-jobs').at(-1).body.offset).toBe(20);
    await expect(page.locator('article.feed-job')).toHaveCount(24);
    await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);

    await page.getByLabel('Minimum match').fill('70');
    await expect(page.locator('.results-count')).toHaveText('3 jobs at 70% or more');
    expect(callsTo(stub, '/api/feed/match-jobs').at(-1).body.filters.min_score).toBe(70);

    await page.getByLabel('Remote only').check();
    await expect(page.locator('.results-count')).toHaveText('1 job at 70% or more');
    expect(callsTo(stub, '/api/feed/match-jobs').at(-1).body).toMatchObject({ filters: { remote_only: true }, profile: { remote_ok: true } });
    await page.getByLabel('Remote only').uncheck();

    await page.getByLabel('Include remote jobs').uncheck();
    await expect.poll(() => callsTo(stub, '/api/feed/match-jobs').at(-1).body.profile.remote_ok).toBe(false);
    await page.getByLabel('Posted within').selectOption('7');
    await expect.poll(() => callsTo(stub, '/api/feed/match-jobs').at(-1).body.filters.posted_within_days).toBe(7);

    // Countries: the default is chosen, another is added, and it goes into the profile.
    await expect(page.getByRole('button', { name: 'Remove United States' })).toBeVisible();
    await page.getByRole('combobox', { name: 'Countries' }).selectOption('GB');
    await expect.poll(() => callsTo(stub, '/api/feed/match-jobs').at(-1).body.profile.countries).toEqual(['US', 'GB']);
    await page.getByRole('button', { name: 'Remove United States' }).click();
    await expect.poll(() => callsTo(stub, '/api/feed/match-jobs').at(-1).body.profile.countries).toEqual(['GB']);
  });

  test('job detail renders only safe HTML; a gone job says so; a failure can be retried', async ({ page, isMobile }) => {
    const stub = await open(page, isMobile);
    await expect(page.locator('.results-count')).toBeVisible();

    const acme = card(page, 'Backend Engineer');
    await acme.getByRole('button', { name: 'View details' }).click();
    const detail = acme.locator('.job-detail');
    await expect(detail.getByRole('heading', { name: 'About the role' })).toBeVisible();
    await expect(detail.getByText('Plain wrapped text')).toBeVisible();
    await expect(detail.locator('strong')).toHaveText('payment');
    await expect(detail.locator('li')).toHaveText(['Python', 'PostgreSQL']);
    // Nothing executable or embedded survived, and nothing but the allowed attributes.
    await expect(detail.locator('script, img, iframe, svg, div, span')).toHaveCount(0);
    expect(await detail.evaluate((el) => el.innerHTML)).not.toMatch(/onclick|onerror|style=|javascript:|svg text/);
    const good = detail.getByRole('link', { name: 'Meet the team' });
    await expect(good).toHaveAttribute('href', 'https://example.com/team');
    await expect(good).toHaveAttribute('rel', 'noopener noreferrer nofollow');
    await expect(good).toHaveAttribute('target', '_blank');
    expect(await detail.locator('a', { hasText: 'click here' }).getAttribute('href')).toBeNull();
    expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
    expect(callsTo(stub, '/api/feed/job-detail/j1a')).toHaveLength(1);
    // Hiding and showing again does not ask again.
    await acme.getByRole('button', { name: 'Hide details' }).click();
    await acme.getByRole('button', { name: 'View details' }).click();
    await expect(detail).toBeVisible();
    expect(callsTo(stub, '/api/feed/job-detail/j1a')).toHaveLength(1);

    const beta = card(page, 'Platform Engineer');
    await beta.getByRole('button', { name: 'View details' }).click();
    await expect(beta.getByText('This job is no longer listed.')).toBeVisible();
    await expect(beta).toHaveClass(/is-gone/);

    const gamma = card(page, 'Data Engineer');
    await gamma.getByRole('button', { name: 'View details' }).click();
    await expect(gamma.getByRole('alert')).toContainText('Something went wrong on our side');
    await gamma.getByRole('button', { name: 'Try again' }).click();
    await expect(gamma.locator('.job-detail')).toBeVisible();
  });

  test('Why this match? costs a credit, shows the analysis inside the card, and refreshes the balance', async ({ page, isMobile }) => {
    const stub = await open(page, isMobile, { credits: 1 });
    await expect(page.locator('.results-count')).toBeVisible();

    const acme = card(page, 'Backend Engineer');
    const why = acme.getByRole('button', { name: /Why this match\?/ });
    await expect(why).toContainText('1 credit');
    await why.click();
    await expect(acme.getByText('Strengths')).toBeVisible();
    await expect(acme.getByText('Kubernetes is the gap.')).toBeVisible();
    const sent = callsTo(stub, '/api/jobs/explain')[0].body;
    expect(sent.job).toEqual({ feedJobId: 'j1a', title: 'Backend Engineer', company: 'Acme', location: 'Berlin, Germany', isRemote: false });
    expect(sent.corpus).toHaveLength(1);
    expect(sent.resumeProfile).toMatchObject({ skills: ['Python', 'PostgreSQL'], yearsExperience: 6 });
    await expect(page.locator('[data-bind="credits"]').first()).toHaveText('0');
    await expect(why).toContainText('ready');

    // Reading it again is free; it just closes and opens.
    await acme.getByRole('button', { name: 'Close' }).click();
    await expect(acme.getByText('Strengths')).toHaveCount(0);
    await why.click();
    await expect(acme.getByText('Strengths')).toBeVisible();
    expect(callsTo(stub, '/api/jobs/explain')).toHaveLength(1);

    // Another job, no credits left: the server's words, in the card.
    const beta = card(page, 'Platform Engineer');
    await beta.getByRole('button', { name: /Why this match\?/ }).click();
    await expect(beta.getByRole('alert')).toContainText('No credits remaining');
  });

  test('the tabs: arrow keys move between them and the choice is kept', async ({ page, isMobile }) => {
    await open(page, isMobile);
    const matched = page.getByRole('tab', { name: 'Matched for you' });
    const rank = page.getByRole('tab', { name: 'AI ranking' });
    await expect(page.getByRole('tablist')).toBeVisible();
    await expect(matched).toHaveAttribute('aria-selected', 'true');
    await expect(rank).toHaveAttribute('tabindex', '-1');
    await expect(page.getByRole('tabpanel')).toContainText('Matched for you');

    await matched.focus();
    await page.keyboard.press('ArrowRight');
    await expect(rank).toHaveAttribute('aria-selected', 'true');
    await expect(rank).toBeFocused();
    await expect(page.getByRole('tabpanel')).toContainText('What you are ranked on');
    await expect(page.locator('.rolepick')).toHaveCount(0);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('dashboard.jobs.tab')))).toBe('rank');

    await page.reload();
    await expect(page.getByRole('tab', { name: 'AI ranking' })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: 'AI ranking' }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByRole('tab', { name: 'Matched for you' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.results-count')).toBeVisible();
  });

  test('a feed that is not deployed says so, and offers AI ranking', async ({ page, isMobile }) => {
    await open(page, isMobile, { feed: { vocab: 503 } });
    await expect(page.getByText('Matched for you is not available yet.')).toBeVisible();
    await page.getByRole('button', { name: 'Try AI ranking' }).click();
    await expect(page.getByRole('tab', { name: 'AI ranking' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel')).toContainText('What you are ranked on');
  });

  test('a match that answers 503 shows the same state', async ({ page, isMobile }) => {
    await open(page, isMobile, { feed: { match: 503 } });
    await expect(page.getByText('Matched for you is not available yet.')).toBeVisible();
  });

  test('without a resume it asks for one and calls nothing', async ({ page, isMobile }) => {
    const stub = await open(page, isMobile, { resume: false });
    await expect(page.getByText('Drop a resume here, or use the picker')).toBeVisible();
    await expect(page.getByRole('button', { name: /Roles to list/ })).toHaveCount(0);
    expect(callsTo(stub, '/api/feed/update-match-profile')).toHaveLength(0);
    expect(callsTo(stub, '/api/feed/match-jobs')).toHaveLength(0);
  });

  test('on a phone the view fits the screen', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'phone layout only');
    await open(page, isMobile);
    await expect(page.locator('.results-count')).toBeVisible();
    await page.getByRole('button', { name: /Roles to list/ }).click();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const wide = await page.evaluate(() => [...document.querySelectorAll('.ws-body *')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).length);
    expect(wide).toBe(0);
  });
});

// Screenshots for review: MFY_SHOTS=/some/dir npx playwright test ... matched-for-you.spec.js -g screenshots
test('screenshots', async ({ page, isMobile }, testInfo) => {
  const dir = process.env.MFY_SHOTS;
  test.skip(!dir, 'set MFY_SHOTS to a directory to take them');
  const name = isMobile ? 'phone' : 'desktop';
  await open(page, isMobile);
  await expect(page.locator('.results-count')).toBeVisible();
  const secs = page.locator('.ws-body .ws-sec');
  // The sheet reveals sections as they scroll into view: give it a moment.
  const shot = async (loc, path) => { await loc.scrollIntoViewIfNeeded(); await page.waitForTimeout(1200); await loc.screenshot({ path }); };
  await shot(secs.nth(1), `${dir}/${name}-1-profile.png`);
  await page.getByRole('button', { name: /Roles to list/ }).click();
  await shot(secs.nth(1), `${dir}/${name}-2-picker.png`);
  await shot(secs.nth(2), `${dir}/${name}-3-filters.png`);
  await card(page, 'Backend Engineer').getByRole('button', { name: 'View details' }).click();
  await card(page, 'Backend Engineer').getByRole('button', { name: /Why this match/ }).click();
  await expect(card(page, 'Backend Engineer').getByText('Strengths')).toBeVisible();
  await shot(secs.nth(3), `${dir}/${name}-4-matches.png`);
  testInfo.annotations.push({ type: 'shots', description: dir });
});
