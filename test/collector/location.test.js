import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLocationConfig, normalizeWorkplace, parseLocation } from '../../collector/location.js';

const config = loadLocationConfig();

function check(input, countries, remote_type) {
  const got = parseLocation(typeof input === 'string' ? { text: input } : input, config);
  assert.deepEqual(got, { countries, remote_type }, JSON.stringify(input));
}

test('named places resolve to their country', () => {
  const cases = [
    ['San Francisco, CA • New York, NY • United States', ['US'], 'onsite'],
    ['London, England', ['GB'], 'onsite'],
    ['Bengaluru, India', ['IN'], 'onsite'],
    ['São Paulo, Brazil', ['BR'], 'onsite'],
    ['Tel Aviv, Israel', ['IL'], 'onsite'],
    ['Seoul, South Korea', ['KR'], 'onsite'],
    ['Singapore', ['SG'], 'onsite'],
    ['New York, NY; San Francisco, CA', ['US'], 'onsite'],
    ['Gurugram, Haryana', ['IN'], 'onsite'],
    ['Mumbai, Maharashtra, India', ['IN'], 'onsite'],
    ['Amsterdam, The Netherlands', ['NL'], 'onsite'],
    ['Dublin', ['IE'], 'onsite'],
    ['Sydney, NSW', ['AU'], 'onsite'],
    ['Melbourne, VIC, Australia', ['AU'], 'onsite'],
    ['Paris, France / London, UK', ['FR', 'GB'], 'onsite'],
    ['Zürich, Switzerland', ['CH'], 'onsite'],
    ['Pune, MH', ['IN'], 'onsite'],
    ['Washington, DC', ['US'], 'onsite'],
    ['Boston MA', ['US'], 'onsite'],
    ['Istanbul, Türkiye', ['TR'], 'onsite'],
    ['Seoul, Korea', ['KR'], 'onsite'],
    ['Dubai, UAE', ['AE'], 'onsite'],
    ['Berlin, Deutschland', ['DE'], 'onsite'],
    ['Abidjan, Ivory Coast', ['CI'], 'onsite'],
  ];
  for (const [text, countries, type] of cases) check(text, countries, type);
});

test('ambiguous names are settled by context', () => {
  check('Toronto, ON', ['CA'], 'onsite');
  check('London, ON', ['CA'], 'onsite');
  check('London', ['GB'], 'onsite');
  check('Atlanta, Georgia', ['US'], 'onsite');
  check('Tbilisi, Georgia', ['GE'], 'onsite');
  check('Georgia', ['GE'], 'onsite');
  check('Georgia, USA', ['US'], 'onsite');
  check('Dublin, CA', ['US'], 'onsite');
  check('Toronto, CA', ['CA'], 'onsite');
  check('San Francisco, California, CA', ['US'], 'onsite');
  check('Perth, WA', ['AU'], 'onsite');
  check('Perth', ['AU'], 'onsite');
  check('Victoria', ['CA'], 'onsite');
  check('Melbourne, Victoria', ['AU'], 'onsite');
  check('Victoria, Australia', ['AU'], 'onsite');
  check('Denver, CO', ['US'], 'onsite');
});

test('remote and hybrid in the location text', () => {
  check('Remote - US', ['US'], 'remote');
  check('Remote US', ['US'], 'remote');
  check('US Remote', ['US'], 'remote');
  check('Remote (Canada)', ['CA'], 'remote');
  check('Remote', [], 'remote');
  check('Anywhere', [], 'remote');
  check('Remote, Europe', [], 'remote');
  check('Work from home - India', ['IN'], 'remote');
  check('US or Canada (Remote)', ['CA', 'US'], 'remote');
  check('Hybrid - Berlin', ['DE'], 'hybrid');
  check('Hybrid Berlin', ['DE'], 'hybrid');
  check('Remote / Hybrid - London', ['GB'], 'remote');
});

test('broad regions and noise name no country', () => {
  check('EMEA', [], 'unknown');
  check('Europe', [], 'unknown');
  check('North America', [], 'unknown');
  check('Worldwide', [], 'unknown');
  check('APAC', [], 'unknown');
  check('TBD', [], 'unknown');
  check('', [], 'unknown');
});

test('lowercase short words never match', () => {
  check('in office', [], 'unknown');
  check('to us in', [], 'unknown');
  check('Austin, to', ['US'], 'onsite');
  check('in', [], 'unknown');
  check('us', [], 'unknown');
  check('Remote in the US', ['US'], 'remote');
});

test('countryHints are validated and merged', () => {
  check({ text: '', countryHints: ['gb', 'XX'] }, ['GB'], 'onsite');
  check({ text: 'Paris', countryHints: ['de', 'FR', ' us '] }, ['DE', 'FR', 'US'], 'onsite');
  check({ text: '', countryHints: ['x', 5, null, {}, 'USA'] }, [], 'unknown');
});

test('workplace and title decide remote_type', () => {
  check({ text: 'Remote - US', workplace: 'hybrid' }, ['US'], 'hybrid');
  check({ text: 'Remote - US', workplace: 'On-site' }, ['US'], 'onsite');
  check({ text: 'Remote - US', workplace: 'unspecified' }, ['US'], 'remote');
  check({ text: 'Berlin', workplace: 'remote' }, ['DE'], 'remote');
  check({ title: 'Senior SDET (Remote)', text: 'United States' }, ['US'], 'remote');
  check({ title: 'Engineer - Remote', text: 'Canada' }, ['CA'], 'remote');
  check({ title: 'Remote | Engineer', text: 'Canada' }, ['CA'], 'remote');
  check({ title: 'Engineer, Remote', text: 'Canada' }, ['CA'], 'remote');
  check({ title: 'Engineer [Remote]', text: '' }, [], 'remote');
  check({ title: 'Engineer (Hybrid)', text: 'Denver, CO' }, ['US'], 'hybrid');
  check({ title: 'Engineer (Hybrid)', text: 'Remote' }, [], 'remote');
  check({ title: 'Remote Sensing Scientist', text: 'Denver, CO' }, ['US'], 'onsite');
  check({ title: 'Remote-first Engineer', text: 'Denver, CO' }, ['US'], 'onsite');
  check({ title: 'Remote Sensing Scientist', text: '' }, [], 'unknown');
});

test('never throws on odd input', () => {
  const odd = [undefined, null, 123, {}, [], true, Symbol.iterator.toString()];
  for (const v of odd) {
    assert.deepEqual(parseLocation(v, config), { countries: [], remote_type: 'unknown' });
    const got = parseLocation({ text: v, title: v, countryHints: v, workplace: v }, config);
    assert.deepEqual(got.countries, []);
    assert.equal(got.remote_type, 'unknown');
  }
  check({ text: ['Remote'], countryHints: 'US' }, [], 'unknown');
  check({ text: 'x'.repeat(100000) }, [], 'unknown');
  check({ text: '(((((,,,,,---- - - •;;|||///' }, [], 'unknown');
});

test('normalizeWorkplace', () => {
  for (const v of ['remote', 'Remote', 'REMOTE', ' remote ']) assert.equal(normalizeWorkplace(v), 'remote', v);
  for (const v of ['hybrid', 'Hybrid']) assert.equal(normalizeWorkplace(v), 'hybrid', v);
  for (const v of ['onsite', 'on-site', 'OnSite', 'on site', 'On-Site', 'in-office', 'In Office', 'office']) {
    assert.equal(normalizeWorkplace(v), 'onsite', v);
  }
  for (const v of ['unspecified', '', '  ', null, undefined, 5, {}, 'fully remote', 'somewhere']) {
    assert.equal(normalizeWorkplace(v), null, String(v));
  }
});

test('loadLocationConfig caches per path and rejects malformed files', () => {
  assert.equal(loadLocationConfig(), config);
  const dir = mkdtempSync(join(tmpdir(), 'loc-'));
  const bad = (name, body) => {
    const p = join(dir, name);
    writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body));
    return p;
  };
  const good = JSON.parse(readFileSync(new URL('../../matching/config/locations.json', import.meta.url), 'utf8'));

  assert.throws(() => loadLocationConfig(join(dir, 'missing.json')), /Cannot load location config/);
  assert.throws(() => loadLocationConfig(bad('junk.json', '{nope')), /Cannot load location config/);
  assert.throws(() => loadLocationConfig(bad('arr.json', [])), /Invalid location config/);
  assert.throws(() => loadLocationConfig(bad('nover.json', { ...good, version: '1' })), /version/);
  assert.throws(() => loadLocationConfig(bad('nocountries.json', { ...good, countries: {} })), /countries/);
  assert.throws(() => loadLocationConfig(bad('badcode.json', { ...good, countries: { usa: good.countries.US } })), /two uppercase/);
  assert.throws(() => loadLocationConfig(bad('badcity.json', { ...good, cities: { atlantis: 'ZZ' } })), /atlantis/);
  assert.throws(() => loadLocationConfig(bad('badregion.json', { ...good, regions: { ZZ: {} } })), /regions/);
  assert.throws(() => loadLocationConfig(bad('nowords.json', { ...good, remote_words: 'remote' })), /remote_words/);
  const dup = { ...good, countries: { ...good.countries, GB: { name: 'Britain Two', aliases: ['usa'] } } };
  assert.throws(() => loadLocationConfig(bad('dup.json', dup)), /names both/);

  const ok = bad('ok.json', good);
  assert.equal(loadLocationConfig(ok), loadLocationConfig(ok));
  // a small custom dictionary works end to end
  const tiny = bad('tiny.json', {
    version: 1,
    countries: { FR: { name: 'France', aliases: [] } },
    regions: {},
    cities: { lyon: 'FR' },
    remote_words: ['telework'],
    hybrid_words: [],
  });
  assert.deepEqual(parseLocation({ text: 'Lyon' }, loadLocationConfig(tiny)), { countries: ['FR'], remote_type: 'onsite' });
  assert.deepEqual(parseLocation({ text: 'Telework' }, loadLocationConfig(tiny)), { countries: [], remote_type: 'remote' });
});

test('dictionary integrity', () => {
  assert.equal(typeof config.version, 'number');
  assert.deepEqual(Object.keys(config).sort(), ['cities', 'countries', 'hybrid_words', 'regions', 'remote_words', 'version']);
  const codes = Object.keys(config.countries);
  assert.ok(codes.length >= 245, `only ${codes.length} countries`);
  for (const c of codes) assert.match(c, /^[A-Z]{2}$/);
  for (const c of ['US', 'GB', 'IN', 'CA', 'DE', 'NL', 'FR', 'IE', 'SG', 'AU', 'GE', 'KR', 'BR', 'IL']) assert.ok(config.countries[c], c);

  const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  const owner = new Map();
  for (const [code, c] of Object.entries(config.countries)) {
    assert.ok(c.name && Array.isArray(c.aliases), code);
    for (const s of [c.name, ...c.aliases]) {
      const k = fold(s);
      assert.ok(k, `${code} empty key`);
      assert.ok(!owner.has(k) || owner.get(k) === code, `"${s}" is claimed by ${owner.get(k)} and ${code}`);
      owner.set(k, code);
    }
    assert.equal(new Set(c.aliases.map(fold)).size, c.aliases.length, `${code} repeats an alias`);
  }
  for (const [country, regions] of Object.entries(config.regions)) {
    assert.ok(config.countries[country], `regions: ${country}`);
    assert.ok(Object.keys(regions).length > 0);
  }
  assert.equal(Object.keys(config.regions.US).length, 51);
  assert.equal(Object.keys(config.regions.CA).length, 13);
  assert.equal(Object.keys(config.regions.AU).length, 8);
  assert.ok(Object.keys(config.regions.IN).length >= 36);

  const perCountry = {};
  for (const [city, code] of Object.entries(config.cities)) {
    assert.ok(config.countries[code], `city ${city} -> ${code}`);
    assert.equal(city, city.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(), `city key "${city}" is not lowercase ASCII-folded`);
    perCountry[code] = (perCountry[code] ?? 0) + 1;
  }
  for (const c of ['US', 'GB', 'IN', 'CA', 'DE', 'AU']) assert.ok(perCountry[c] >= 15, `${c}: ${perCountry[c]}`);
  for (const c of ['NL', 'FR', 'IE']) assert.ok(perCountry[c] >= 8, `${c}: ${perCountry[c]}`);
  assert.equal(config.cities.singapore, 'SG');
  for (const w of ['reading', 'bath', 'mobile', 'nice', 'split', 'of']) assert.equal(config.cities[w], undefined, w);
  assert.ok(config.remote_words.includes('remote'));
  assert.ok(config.hybrid_words.includes('hybrid'));
});

test('the dictionary agrees with Intl.DisplayNames for every country', () => {
  const dn = new Intl.DisplayNames(['en'], { type: 'region' });
  for (const code of Object.keys(config.countries)) {
    const name = dn.of(code);
    assert.ok(name && name !== code, `${code} is not a region code known to Intl`);
  }
});

test('city spellings from the brief', () => {
  const expect = {
    bangalore: 'IN', bengaluru: 'IN', gurgaon: 'IN', gurugram: 'IN', bombay: 'IN', mumbai: 'IN', 'new delhi': 'IN', delhi: 'IN',
    kochi: 'IN', cochin: 'IN', trivandrum: 'IN', thiruvananthapuram: 'IN', mysore: 'IN', mysuru: 'IN', mohali: 'IN',
    london: 'GB', cambridge: 'GB', birmingham: 'GB', manchester: 'GB', dublin: 'IE', paris: 'FR', perth: 'AU',
    vancouver: 'CA', hyderabad: 'IN', portland: 'US', richmond: 'US', waterloo: 'CA', victoria: 'CA',
    'sao paulo': 'BR', 'ho chi minh city': 'VN', 'tel aviv': 'IL', 'mexico city': 'MX', 'hong kong': 'HK',
  };
  for (const [city, code] of Object.entries(expect)) assert.equal(config.cities[city], code, city);
});
