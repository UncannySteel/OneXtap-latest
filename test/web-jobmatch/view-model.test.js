import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  experienceLabel, matchTone, placeOf, collapseRoles, placesOf, placesSummary, relatedCounts, defaultCountries,
  phoneCountry, profileCountry, resumeCountries, savedFilters,
} from '../../web/dashboard/js/jobmatch/view-model.js';
import { DEFAULT_PROFILE } from '../../src/profileDefaults.js';

const job = (id, title, roles, extra = {}) => ({
  id, ats: 'greenhouse', slug: 'a', externalId: id, company: 'Acme', title, url: `https://x/${id}`, loc: null,
  countries: [], remote: 'unknown', posted: null, level: null, roles, groups: [], req: ['selenium'], pref: [],
  minYears: null, degree: null, hash: 'h', ...extra,
});

test('experienceLabel', () => {
  assert.equal(experienceLabel(4.5, 'mid', true), '4.5 yrs · Mid-level (detected)');
  assert.equal(experienceLabel(1, 'senior', false), '1 yr · Senior');
  assert.equal(experienceLabel(NaN, null, false), 'Years unknown · Level unknown');
});

test('matchTone', () => {
  assert.deepEqual([64, 65, 79, 80].map(matchTone), [undefined, 'olive', 'olive', 'ink']);
});

test('placeOf', () => {
  assert.equal(placeOf({ loc: ' Manila ', remote: 'onsite' }), 'Manila');
  assert.equal(placeOf({ loc: '  ', remote: 'remote' }), 'Remote');
  assert.equal(placeOf({ loc: null, remote: 'onsite' }), 'Location not stated');
});

test('collapseRoles keeps the first match per company + title, in first-seen order', () => {
  const a = { job: job('1', 'QA Engineer', []), result: { score: 90 } };
  const b = { job: job('2', 'Dev', []), result: { score: 80 } };
  const c = { job: job('3', 'QA  engineer', [], { company: 'acme ' }), result: { score: 70 } };
  const cards = collapseRoles([a, b, c]);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].job, a.job);
  assert.equal(cards[0].result, a.result);
  assert.deepEqual(cards[0].jobs, [a.job, c.job]);
  assert.equal(cards[1].job, b.job);
});

test('placesOf and placesSummary', () => {
  const jobs = [job('1', 'T', [], { loc: 'Manila' }), job('2', 'T', [], { loc: 'Manila' }), job('3', 'T', [], { loc: 'Cebu' })];
  const card = { job: jobs[0], jobs };
  assert.deepEqual(placesOf(card), [{ place: 'Manila', url: 'https://x/1' }, { place: 'Cebu', url: 'https://x/3' }]);
  assert.equal(placesSummary(card), 'Manila + 1 more');
  assert.equal(placesSummary({ jobs: [jobs[2]] }), 'Cebu');
});

test('relatedCounts counts cards, not jobs', () => {
  const jobs = [
    job('1', 'Backend Engineer', ['backend']),
    job('2', 'Backend Engineer', ['backend'], { company: 'ACME' }), // same card as 1
    job('3', 'Backend Dev', ['backend'], { company: 'Zed' }),
    job('4', 'Manual Tester', ['qa_manual']),
  ];
  const candidate = { skills: ['selenium'], years: 5, level: 'senior' };
  const prefs = { countries: [], remoteOk: false, remoteOnly: false, postedWithinDays: null, minScore: 50 };
  const role = (id, label, tier) => ({ id, label, group: 'g', tier, filter: { positive: [id], negative: [] } });
  const counts = relatedCounts(jobs, candidate, prefs, [role('backend', 'Backend Engineer', 'adjacent'), role('qa_manual', 'Manual QA', 'secondary')]);
  assert.deepEqual([...counts], [['backend', 2], ['qa_manual', 1]]);
});

test('defaultCountries', () => {
  assert.deepEqual(defaultCountries('GB', 'en-IN'), ['GB']);
  assert.deepEqual(defaultCountries(null, 'en-IN'), ['IN']);
  // English browsers say en or en-US everywhere, so the language never picks the US; a profile still can.
  assert.deepEqual(defaultCountries(null, 'en'), []);
  assert.deepEqual(defaultCountries(null, 'en-US'), []);
  assert.deepEqual(defaultCountries('US', 'en-IN'), ['US']);
  assert.deepEqual(defaultCountries(null, 'not a tag!!'), []);
  assert.deepEqual(defaultCountries('gb', 'en-IN'), ['IN']);
});

test('phoneCountry reads the calling code of the first international number', () => {
  const table = [
    ['Sam\nPune, India | sam@example.com | +91 90000 00002', 'IN'],
    ['+1 (510) 555-0147', 'US'],
    ['(+44) 20 7946 0000', 'GB'],
    ['0049 30 1234567', 'DE'],
    ['Marketing Manager, Acme London\n+91 98765 43210', 'IN'],
    ['+91 90000 00002\n2014 - 2018', 'IN'],
    ['Grew revenue +40 percent, +2,000,000 in sales', null],
    ['Phone (555) 010-0003, Toronto, Canada', null],
    ['Postcode 00144 Rome', null],
    ['', null],
  ];
  for (const [text, want] of table) assert.equal(phoneCountry(text), want, text);
  assert.equal(phoneCountry(undefined), null);
});

test('resumeCountries: the profile once edited, else the phone code, else anywhere', () => {
  const cv = 'Sam\nLondon, UK | +91 90000 00002';
  const profile = (autofillData) => ({ name: 'Default', autofillData });
  assert.deepEqual(resumeCountries(profile({ firstName: 'Sam', country: 'United States', address: { country: 'Canada' } }), cv), ['CA']);
  // "United States" with nothing typed beside it is the editor's default, name or not: the phone decides.
  assert.deepEqual(resumeCountries(profile({ email: 'sam@example.com', country: 'United States' }), cv), ['IN']);
  assert.deepEqual(resumeCountries(profile({ email: 'sam@example.com', country: 'United States' }), 'Sam, (555) 010-0003'), []);
  // Never edited (no name or email): its country is the editor's default, so the phone decides.
  assert.deepEqual(resumeCountries(profile({ country: 'United States', address: { country: 'United States' } }), cv), ['IN']);
  assert.deepEqual(resumeCountries(profile({ firstName: 'Sam' }), cv), ['IN']);
  assert.deepEqual(resumeCountries(null, cv), ['IN']);
  // No profile country and no international number: anywhere, whatever places the text names.
  assert.deepEqual(resumeCountries(profile({}), 'Sam\nMarketing Manager, Acme London, UK\n(555) 010-0003'), []);
  assert.deepEqual(resumeCountries(undefined, undefined), []);
});

test('profileCountry: a filled-in profile only, and the default "United States" only when something typed agrees', () => {
  const us = { country: 'United States', countryCode: '+1' };
  const at = (address, rest = {}) => ({ firstName: 'Sam', ...us, ...rest, address: { country: 'United States', city: '', state: '', postalCode: '', ...address } });
  const table = [
    [structuredClone(DEFAULT_PROFILE), null],
    [{ ...DEFAULT_PROFILE, firstName: 'Sam', email: 'sam@example.com' }, null],
    [at({}, { phone: '98765 43210' }), null],
    [at({ city: 'Austin', state: 'TX' }), 'US'],
    [at({ city: 'Fort Wayne', state: 'IN', postalCode: '46802' }), 'US'],
    [at({ city: 'Pune' }), 'IN'],
    [at({}, { phone: '98765 43210', countryCode: '+91' }), 'IN'],
    [at({}, { phone: '+1 510 555 0147' }), 'US'],
    [at({ country: 'India' }), 'IN'],
    [{ ...at({ country: 'India' }), firstName: ' ' }, null],
    [{ autofillData: at({ country: 'Canada' }) }, 'CA'],
    [{ firstName: 'Sam', ...us, address: null }, null],
    [null, null], [undefined, null], ['x', null], [{}, null],
  ];
  for (const [profile, want] of table) assert.equal(profileCountry(profile), want, JSON.stringify(profile));
});

test('savedFilters: a saved choice comes back, anything else is its default', () => {
  const fresh = { minScore: 50, countries: null, remoteOnly: false, remoteOk: false, postedWithinDays: null };
  for (const junk of [null, undefined, 'x', 7, [], {}, { minScore: '80', countries: 'IN', remoteOnly: 1, remoteOk: 'yes', postedWithinDays: 9 }, { minScore: 10 }, { minScore: 101 }]) {
    assert.deepEqual(savedFilters(junk), fresh, JSON.stringify(junk));
  }
  const chosen = { minScore: 75, countries: ['IN', 'GB'], remoteOnly: true, remoteOk: true, postedWithinDays: 7 };
  assert.deepEqual(savedFilters(JSON.parse(JSON.stringify(chosen))), chosen);
  assert.deepEqual(savedFilters({ countries: [] }).countries, []);   // "anywhere", chosen
  assert.deepEqual(savedFilters({ countries: ['IN', 'IN', 'india', 5, null] }).countries, ['IN']);
});
