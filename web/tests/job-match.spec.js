// End-to-end checks for Job Matches: the made-up index in web/public/jobs-index-sample,
// matched in the browser. The account is stubbed (stubs.js), the paid actions and the
// job boards below, so nothing here reaches a real project, model or job board.
import { test, expect } from '@playwright/test';
import { stubAuth, stubApi } from './stubs.js';
import { MATCHER_VERSION } from '../../src/matching/index.js';
import { DEFAULT_PROFILE } from '../../src/profileDefaults.js';

const RESUME = {
  name: 'Ada CV', fileName: 'ada-cv.pdf', fileSize: 2048, mimeType: 'application/pdf',
  uploadedAt: '2026-12-01T10:00:00.000Z', sourceHash: 'e2e-hash-ada', parseSchemaVersion: 1, matcherVersion: MATCHER_VERSION,
  parsedAt: '2026-12-01T10:00:01.000Z',
  parsed: {
    skills: ['Selenium', 'Java', 'API testing', 'Python', 'Playwright', 'TypeScript'], titles: ['QA Automation Engineer'], yearsExperience: 6,
    keywords: [], seniority: null, education: [{ degree: 'Bachelor of Science', field: 'Computer Science' }],
    experience: [{ title: 'QA Automation Engineer', company: 'Norwick Labs', startDate: '2020-01', endDate: 'Present', description: 'Built Selenium suites in Java for the payments API.' }],
    certificates: [], summary: 'QA automation engineer.',
  },
  corpus: [{ ref: 'exp-0', kind: 'experience', text: 'Built Selenium suites in Java for the payments API.', sourceSpan: null, meta: {} }],
  cvText: 'Ada Tester. QA automation engineer. Selenium, Java, API testing, Python, Playwright, TypeScript.', needsReupload: false,
};

const HOSTILE_HTML = '<h2>About the role</h2><p onclick="window.__pwned = 1">You will test <strong>payments</strong>. <a href="javascript:window.__pwned=1">click</a></p>'
  + '<script>window.__pwned = 1</script><img src="x" onerror="window.__pwned = 1"><iframe src="https://evil.example.com"></iframe>';

const EXPLAINED = {
  verdict: 'A strong fit with one gap.',
  requirements: [
    { text: 'Selenium', importance: 'must', status: 'met', evidence: 'Built Selenium suites' },
    { text: 'Kubernetes', importance: 'nice', status: 'gap', evidence: null },
  ],
};
const TAILORED = {
  summary: 'QA automation engineer who tests payments.', skills: ['Selenium', 'Java'],
  experience: [{ title: 'QA Automation Engineer', company: 'Norwick Labs', bullets: ['Built Selenium suites in Java for the payments API.'] }],
  removed: [
    { text: 'Cut test time by 90%.', reason: 'number not in your CV' },
    { text: 'Designed and built Selenium suites in Java for the payments API.', reason: 'Claim not supported by your CV', restored: 'Built Selenium suites in Java for the payments API.' },
  ],
};

async function open(page, isMobile, { credits = 3, resume = true, index = '/jobs-index-sample/', profile = null } = {}) {
  await stubAuth(page);
  const api = await stubApi(page, { credits });
  const paid = [];
  await page.route('**/api/job-match/*', async (route) => {
    const request = route.request();
    const kind = new URL(request.url()).pathname.split('/').pop();
    paid.push({ kind, body: request.postDataJSON() });
    if (api.state.credits <= 0) return route.fulfill({ status: 403, json: { error: 'No credits remaining' } });
    api.state.credits -= 1;
    return route.fulfill({ json: kind === 'explain' ? EXPLAINED : TAILORED });
  });
  const boards = [];
  await page.route(/^https:\/\/(boards-api\.greenhouse\.io|api(\.eu)?\.lever\.co|api\.ashbyhq\.com)\//, (route) => {
    const url = new URL(route.request().url());
    boards.push(url.href);
    const headers = { 'access-control-allow-origin': '*' };
    if (url.hostname !== 'boards-api.greenhouse.io') return route.fulfill({ status: 404, headers, json: {} });
    return route.fulfill({ headers, json: {
      id: Number(url.pathname.split('/').pop()), title: 'Senior QA Automation Engineer', absolute_url: 'https://boards.greenhouse.io/northwind-labs/jobs/1',
      location: { name: 'London, UK' }, first_published: '2026-12-08T00:00:00Z', content: HOSTILE_HTML.replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    } });
  });

  // Signed in the way a reader is, then a resume put where the resume store keeps it.
  await page.goto('/contact/');
  await page.waitForFunction(() => document.fonts.status === 'loaded');
  await (isMobile ? page.tap('.hud [data-login]') : page.click('.hud [data-login]'));
  await page.fill('#loginEmail', 'reader@example.com');
  await page.fill('#loginPassword', 'hunter22');
  await (isMobile ? page.tap('#loginSubmit') : page.click('#loginSubmit'));
  await expect(page.locator('#loginDoneText')).toHaveText('Signed in as reader@example.com.');
  if (resume) await page.evaluate((r) => localStorage.setItem('onextap_resumes', JSON.stringify({ resumes: { r1: r }, activeResumeId: 'r1' })), RESUME);
  if (profile) await page.evaluate((p) => localStorage.setItem('onextap_profiles', JSON.stringify(p)), { profiles: { default: { name: 'Default', autofillData: profile } }, activeProfileId: 'default' });
  await page.goto(`/dashboard/?jobsIndex=${index}#/job-matches`);
  return { api, paid, boards };
}

const card = (page, title) => page.locator('article.job').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
const TOP = 'Senior QA Automation Engineer';

test.describe('Job Matches', () => {
  test('matches the resume in the browser, applies filters at once and fits the screen', async ({ page, isMobile }) => {
    const { api, paid, boards } = await open(page, isMobile);
    await expect(page.locator('.results-count')).toHaveText(/^\d+ roles · \d+ postings · index of /);
    await expect(card(page, TOP).getByText('Selenium')).toBeVisible();
    await expect(card(page, TOP).getByRole('link', { name: 'Apply on company site' })).toHaveAttribute('href', /^https:\/\/boards\.greenhouse\.io\/northwind-labs\//);
    // Best first.
    const scores = (await page.locator('.job-top .tag').allTextContents()).map((t) => parseInt(t, 10));
    expect(scores.length).toBeGreaterThan(1);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));

    await page.locator('label', { hasText: 'Remote only' }).click();
    await expect(card(page, TOP)).toHaveCount(0);
    await expect(page.locator('article.job').first()).toBeVisible();

    // Nothing about the reader went anywhere: only the account was asked for.
    expect(paid).toHaveLength(0);
    expect(boards).toHaveLength(0);
    expect(api.calls.filter((c) => c.body)).toHaveLength(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  test('a chosen country lists only jobs there, remote ones too, and survives a refresh', async ({ page, isMobile }) => {
    // A profile with a name, its country never touched: the built-in "United States" must not be taken for the reader's.
    await open(page, isMobile, { profile: { ...DEFAULT_PROFILE, firstName: 'Ada', email: 'ada@example.com' } });
    const chosen = page.locator('.country-chips .chip');
    const places = () => page.locator('article.job .job-meta span:nth-child(2)').allTextContents();
    const count = page.locator('.results-count');
    const addCountry = page.locator('[data-fid="country-add"]');
    await expect(page.getByText('Anywhere. Add a country')).toBeVisible();
    await expect(chosen).toHaveCount(0);
    await expect.poll(async () => (await places()).includes('Remote')).toBe(true);

    await addCountry.selectOption('GB');
    await expect(chosen).toHaveText(['United Kingdom']);
    await expect.poll(async () => { const p = await places(); return p.length > 0 && p.every((x) => /UK/.test(x)); }).toBe(true);
    const inUk = await count.textContent();

    await page.reload();
    await expect(chosen).toHaveText(['United Kingdom']);
    await expect(count).toHaveText(inUk);

    // Remote jobs from elsewhere only once asked for, and that is remembered too, as is a second country.
    await page.locator('label', { hasText: 'Show remote jobs from other countries' }).click();
    await expect.poll(async () => (await places()).includes('Remote')).toBe(true);
    await addCountry.selectOption('DE');
    await page.reload();
    await expect(chosen).toHaveText(['United Kingdom', 'Germany']);
    await expect(page.getByLabel('Show remote jobs from other countries')).toBeChecked();
    await expect.poll(async () => (await places()).some((p) => /Germany/.test(p))).toBe(true);

    // "Anywhere" is a choice as well.
    await page.getByRole('button', { name: 'Remove Germany' }).click();
    await page.getByRole('button', { name: 'Remove United Kingdom' }).click();
    await page.reload();
    await expect(page.getByText('Anywhere. Add a country')).toBeVisible();
    await expect(count).toBeVisible();
    await expect(chosen).toHaveCount(0);
  });

  test("rebuilds an employer's posting without its scripts", async ({ page, isMobile }) => {
    const { boards } = await open(page, isMobile);
    await card(page, TOP).getByRole('button', { name: 'Details' }).click();
    const detail = card(page, TOP).locator('.job-detail');
    await expect(detail.getByText('About the role')).toBeVisible();
    await expect(detail.locator('strong')).toHaveText('payments');
    await expect(detail.locator('script, iframe, img, [onclick], a[href^="javascript"]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
    expect(boards).toHaveLength(1);
  });

  test('Explain my fit and Customise CV cost a credit each, and reopening is free', async ({ page, isMobile }) => {
    const { api, paid } = await open(page, isMobile);
    const job = card(page, TOP);
    const explain = job.getByRole('button', { name: /^Explain my fit/ });
    await expect(explain).toContainText('1 credit');
    await explain.click();
    await expect(job.getByText('A strong fit with one gap.')).toBeVisible();
    await expect(explain).toContainText('ready');
    expect(paid[0].body.job.text).toContain('You will test payments');
    expect(paid[0].body.candidate.skills).toContain('Selenium');

    const tailor = job.getByRole('button', { name: /^Customise CV/ });
    await tailor.click();
    await expect(job.getByText('QA automation engineer who tests payments.')).toBeVisible();
    await expect(job.getByText('Cut test time by 90%.')).toBeVisible();
    expect(api.state.credits).toBe(1);

    await explain.click();
    await expect(job.getByText('A strong fit with one gap.')).toBeVisible();
    expect(paid.map((c) => c.kind)).toEqual(['explain', 'tailor']);
    expect(api.state.credits).toBe(1);
  });

  test('Customise CV tells a line that was replaced from one that is gone, and says when nothing was charged', async ({ page, isMobile }) => {
    await open(page, isMobile);
    const job = card(page, TOP);
    const tailor = job.getByRole('button', { name: /^Customise CV/ });
    const block = (title) => job.locator('.explain-block').filter({ has: page.getByText(title, { exact: true }) });
    await tailor.click();
    await expect(block('Replaced with your own line').locator('li')).toHaveText([/^Designed and built .*Used instead: Built Selenium suites in Java for the payments API\.$/]);
    await expect(block('Removed by the fact check').locator('li')).toHaveText([/^Cut test time by 90%\./]);
    await expect(job.getByText(/you were not charged/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

    // Only the reader's own lines came back: refunded, and the button does not call it ready.
    await page.route('**/api/job-match/tailor', (route) => route.fulfill({ json: { ...TAILORED, summary: '', skills: [], removed: TAILORED.removed.slice(1), refunded: true } }));
    await page.reload();
    await tailor.click();
    await expect(job.getByText(/only your CV's own details are shown and you were not charged/)).toBeVisible();
    await expect(block('Removed by the fact check')).toHaveCount(0);
    await expect(tailor).toContainText('1 credit');
  });

  test('out of credits says so and shows no result', async ({ page, isMobile }) => {
    await open(page, isMobile, { credits: 0 });
    const job = card(page, TOP);
    await job.getByRole('button', { name: /^Explain my fit/ }).click();
    await expect(job.getByText('No credits remaining')).toBeVisible();
    await expect(job.getByRole('button', { name: /^Explain my fit/ })).toContainText('1 credit');
  });

  test('Cover letter opens the Cover Letter page filled from the job', async ({ page, isMobile }) => {
    await open(page, isMobile);
    await card(page, TOP).getByRole('button', { name: 'Cover letter' }).click();
    await expect(page).toHaveURL(/#\/cover-letter$/);
    await expect.poll(() => page.locator('input, textarea').evaluateAll((els) => els.map((e) => e.value).join('\n'))).toContain('Northwind Labs');
    expect(await page.locator('input, textarea').evaluateAll((els) => els.map((e) => e.value).join('\n'))).toContain('You will test payments');
  });

  test('says so when there is no resume', async ({ page, isMobile }) => {
    await open(page, isMobile, { resume: false });
    await expect(page.getByText('Start with your CV')).toBeVisible();
  });

  test('says so when there is no index', async ({ page, isMobile }) => {
    await page.route((url) => url.pathname.startsWith('/no-index/'), (route) => route.fulfill({ status: 404, body: '' }));
    await open(page, isMobile, { index: '/no-index/' });
    await expect(page.getByText('The job index is not available.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  });
});
