// End-to-end checks with the extension loaded unpacked: the dashboard's
// profile sync into it (ONEXTAP_SYNC_DATA), autofill from the popup, the
// popup's read-only Cover tab and the dashboard it sends you to for the rest,
// deleting the account, which clears the extension (ONEXTAP_WIPE_LOCAL), and
// the popup's application type picker, which only a build listing more than
// one type shows. playwright.extension.config.js runs this file
// (`npm run test:e2e:extension`), after tests/extension-build.js has built the
// extension with unresolvable addresses, twice: as the switch in
// src/applicationTypes.js lists the types, and with every type listed. The
// account and the API are stubbed on the whole browser context, so the same
// stubs answer the website and the extension's pages. Nothing here reaches a
// real project or a real model.
/* global chrome -- the evaluate() callbacks run in the extension's popup and worker */
import { test as base, expect, chromium } from '@playwright/test';
import { EXTENSION_DIR, EXTENSION_ALL_TYPES_DIR, EXTENSION_ENV } from './extension-build.js';
import { stubAuth, stubApi, stubDashboard, sessionFor } from './stubs.js';
import { supabaseStorageKey } from '../../src/supabaseSessionKey.js';
import { APPLICATION_TYPE_KEY } from '../../src/localKeys.js';
import { ALL_APPLICATION_TYPES } from '../../src/applicationTypes.js';

const SITE = 'http://localhost:5173';

const test = base.extend({
  // Which build to load: EXTENSION_DIR unless a describe block says
  // otherwise with test.use().
  extensionDir: [EXTENSION_DIR, { option: true }],
  // An extension loads only into a persistent context; '' is a fresh
  // profile folder, removed when the context closes. It needs Playwright's
  // full Chromium (`npx playwright install chromium`), not the headless shell
  // the other suites use. E2E_CHROMIUM_PATH points at another chrome.exe: on
  // one Windows machine the installed one failed to start ("side-by-side
  // configuration is incorrect") and a copy of its folder elsewhere ran.
  context: async ({ extensionDir }, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
      viewport: { width: 1280, height: 900 },
      args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`]
    });
    await use(context);
    await context.close();
  },
  page: async ({ context }, use) => {
    await use(context.pages()[0] || await context.newPage());
  },
  serviceWorker: async ({ context }, use) => {
    const [running] = context.serviceWorkers();
    await use(running || await context.waitForEvent('serviceworker'));
  },
  extensionId: async ({ serviceWorker }, use) => {
    await use(new URL(serviceWorker.url()).host);
  }
});

// Signed in on the website, through its sign-in window (see dashboard.spec.js).
async function signIn(page) {
  await page.goto(`${SITE}/contact/`);
  await page.click('.hud [data-login]');
  await page.fill('#loginEmail', 'reader@example.com');
  await page.fill('#loginPassword', 'hunter22');
  await page.click('#loginSubmit');
  await expect(page.locator('#loginDoneText')).toHaveText('Signed in as reader@example.com.');
}

// The extension's storage, read in its service worker.
const extensionStorage = (serviceWorker, keys) =>
  serviceWorker.evaluate((k) => chrome.storage.local.get(k), keys);

const activeProfile = (store) => store.onextap_profiles.profiles[store.onextap_profiles.activeProfileId];

// A job application form, served from the site's origin, which the extension
// may script (host_permissions).
const FORM_URL = `${SITE}/e2e-apply/`;
const FORM = `<!doctype html><title>Apply</title>
  <form>
    <label for="fn">First name</label><input id="fn" name="first_name">
    <label for="ln">Last name</label><input id="ln" name="last_name">
    <label for="em">Email</label><input id="em" name="email" type="email">
    <label for="cl">Cover letter</label><textarea id="cl" name="cover_letter"></textarea>
  </form>`;

// A form asking for the phone in two parts, and the country apart.
const PHONE_FORM_URL = `${SITE}/e2e-apply-phone/`;
const PHONE_FORM = `<!doctype html><title>Apply</title>
  <form>
    <label for="fn">First name</label><input id="fn" name="first_name">
    <label for="cc">Phone country code</label>
    <select id="cc" name="phone_country_code">
      <option value="">Select…</option>
      <option value="+1">United States (+1)</option>
      <option value="+49">Germany (+49)</option>
      <option value="+91">India (+91)</option>
      <option value="+92">Pakistan (+92)</option>
    </select>
    <label for="ph">Phone number</label><input id="ph" name="phone_number" type="tel">
    <label for="co">Country</label>
    <select id="co" name="country">
      <option value="">Select…</option>
      <option>United States</option>
      <option>Germany</option>
      <option>India</option>
    </select>
    <label for="gd">Gender</label>
    <select id="gd" name="gender">
      <option value="">Select…</option>
      <option>Male</option>
      <option>Female</option>
      <option>Transgender</option>
    </select>
  </form>`;

const FORMS_FORM_URL = `${SITE}/e2e-apply-forms/`;
const FORMS_FORM = `<!doctype html><title>Apply</title>
  <form>
    <label for="fn">First name</label><input id="fn" name="first_name">
    <label for="pp">Passport number</label><input id="pp" name="passport">
    <label for="vn">Visa number</label><input id="vn" name="visa">
  </form>`;

// A template with two versions saved from it on the dashboard, the older first.
const LETTERS = [{
  id: 'cl-1',
  name: 'Formal',
  body: 'Dear team, I build payment systems that stay up.',
  createdAt: '2026-09-01T00:00:00.000Z',
  variants: [
    { id: 'clv-1', company: 'Norwick Labs', role: 'Backend Engineer', jdSnippet: '', body: 'Dear Norwick Labs team, the older letter.', createdAt: '2026-09-02T00:00:00.000Z' },
    { id: 'clv-2', company: 'Kestrel Analytics', role: 'Platform Engineer', jdSnippet: '', body: 'Dear Kestrel Analytics team, the newer letter.', createdAt: '2026-09-03T00:00:00.000Z' }
  ]
}];

test.describe('the extension, loaded', () => {
  test('dashboard saves reach the popup, even after it made its own store, and autofill uses them', async ({ context, page, serviceWorker, extensionId }) => {
    await stubAuth(context);
    await stubApi(context);
    await context.route(FORM_URL, (route) => route.fulfill({ contentType: 'text/html', body: FORM }));
    await signIn(page);

    // The dashboard as the popup opens it: with the extension's ID.
    await page.goto(`${SITE}/dashboard/?extensionId=${extensionId}&view=profiles`);
    const status = page.locator('.savebar-status');
    await page.getByLabel('First name').fill('Ada');
    await page.getByLabel('Last name').fill('Lovelace');
    await page.getByLabel('Email', { exact: true }).fill('ada@example.com');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(status).toHaveText('Saved and synced to the extension');

    let stored = await extensionStorage(serviceWorker, ['onextap_profiles', 'user_profile']);
    expect(activeProfile(stored).autofillData).toMatchObject({ firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' });
    expect(stored.user_profile).toMatchObject({ firstName: 'Ada', email: 'ada@example.com' });

    // The popup opens, and finds a profile.
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/index.html`);
    await expect(popup.getByRole('button', { name: 'Dashboard' })).toBeVisible();

    // This build lists Job alone (the switch in src/applicationTypes.js), so
    // the popup offers no application type: no picker, not even one with a
    // single option. Its labels are Job's.
    await expect(popup.getByRole('combobox')).toHaveCount(0);
    await expect(popup.locator('select')).toHaveCount(0);
    await expect(popup.getByRole('button', { name: 'Cover Letter' })).toBeVisible();

    // An edit after that: before checkpoint 2's fix the worker wrote only
    // user_profile, which the popup no longer reads once its store exists.
    await page.getByLabel('First name').fill('Augusta');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(status).toHaveText('Saved and synced to the extension');
    stored = await extensionStorage(serviceWorker, ['onextap_profiles']);
    expect(Object.keys(stored.onextap_profiles.profiles)).toHaveLength(1);
    expect(activeProfile(stored).autofillData.firstName).toBe('Augusta');

    // Autofill, from the popup, into the page in front: the edit is what fills.
    await popup.reload();
    const form = await context.newPage();
    await form.goto(FORM_URL);
    await form.bringToFront();
    await popup.getByRole('button', { name: 'Autofill Application' }).click();
    await expect(form.locator('#fn')).toHaveValue('Augusta');
    await expect(form.locator('#ln')).toHaveValue('Lovelace');
    await expect(form.locator('#em')).toHaveValue('ada@example.com');

    // The popup's New Profile carries over the picked sections from the profile selected now.
    await popup.bringToFront();
    await popup.getByRole('button', { name: 'Default', exact: true }).click();
    await popup.getByRole('button', { name: 'New Profile' }).click();
    await popup.getByPlaceholder('Profile name').fill('Second');
    await popup.getByRole('group', { name: 'Fields to carry over' }).getByRole('button', { name: 'Links' }).click();
    await popup.getByRole('button', { name: 'Create' }).click();
    await expect.poll(async () => activeProfile(await extensionStorage(serviceWorker, ['onextap_profiles'])).name).toBe('Second');
    const second = activeProfile(await extensionStorage(serviceWorker, ['onextap_profiles'])).autofillData;
    expect(second).toMatchObject({ firstName: 'Augusta', lastName: 'Lovelace', email: 'ada@example.com' });
    expect(second.urls).toBeUndefined();
  });

  // The dial code picked on My Profiles apart from Country is the one
  // autofill uses: in the form's code box, and as the code taken off the
  // number (stripDialCode in public/content.js). Country fills as Country.
  // Pakistan is in the dial list but not the Country list; Transgender is
  // Gender's newest option.
  test('a dial code picked apart from Country fills the code box, and the number without it', async ({ context, page, serviceWorker, extensionId }) => {
    await stubAuth(context);
    await stubApi(context);
    await context.route(PHONE_FORM_URL, (route) => route.fulfill({ contentType: 'text/html', body: PHONE_FORM }));
    await signIn(page);

    await page.goto(`${SITE}/dashboard/?extensionId=${extensionId}&view=profiles`);
    await page.getByLabel('First name').fill('Ada');
    await page.getByLabel('Country', { exact: true }).first().selectOption('Germany');
    await page.getByLabel('Phone country code').selectOption('Pakistan');
    await page.getByLabel('Phone', { exact: true }).fill('+92 300 1234567');
    await page.getByLabel('Gender').selectOption('Transgender');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.savebar-status')).toHaveText('Saved and synced to the extension');

    const stored = await extensionStorage(serviceWorker, ['onextap_profiles', 'user_profile']);
    const phone = { country: 'Germany', countryCode: '+92', phone: '+92 300 1234567', gender: 'Transgender' };
    expect(activeProfile(stored).autofillData).toMatchObject(phone);
    expect(stored.user_profile).toMatchObject(phone);

    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/index.html`);
    await expect(popup.getByRole('button', { name: 'Autofill Application' })).toBeVisible();
    const form = await context.newPage();
    await form.goto(PHONE_FORM_URL);
    await form.bringToFront();
    await popup.getByRole('button', { name: 'Autofill Application' }).click();
    await expect(form.locator('#fn')).toHaveValue('Ada');
    await expect(form.locator('#cc')).toHaveValue('+92');
    await expect(form.locator('#ph')).toHaveValue('300 1234567');
    await expect(form.locator('#co')).toHaveValue('Germany');
    await expect(form.locator('#gd')).toHaveValue('Transgender');
  });

  // Custom forms are Premium's: "Your own form" on My Profiles makes a profile
  // for them (Carry over brings the name along), filled only on the site
  // they name (a second form for another site stays out of it). The server's
  // signed pass decides: the extension stops using the forms when Premium ends,
  // and a pass the server did not sign turns nothing on.
  test('custom forms are Premium: built on My Profiles, filled on their own site only, off when Premium ends, and a pass the server did not sign turns nothing on', async ({ context, page, serviceWorker, extensionId }) => {
    await stubAuth(context);
    await stubApi(context, { premium: true });
    await context.route(FORMS_FORM_URL, (route) => route.fulfill({ contentType: 'text/html', body: FORMS_FORM }));
    await signIn(page);

    await page.goto(`${SITE}/dashboard/?extensionId=${extensionId}&view=profiles`);
    await page.getByLabel('First name').fill('Ada');
    const rows = page.locator('.form-questions .row-inline');
    // The unsaved name is saved on the way to the new profile, then carried over into it.
    await page.getByRole('button', { name: 'Your own form' }).click();
    await expect(page.locator('.switch-profile .switch-name')).toHaveText('Form');
    // It starts blank: Carry over and the form, no profile sections. Only Basic info is carried in.
    await expect(page.getByLabel('First name')).toHaveCount(0);
    const carry = page.getByRole('group', { name: 'Fields to carry over' });
    for (const label of ['Links', 'Address', 'Education', 'Experience', 'Certificates', 'Skills', 'Current job', 'Pay', 'EEO', 'Custom fields']) {
      await carry.getByRole('button', { name: label, exact: true }).click();
    }
    await page.getByRole('button', { name: 'Carry over', exact: true }).click();
    await expect(page.getByLabel('First name')).toHaveValue('Ada');
    await expect(page.getByLabel('Address line 1')).toHaveCount(0);
    // The answer's aria-label is fixed at render ('Question answer'), so the answer is the row's second input.
    await page.getByLabel('Form name').nth(0).fill('Visa portal');
    await page.getByLabel('Site', { exact: true }).nth(0).fill('localhost');
    await page.getByLabel('Question', { exact: true }).nth(0).fill('Passport number');
    await rows.nth(0).locator('input').nth(1).fill('X1234567');
    await page.getByRole('button', { name: 'Add form' }).click();
    await page.getByLabel('Form name').nth(1).fill('Elsewhere');
    await page.getByLabel('Site', { exact: true }).nth(1).fill('example.com');
    await page.getByLabel('Question', { exact: true }).nth(1).fill('Visa number');
    await rows.nth(1).locator('input').nth(1).fill('V-999');

    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.savebar-status')).toHaveText('Saved and synced to the extension');
    const stored = await extensionStorage(serviceWorker, ['onextap_profiles']);
    expect(activeProfile(stored).name).toBe('Form');
    expect(activeProfile(stored).autofillData.customForms).toHaveLength(2);
    // Only the forms and what was carried in: none of the editor's defaults.
    expect(activeProfile(stored).autofillData).toMatchObject({ formProfile: true, firstName: 'Ada' });
    for (const key of ['address', 'urls', 'education', 'currentJob', 'race']) expect(activeProfile(stored).autofillData[key]).toBeUndefined();
    await expect.poll(async () => typeof (await extensionStorage(serviceWorker, ['onextap_forms_pass'])).onextap_forms_pass).toBe('string');

    // Premium: the form for this site fills; the other site's form does not.
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/index.html`);
    const form = await context.newPage();
    await form.goto(FORMS_FORM_URL);
    await form.bringToFront();
    await popup.getByRole('button', { name: 'Autofill Application' }).click();
    await expect(form.locator('#fn')).toHaveValue('Ada');
    await expect(form.locator('#pp')).toHaveValue('X1234567');
    await expect(form.locator('#vn')).toHaveValue('');
    await expect(popup.getByText('Custom forms are paused')).toHaveCount(0);

    // Premium ends: the page says so, keeps the forms, and takes the pass back.
    await stubApi(context, { premium: false });
    await page.reload();
    await expect(page.getByRole('button', { name: 'Unlock forms with Premium' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add form' })).toHaveCount(0);
    await expect(page.locator('.ws-toolbar-form .tag')).toHaveText('Premium');
    await expect(page.getByText('Your 2 saved forms are kept here. Premium turns them back on.')).toBeVisible();
    await expect.poll(async () => (await extensionStorage(serviceWorker, ['onextap_forms_pass'])).onextap_forms_pass).toBeUndefined();

    await popup.reload();
    const again = await context.newPage();
    await again.goto(FORMS_FORM_URL);
    await again.bringToFront();
    await popup.getByRole('button', { name: 'Autofill Application' }).click();
    await expect(again.locator('#fn')).toHaveValue('Ada');
    await expect(again.locator('#pp')).toHaveValue('');

    // A pass the server did not sign: well-formed, far-future expiry, bad signature. Nothing turns on.
    await serviceWorker.evaluate(() => chrome.storage.local.set({ onextap_forms_pass: btoa(JSON.stringify({ use: 'custom-forms', exp: 4102444800000 })).replace(/=+$/, '') + '.AAAA' }));
    await popup.reload();
    await expect(popup.getByText('Custom forms are paused. Open the Dashboard to turn them back on.')).toBeVisible();
    const forged = await context.newPage();
    await forged.goto(FORMS_FORM_URL);
    await forged.bringToFront();
    await popup.getByRole('button', { name: 'Autofill Application' }).click();
    await expect(forged.locator('#fn')).toHaveValue('Ada');
    await expect(forged.locator('#pp')).toHaveValue('');
  });

  // The popup's Cover tab only reads (completion plan D6): templates and their
  // saved versions as the dashboard synced them, Open and Fill. Writing,
  // personalising and credits are the dashboard's; even a session left in the
  // extension's storage (the popup has no sign-in, D5) brings none of it back.
  test('the popup\'s Cover tab is read-only: templates, saved versions newest first, Open, Copy and Fill', async ({ context, page, serviceWorker, extensionId }) => {
    await stubAuth(context);
    const api = await stubApi(context, { credits: 1 });
    await stubDashboard(context);
    await context.route(FORM_URL, (route) => route.fulfill({ contentType: 'text/html', body: FORM }));
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/index.html`);

    // A profile with a template and two saved versions, filed by the worker's
    // own sync handler, as the dashboard sends it: from a page on the site.
    // First, the popup's first-run setup has to finish: it writes an empty
    // store from what it read before, which would undo a profile filed
    // meanwhile.
    await expect(popup.getByRole('button', { name: 'Open Dashboard' })).toBeVisible();
    await page.goto(`${SITE}/contact/`);
    const synced = await page.evaluate(([id, payload]) => new Promise((resolve) =>
      chrome.runtime.sendMessage(id, { type: 'ONEXTAP_SYNC_DATA', payload }, resolve)),
    [extensionId, { firstName: 'Ada', email: 'ada@example.com', coverLetters: LETTERS }]);
    expect(synced).toEqual({ success: true });
    await serviceWorker.evaluate(([key, session]) => chrome.storage.local.set({ [key]: JSON.stringify(session) }),
      [supabaseStorageKey(EXTENSION_ENV.VITE_SUPABASE_URL), sessionFor('reader@example.com')]);
    await popup.reload();
    await popup.getByRole('button', { name: 'Cover Letter' }).click();

    // The template, read-only.
    await expect(popup.getByText('Formal', { exact: true })).toBeVisible();
    await expect(popup.getByText('2 saved versions')).toBeVisible();

    // The saved versions, newest first, each with Open and Fill.
    const rows = popup.locator('p:text-is("Saved versions") + div > div');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Kestrel Analytics · Platform Engineer');
    await expect(rows.nth(1)).toContainText('Norwick Labs · Backend Engineer');
    await expect(popup.getByRole('button', { name: 'Open', exact: true })).toHaveCount(2);
    await expect(popup.getByRole('button', { name: 'Fill', exact: true })).toHaveCount(2);

    // Nothing to write with: no upload, add, edit or delete, no AI.
    for (const name of ['Upload file', 'Paste manually', 'Add template', 'Delete', 'Save version', 'Retry', /^Personalize/]) {
      await expect(popup.getByRole('button', { name })).toHaveCount(0);
    }
    await expect(popup.getByText('Upload file')).toHaveCount(0);
    await expect(popup.getByRole('textbox')).toHaveCount(0);
    await expect(popup.getByText(/credit/i)).toHaveCount(0);

    // Open: the whole text, read-only, with Copy and Fill.
    await rows.nth(1).getByRole('button', { name: 'Open', exact: true }).click();
    const text = popup.getByRole('textbox', { name: 'Saved version' });
    await expect(text).toHaveValue('Dear Norwick Labs team, the older letter.');
    await expect(text).not.toBeEditable();
    await expect(popup.getByRole('button', { name: 'Copy' })).toBeVisible();
    const form = await context.newPage();
    await form.goto(FORM_URL);
    await form.bringToFront();
    await popup.getByRole('button', { name: 'Fill', exact: true }).click();
    await expect(form.locator('#cl')).toHaveValue('Dear Norwick Labs team, the older letter.');
    await popup.getByRole('button', { name: 'All saved versions' }).click();
    await expect(rows).toHaveCount(2);

    // The rest is on the dashboard: its Cover Letter workspace, told which
    // extension to sync back to. Read from the tab as the extension creates
    // it, not from the page that ends up in it: the stand-in dashboard only
    // answers when Playwright catches the new tab's first request, and a tab
    // the extension opens can send it first. The real dashboard then loads,
    // finds no sign-in on the website (only the extension has one here) and
    // sends the tab to `/`, which says nothing about what the popup opened.
    await serviceWorker.evaluate(() => {
      globalThis.e2eOpenedTabs = [];
      chrome.tabs.onCreated.addListener((tab) => globalThis.e2eOpenedTabs.push(tab.pendingUrl || tab.url));
    });
    await popup.getByRole('button', { name: 'Manage templates on the dashboard' }).click();
    const openedTabs = () => serviceWorker.evaluate(() => globalThis.e2eOpenedTabs);
    await expect.poll(openedTabs).toHaveLength(1);
    const opened = new URL((await openedTabs())[0]);
    expect(opened.origin).toBe(SITE);
    expect(opened.pathname).toBe('/dashboard/');
    expect(opened.searchParams.get('view')).toBe('cover');
    expect(opened.searchParams.get('extensionId')).toBe(extensionId);

    // And nothing asked the API for a balance, a charge or a generation.
    expect(api.calls.filter((c) => /^\/api\/(credits|answer-vault|me|verify-premium)/.test(c.path))).toEqual([]);
  });

  test('signed out, the popup sends cover letters to the dashboard, and versions saved there come back to fill', async ({ context, page, serviceWorker, extensionId }) => {
    await stubAuth(context);
    const api = await stubApi(context, { credits: 2 });
    await context.route(FORM_URL, (route) => route.fulfill({ contentType: 'text/html', body: FORM }));
    await signIn(page);

    // A profile from the dashboard, so the popup has its tabs.
    await page.goto(`${SITE}/dashboard/?extensionId=${extensionId}&view=profiles`);
    await page.getByLabel('First name').fill('Ada');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.savebar-status')).toHaveText('Saved and synced to the extension');

    // Signed in on the website, the popup is still signed out: no AI in it.
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/index.html`);
    await popup.getByRole('button', { name: 'Cover Letter' }).click();
    await expect(popup.getByText('No cover letter templates yet. Add one on the dashboard.')).toBeVisible();
    await expect(popup.getByText('Templates are edited, and letters personalised, on the dashboard. Versions you save there appear here, ready to fill.')).toBeVisible();
    await expect(popup.getByRole('button', { name: /^Personalize/ })).toHaveCount(0);

    // Its button opens the dashboard's Cover Letter workspace, with the
    // extension's ID, so what is saved there syncs back.
    const [dashboard] = await Promise.all([
      context.waitForEvent('page'),
      popup.getByRole('button', { name: 'Manage templates on the dashboard' }).click()
    ]);
    await dashboard.waitForURL(/\/dashboard\/.*#\/cover-letter$/);
    expect(new URL(dashboard.url()).searchParams.get('extensionId')).toBe(extensionId);

    await dashboard.getByRole('button', { name: 'Add a template' }).click();
    await dashboard.getByPlaceholder('Template name (e.g. Formal)').fill('Formal');
    await dashboard.getByRole('button', { name: 'Create', exact: true }).click();
    await dashboard.getByPlaceholder('Paste your base cover letter…').fill('Dear team, I build payment systems that stay up.');
    await dashboard.getByPlaceholder('Company or organisation').fill('Norwick Labs');
    await dashboard.getByPlaceholder('Paste the job description — the letter is rewritten around what it asks for.')
      .fill('Senior Backend Engineer at Norwick Labs. Requirements: Python, PostgreSQL, Docker.');
    await dashboard.getByRole('button', { name: 'Personalise for this job' }).click();
    await expect(dashboard.getByRole('textbox', { name: 'Personalised version' })).toHaveValue('Dear Norwick Labs team, letter number 1.');
    expect(api.state.credits).toBe(1);
    await dashboard.getByRole('button', { name: 'Save version' }).click();
    await expect.poll(async () => {
      const stored = await extensionStorage(serviceWorker, ['onextap_profiles']);
      return activeProfile(stored).coverLetters?.[0]?.variants?.length || 0;
    }).toBe(1);

    // Back in the popup: the version, ready to fill the page in front.
    await popup.reload();
    await popup.getByRole('button', { name: 'Cover Letter' }).click();
    await expect(popup.getByText('Saved versions')).toBeVisible();
    await expect(popup.getByText('Norwick Labs', { exact: true })).toBeVisible();
    const form = await context.newPage();
    await form.goto(FORM_URL);
    await form.bringToFront();
    await popup.getByRole('button', { name: 'Fill', exact: true }).click();
    await expect(form.locator('#cl')).toHaveValue('Dear Norwick Labs team, letter number 1.');
  });

  // Deleting the account clears the extension too (completion plan D10), once
  // DELETE /api/account has succeeded: ONEXTAP_WIPE_LOCAL, which this build
  // reports as `wipe-local`.
  test('deleting the account clears the extension: every key Onextap keeps there, and nothing else', async ({ context, page, serviceWorker, extensionId }) => {
    await stubAuth(context);
    const api = await stubApi(context);
    await signIn(page);

    // A profile synced from the dashboard, and the rest of what the extension
    // can hold: resumes, a setting, a session. And one key that isn't ours.
    await page.goto(`${SITE}/dashboard/?extensionId=${extensionId}&view=profiles`);
    await page.getByLabel('First name').fill('Ada');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.savebar-status')).toHaveText('Saved and synced to the extension');
    await serviceWorker.evaluate((items) => chrome.storage.local.set(items), {
      onextap_resumes: { resumes: {}, activeResumeId: null },
      onextap_application_type: 'job',
      [supabaseStorageKey(EXTENSION_ENV.VITE_SUPABASE_URL)]: JSON.stringify(sessionFor('reader@example.com')),
      not_onextaps: 'stays'
    });
    expect(Object.keys(await extensionStorage(serviceWorker, null)).sort()).toEqual([
      'not_onextaps', 'onextap_application_type', 'onextap_profiles', 'onextap_resumes',
      'sb-e2e-auth-token', 'user_profile'
    ]);

    // The dialog says what happens to this extension's copy: it goes too.
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('menuitem', { name: 'Delete account' }).click();
    const dialog = page.locator('#delete-dialog');
    await expect(dialog.getByText('The Onextap extension in this browser is cleared too.')).toBeVisible();
    await expect(dialog.locator('[data-extension-copy]:visible')).toHaveCount(1);
    await dialog.getByRole('textbox').fill('DELETE');
    await dialog.getByRole('button', { name: 'Delete account' }).click();

    // The account first, then the extension, then home (through the sign-out
    // handler, main.js's onSignedOut). Polled rather than awaited as one
    // navigation, so it holds however the page gets there.
    await expect(page).toHaveURL(`${SITE}/`);
    expect(api.calls.filter((c) => c.method === 'DELETE' && c.path === '/api/account')).toHaveLength(1);
    expect(await extensionStorage(serviceWorker, null)).toEqual({ not_onextaps: 'stays' });

    // The popup is back to its welcome.
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/index.html`);
    await expect(popup.getByRole('button', { name: 'Open Dashboard' })).toBeVisible();
  });

  test('a deletion the server refuses leaves the extension alone', async ({ context, page, serviceWorker, extensionId }) => {
    await stubAuth(context);
    await stubApi(context, { deleteAccount: 'fail' });
    await signIn(page);
    await page.goto(`${SITE}/dashboard/?extensionId=${extensionId}&view=profiles`);
    await page.getByLabel('First name').fill('Ada');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.savebar-status')).toHaveText('Saved and synced to the extension');

    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('menuitem', { name: 'Delete account' }).click();
    const dialog = page.locator('#delete-dialog');
    await dialog.getByRole('textbox').fill('DELETE');
    await dialog.getByRole('button', { name: 'Delete account' }).click();

    await expect(page.getByText('Could not delete your account. Try again in a moment, or contact us.')).toBeVisible();
    const stored = await extensionStorage(serviceWorker, ['onextap_profiles', 'user_profile']);
    expect(activeProfile(stored).autofillData.firstName).toBe('Ada');
    expect(stored.user_profile.firstName).toBe('Ada');
  });

  test('a wipe the extension does not confirm is told to the user, and the deletion still completes', async ({ context, page, serviceWorker, extensionId }) => {
    await stubAuth(context);
    const api = await stubApi(context);
    await signIn(page);
    await page.goto(`${SITE}/dashboard/?extensionId=${extensionId}&view=profiles`);
    await page.getByLabel('First name').fill('Ada');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.savebar-status')).toHaveText('Saved and synced to the extension');

    // The extension answers the wipe with a failure (its storage refused it,
    // say), stood in for on the page's end of the channel; everything else,
    // the handshake included, still reaches the real extension.
    const patched = await page.evaluate(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      const failWipe = (...args) => {
        const msg = typeof args[0] === 'string' ? args[1] : args[0];
        const callback = args.find((a) => typeof a === 'function');
        if ((msg?.type || msg?.action) === 'ONEXTAP_WIPE_LOCAL') return callback({ success: false, error: 'storage refused' });
        return send(...args);
      };
      Object.defineProperty(chrome.runtime, 'sendMessage', { value: failWipe, configurable: true, writable: true });
      return chrome.runtime.sendMessage === failWipe;
    });
    expect(patched).toBe(true);

    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('menuitem', { name: 'Delete account' }).click();
    const dialog = page.locator('#delete-dialog');
    await expect(dialog.getByText('The Onextap extension in this browser is cleared too.')).toBeVisible();
    await dialog.getByRole('textbox').fill('DELETE');
    await dialog.getByRole('button', { name: 'Delete account' }).click();

    // Said in words while the page is still here; then home, once the toast
    // has had its time.
    await expect(page.getByText('Your account is deleted, but the Onextap extension couldn’t clear its copy. Remove the extension to clear it.')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/dashboard/');
    expect(api.calls.filter((c) => c.method === 'DELETE' && c.path === '/api/account')).toHaveLength(1);
    await page.waitForURL(`${SITE}/`, { timeout: 15000 });

    // The copy is still there, as the user was told.
    const stored = await extensionStorage(serviceWorker, ['onextap_profiles', 'user_profile']);
    expect(stored.user_profile.firstName).toBe('Ada');
  });
});

// The switch turned on (completion plan B6-1): the copy built with every
// application type listed (ONEXTAP_E2E_APPLICATION_TYPES=all), so turning
// College, Scholarship and Internship on is uncommenting their ids, already
// tested. The popup's choice is its own, under APPLICATION_TYPE_KEY in the
// extension's storage; the website dashboard keeps a separate one.
test.describe('the extension, with every application type listed', () => {
  test.use({ extensionDir: EXTENSION_ALL_TYPES_DIR });

  const job = ALL_APPLICATION_TYPES.find((t) => t.id === 'job');
  const college = ALL_APPLICATION_TYPES.find((t) => t.id === 'college');
  const tabNames = (type) => ['Autofill', 'Saved Answers', type.coverLetterLabel];

  test('the popup offers the four types; College relabels it, is stored, and is still chosen when the popup reopens', async ({ context, page, serviceWorker, extensionId }) => {
    await stubAuth(context);
    await stubApi(context);
    const popupUrl = `chrome-extension://${extensionId}/index.html`;
    let popup = await context.newPage();
    await popup.goto(popupUrl);

    // A profile, so the popup has its header and tabs, filed by the worker's
    // own sync handler from a page on the site. First-run setup finishes
    // first (see the Cover tab test above).
    await expect(popup.getByRole('button', { name: 'Open Dashboard' })).toBeVisible();
    await page.goto(`${SITE}/contact/`);
    const synced = await page.evaluate(([id, payload]) => new Promise((resolve) =>
      chrome.runtime.sendMessage(id, { type: 'ONEXTAP_SYNC_DATA', payload }, resolve)),
    [extensionId, { firstName: 'Ada', email: 'ada@example.com' }]);
    expect(synced).toEqual({ success: true });
    await popup.reload();

    // The picker, with the four types in the catalog's order, on Job.
    const picker = popup.getByRole('combobox', { name: 'Application type' });
    await expect(picker).toHaveValue('job');
    await expect(picker.locator('option')).toHaveText(ALL_APPLICATION_TYPES.map((t) => t.label));
    await expect(popup.locator('select')).toHaveCount(1);
    for (const name of tabNames(job)) {
      await expect(popup.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await expect(popup.getByRole('button', { name: `Open ${job.vaultLabel}` })).toBeVisible();
    await expect(popup.getByRole('button', { name: 'Find matching jobs' })).toBeVisible();

    // College: the popup takes its labels, and drops the job matches College
    // turns off (features.jobMatches).
    await picker.selectOption('college');
    for (const name of tabNames(college)) {
      await expect(popup.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await expect(popup.getByRole('button', { name: job.coverLetterLabel, exact: true })).toHaveCount(0);
    await expect(popup.getByRole('button', { name: `Open ${college.vaultLabel}` })).toBeVisible();
    await expect(popup.getByRole('button', { name: 'Find matching jobs' })).toHaveCount(0);
    await popup.getByRole('button', { name: college.coverLetterLabel, exact: true }).click();
    await expect(popup.getByText(`No ${college.coverLetterLabel.toLowerCase()} templates yet. Add one on the dashboard.`)).toBeVisible();

    // Stored in the extension, under the key src/localKeys.js names.
    expect(await extensionStorage(serviceWorker, [APPLICATION_TYPE_KEY])).toEqual({ [APPLICATION_TYPE_KEY]: 'college' });

    // Closed and opened again: still College.
    await popup.close();
    popup = await context.newPage();
    await popup.goto(popupUrl);
    await expect(popup.getByRole('combobox', { name: 'Application type' })).toHaveValue('college');
    await expect(popup.getByRole('button', { name: college.coverLetterLabel, exact: true })).toBeVisible();
    await expect(popup.getByRole('button', { name: job.coverLetterLabel, exact: true })).toHaveCount(0);
  });
});
