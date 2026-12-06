// createFeedProfileService with a fake extractor, a fake embed and a plain
// scoring object: no matching/ code, no network.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createFeedProfileService, readFeedFilters, FeedInputError, FeedEmbedError, LIMITS, MAX_ROLES } from '../../server/lib/feedProfile.js';

const LEVELS = ['intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'manager'];
const SCORING = { min_score: 50, max_page_size: 50, levels: LEVELS };

const FAMILY_LIST = [
  { id: 'backend', label: 'Backend', target_title: 'Backend Software Engineer' },
  { id: 'sdet_qa', label: 'SDET / QA', target_title: 'QA Automation Engineer / SDET' },
  { id: 'data', label: 'Data', target_title: 'Data Engineer' },
  { id: 'security', label: 'Security', target_title: 'Security Engineer' },
];

function setup({ extracted, embed, families = ['backend', 'sdet_qa', 'data'] } = {}) {
  const seen = { extract: [], texts: [], embed: [] };
  const extractor = {
    labels: new Map([['java', 'Java'], ['python', 'Python'], ['sql', 'SQL'], ['selenium', 'Selenium']]),
    embeddingVersion: '1.2.3.1:gte-small',
    extractResume(input) {
      seen.extract.push(input);
      return extracted ?? { skills: ['java', 'sql'], role_families: ['backend'], seniority: 'senior' };
    },
    resumeEmbeddingText(resume, ex) {
      seen.texts.push({ resume, ex });
      return `${resume.titles.join(' / ')}. Seniority: ${ex.seniority}. Skills: ${ex.skills.join(', ')}.`;
    },
  };
  const vector = (n) => Array.from({ length: 384 }, (_, i) => ((i + n) % 7) / 7 + 0.123456789);
  const service = createFeedProfileService({
    extractor,
    scoring: SCORING,
    families,
    embed: embed ?? (async (texts) => (seen.embed.push(texts), texts.map(() => vector(1)))),
  });
  return { service, seen, vector };
}

const RESUME = {
  titles: ['Senior Backend Engineer', 'Engineer'],
  yearsExperience: 8,
  skills: ['Java', 'SQL'],
  summary: 'Builds services.',
  experience: [{ title: 'Senior Backend Engineer', company: 'Norwick Labs', description: '- Built an API\n- Cut latency 40%' }],
  cvText: 'Senior Backend Engineer. Java, SQL, REST.',
};

// ------------------------------------------------------------ buildProfile

test('buildProfile: skills from the extractor over cvText, embedding rounded to 5 decimals, version from the extractor', async () => {
  const { service, seen } = setup();
  const profile = await service.buildProfile({ resume: RESUME });
  assert.deepEqual(Object.keys(profile).sort(), ['countries', 'embedding', 'remote_ok', 'role_families', 'role_source', 'seniority', 'skills', 'version']);
  assert.equal(profile.version, '1.2.3.1:gte-small');
  assert.deepEqual(profile.skills, ['java', 'sql']);
  assert.deepEqual(profile.role_families, ['backend']);
  assert.equal(profile.seniority, 'senior');
  assert.deepEqual(profile.countries, []);
  assert.equal(profile.remote_ok, true);
  assert.equal(profile.embedding.length, 384);
  for (const n of profile.embedding) assert.equal(n, Math.round(n * 1e5) / 1e5);
  assert.deepEqual(seen.extract, [{ titles: ['Senior Backend Engineer', 'Engineer'], years: 8, text: 'Senior Backend Engineer. Java, SQL, REST.' }]);
  assert.equal(seen.embed.length, 1);
  assert.equal(seen.embed[0].length, 1, 'one text per call');
});

test('buildProfile: without cvText the text is summary, experience bullets and skills', async () => {
  const { service, seen } = setup();
  await service.buildProfile({ resume: { ...RESUME, cvText: '' } });
  const text = seen.extract[0].text;
  assert.match(text, /Builds services\./);
  assert.match(text, /Built an API/);
  assert.match(text, /Cut latency 40%/);
  assert.match(text, /Java\nSQL/);
  assert.deepEqual(seen.texts[0].resume.bullets, ['Built an API', 'Cut latency 40%']);
  assert.equal(seen.texts[0].resume.summary, 'Builds services.');
});

test('buildProfile: titles fall back to the experience titles', async () => {
  const { service, seen } = setup();
  await service.buildProfile({ resume: { ...RESUME, titles: [] } });
  assert.deepEqual(seen.extract[0].titles, ['Senior Backend Engineer']);
});

test('buildProfile: edits add and remove skills; unknown ids are dropped', async () => {
  const { service } = setup();
  const profile = await service.buildProfile({
    resume: RESUME,
    edits: { add_skills: ['python', 'cobol', '__proto__'], remove_skills: ['sql', 'nothing'] },
  });
  assert.deepEqual(profile.skills, ['java', 'python']);
});

test('buildProfile: the embedding text sees the edited skills and seniority', async () => {
  const { service, seen } = setup();
  await service.buildProfile({ resume: RESUME, edits: { add_skills: ['python'], seniority: 'staff' } });
  assert.deepEqual(seen.texts[0].ex.skills, ['java', 'python', 'sql']);
  assert.equal(seen.texts[0].ex.seniority, 'staff');
});

test('buildProfile: countries are upper-cased ISO-2 and de-duplicated; remote_ok defaults true', async () => {
  const { service } = setup();
  const profile = await service.buildProfile({ resume: RESUME, edits: { countries: ['us', 'GB', 'us'], remote_ok: false } });
  assert.deepEqual(profile.countries, ['US', 'GB']);
  assert.equal(profile.remote_ok, false);
});

test('buildProfile: role_families replace only when a known one is given; seniority only a known level', async () => {
  const { service } = setup();
  assert.deepEqual((await service.buildProfile({ resume: RESUME, edits: { role_families: ['data', 'sdet_qa', 'nope'] } })).role_families, ['data', 'sdet_qa']);
  assert.deepEqual((await service.buildProfile({ resume: RESUME, edits: { role_families: ['nope'] } })).role_families, ['backend']);
  assert.deepEqual((await service.buildProfile({ resume: RESUME, edits: { role_families: [] } })).role_families, ['backend']);
  assert.equal((await service.buildProfile({ resume: RESUME, edits: { seniority: 'principal' } })).seniority, 'principal');
  assert.equal((await service.buildProfile({ resume: RESUME, edits: { seniority: 'wizard' } })).seniority, 'senior');
});

test('buildProfile: a seniority the extractor does not know falls back to mid', async () => {
  const { service } = setup({ extracted: { skills: [], role_families: [], seniority: null } });
  assert.equal((await service.buildProfile({ resume: RESUME })).seniority, 'mid');
});

test('buildProfile: bad input is a FeedInputError that never quotes the resume', async () => {
  const { service, seen } = setup();
  const secret = 'SECRET-RESUME-TEXT';
  const bad = [
    [{ resume: null }, /resume must be an object/],
    [{ resume: [] }, /resume must be an object/],
    [{ resume: { cvText: secret.repeat(10_000) } }, /cvText is longer than 60000/],
    [{ resume: { cvText: 5 } }, /cvText must be text/],
    [{ resume: { titles: Array(21).fill(secret) } }, /titles/],
    [{ resume: { titles: secret } }, /titles/],
    [{ resume: { skills: Array(301).fill(secret) } }, /skills/],
    [{ resume: { experience: Array(31).fill({ title: secret }) } }, /experience/],
    [{ resume: { experience: secret } }, /experience/],
    [{ resume: RESUME, edits: 'x' }, /edits must be an object/],
    [{ resume: RESUME, edits: { countries: ['USA'] } }, /countries/],
    [{ resume: RESUME, edits: { countries: Array(51).fill('US') } }, /at most 50/],
    [{ resume: RESUME, edits: { countries: 'US' } }, /countries/],
    [{ resume: RESUME, edits: { remote_ok: 'yes' } }, /remote_ok/],
    [{ resume: RESUME, edits: { add_skills: 'java' } }, /add_skills/],
    [{ resume: RESUME, edits: { add_skills: [1] } }, /add_skills/],
    [{ resume: { titles: [], summary: '', experience: [] } }, /no text/],
  ];
  for (const [input, pattern] of bad) {
    await assert.rejects(service.buildProfile(input), (err) => {
      assert.ok(err instanceof FeedInputError, JSON.stringify(input).slice(0, 80));
      assert.match(err.errors.join(' '), pattern);
      assert.ok(!err.errors.join(' ').includes(secret) && !err.message.includes(secret));
      return true;
    });
  }
  assert.deepEqual(seen.embed, [], 'no embed call for bad input');
  await assert.rejects(service.buildProfile(), FeedInputError);
});

test('buildProfile: the documented bounds are accepted at the limit', async () => {
  const { service } = setup();
  await service.buildProfile({ resume: { ...RESUME, cvText: 'x'.repeat(LIMITS.cvTextChars), titles: Array(20).fill('Engineer'), skills: Array(300).fill('Java'), experience: Array(30).fill({ title: 'Engineer', description: 'work' }) } });
});

test('buildProfile: a failed embed is a FeedEmbedError carrying the cause', async () => {
  const cause = Object.assign(new Error('503'), { status: 503 });
  const { service } = setup({ embed: async () => { throw cause; } });
  await assert.rejects(service.buildProfile({ resume: RESUME }), (err) => err instanceof FeedEmbedError && err.cause === cause);
  for (const bad of [[], [[1, 2, 3]], [Array(384).fill(NaN)], null]) {
    const s = setup({ embed: async () => bad }).service;
    await assert.rejects(s.buildProfile({ resume: RESUME }), FeedEmbedError);
  }
});

// ------------------------------------------------------------ validateProfile

const goodProfile = (extra = {}) => ({
  version: 'v',
  skills: ['java', 'sql'],
  role_families: ['backend'],
  seniority: 'senior',
  countries: ['US'],
  remote_ok: true,
  embedding: Array.from({ length: 384 }, (_, i) => (i % 5) + 1),
  ...extra,
});

test('validateProfile: re-normalizes the embedding to unit length', () => {
  const { service } = setup();
  const res = service.validateProfile(goodProfile());
  assert.equal(res.ok, true);
  const norm = Math.sqrt(res.profile.embedding.reduce((s, n) => s + n * n, 0));
  assert.ok(Math.abs(norm - 1) < 1e-9);
  assert.equal(res.profile.embedding.length, 384);
  assert.deepEqual(res.profile.skills, ['java', 'sql']);
  assert.equal(res.profile.seniority, 'senior');
});

test('validateProfile: unknown skill ids are dropped, duplicates collapsed, countries upper-cased', () => {
  const { service } = setup();
  const res = service.validateProfile(goodProfile({ skills: ['java', 'java', 'nope'], countries: ['us', 'de'] }));
  assert.deepEqual(res.profile.skills, ['java']);
  assert.deepEqual(res.profile.countries, ['US', 'DE']);
  assert.deepEqual(res.profile.role_families, ['backend']);
});

test('validateProfile: refuses what the contract refuses', () => {
  const { service } = setup();
  const cases = [
    [null, /object/],
    [goodProfile({ embedding: undefined }), /embedding/],
    [goodProfile({ embedding: Array(383).fill(1) }), /embedding/],
    [goodProfile({ embedding: Array(385).fill(1) }), /embedding/],
    [goodProfile({ embedding: Array(384).fill(0) }), /zeros/],
    [goodProfile({ embedding: [...Array(383).fill(1), NaN] }), /embedding/],
    [goodProfile({ embedding: [...Array(383).fill(1), Infinity] }), /embedding/],
    [goodProfile({ embedding: [...Array(383).fill(1), '1'] }), /embedding/],
    [goodProfile({ embedding: [...Array(383).fill(1), null] }), /embedding/],
    [goodProfile({ skills: Array(301).fill('java') }), /skills/],
    [goodProfile({ skills: 'java' }), /skills/],
    [goodProfile({ skills: [5] }), /skills/],
    [goodProfile({ role_families: [] }), /at least one/],
    [goodProfile({ role_families: ['nope'] }), /at least one/],
    [goodProfile({ role_families: 'backend' }), /role_families/],
    [goodProfile({ seniority: 'wizard' }), /seniority/],
    [goodProfile({ seniority: undefined }), /seniority/],
    [goodProfile({ countries: Array(51).fill('US') }), /at most 50/],
    [goodProfile({ countries: ['USA'] }), /countries/],
    [goodProfile({ countries: [1] }), /countries/],
    [goodProfile({ remote_ok: 'true' }), /remote_ok/],
    [goodProfile({ remote_ok: undefined }), /remote_ok/],
  ];
  for (const [profile, pattern] of cases) {
    const res = service.validateProfile(profile);
    assert.equal(res.ok, false, JSON.stringify(profile)?.slice(0, 60));
    assert.match(res.errors.join(' '), pattern);
  }
});

test('validateProfile: at the limits it passes (300 skills, 50 countries)', () => {
  const { service } = setup();
  const countries = Array.from({ length: 50 }, (_, i) => String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26)));
  assert.equal(service.validateProfile(goodProfile({ skills: Array(300).fill('java'), countries })).ok, true);
});

// ------------------------------------------------------------ filters

test('readFilters: defaults come from the scoring config', () => {
  const { service } = setup();
  assert.deepEqual(service.readFilters(undefined), { ok: true, min_score: 50, filters: { remote_only: false, countries: [], posted_within_days: null } });
  assert.deepEqual(readFeedFilters({}, { min_score: 60 }).min_score, 60);
  assert.deepEqual(readFeedFilters(null, { min_score: 55 }).min_score, 55);
});

test('readFilters: min_score 50..100, remote_only boolean, countries ISO-2 <= 50, posted_within_days 7, 30 or null', () => {
  const ok = readFeedFilters({ min_score: 75, remote_only: true, countries: ['de', 'fr'], posted_within_days: 7 }, SCORING);
  assert.deepEqual(ok, { ok: true, min_score: 75, filters: { remote_only: true, countries: ['DE', 'FR'], posted_within_days: 7 } });
  assert.equal(readFeedFilters({ min_score: 50 }, SCORING).ok, true);
  assert.equal(readFeedFilters({ min_score: 100 }, SCORING).ok, true);
  assert.equal(readFeedFilters({ posted_within_days: 30 }, SCORING).filters.posted_within_days, 30);
  assert.equal(readFeedFilters({ posted_within_days: null }, SCORING).filters.posted_within_days, null);
  for (const bad of [
    { min_score: 49 }, { min_score: 101 }, { min_score: 70.5 }, { min_score: '70' }, { min_score: NaN },
    { remote_only: 'yes' }, { remote_only: 1 },
    { countries: ['USA'] }, { countries: 'US' }, { countries: Array(51).fill('US') },
    { posted_within_days: 14 }, { posted_within_days: '7' }, { posted_within_days: 0 },
  ]) {
    const res = readFeedFilters(bad, SCORING);
    assert.equal(res.ok, false, JSON.stringify(bad));
    assert.ok(res.errors.length > 0);
  }
  assert.equal(readFeedFilters('x', SCORING).ok, false);
  assert.equal(readFeedFilters([], SCORING).ok, false);
});

test('the service refuses to be built without its parts', () => {
  assert.throws(() => createFeedProfileService({}), TypeError);
  assert.throws(() => createFeedProfileService({ extractor: { extractResume() {} }, scoring: SCORING }), TypeError);
});

// ------------------------------------------------------------ chosen roles

test('chosen roles: the families are exactly the choice, and the text leads with their target titles in the user order', async () => {
  const { service, seen } = setup({ families: FAMILY_LIST });
  const profile = await service.buildProfile({ resume: RESUME, edits: { role_families: ['sdet_qa', 'nope', 'backend'] } });
  assert.deepEqual(profile.role_families, ['backend', 'sdet_qa']);
  assert.equal(profile.role_source, 'chosen');
  const [{ resume, ex }] = seen.texts;
  assert.deepEqual(resume.titles, ['QA Automation Engineer / SDET', 'Backend Software Engineer']);
  assert.equal(seen.embed[0][0], 'QA Automation Engineer / SDET / Backend Software Engineer. Seniority: senior. Skills: java, sql.');
  assert.deepEqual(ex.role_families, ['backend', 'sdet_qa']);
  assert.equal(resume.summary, RESUME.summary, 'the rest of the text is unchanged');
});

test('chosen roles: the families may be a Map id -> target title', async () => {
  const { service, seen } = setup({ families: new Map([['backend', 'Backend Software Engineer'], ['data', { target_title: 'Data Engineer' }]]) });
  await service.buildProfile({ resume: RESUME, edits: { role_families: ['data'] } });
  assert.deepEqual(seen.texts[0].resume.titles, ['Data Engineer']);
});

test('role_source is resume when nothing known was chosen, and the resume titles stay', async () => {
  const { service, seen } = setup({ families: FAMILY_LIST });
  for (const edits of [undefined, { role_families: [] }, { role_families: ['nope'] }]) {
    const profile = await service.buildProfile({ resume: RESUME, edits });
    assert.equal(profile.role_source, 'resume');
    assert.deepEqual(profile.role_families, ['backend']);
  }
  assert.ok(seen.texts.every((t) => t.resume.titles.join('|') === 'Senior Backend Engineer|Engineer'));
});

test('more than three roles is a FeedInputError and nothing is embedded', async () => {
  assert.equal(MAX_ROLES, 3);
  const { service, seen } = setup({ families: FAMILY_LIST });
  const four = ['backend', 'sdet_qa', 'data', 'security'];
  await assert.rejects(service.buildProfile({ resume: RESUME, edits: { role_families: four } }), (err) => {
    assert.ok(err instanceof FeedInputError);
    assert.equal(err.message, 'Choose at most 3 roles');
    return true;
  });
  assert.equal(seen.embed.length, 0);
  const three = await service.buildProfile({ resume: RESUME, edits: { role_families: four.slice(0, 3) } });
  assert.equal(three.role_families.length, 3);
});

test('validateProfile ignores role_source and does not echo it', () => {
  const { service } = setup({ families: FAMILY_LIST });
  const raw = Array.from({ length: 384 }, (_, i) => (i % 5) + 1);
  const res = service.validateProfile({ version: 'v', skills: ['java'], role_families: ['backend'], role_source: 'chosen', seniority: 'mid', countries: [], remote_ok: true, embedding: raw });
  assert.equal(res.ok, true);
  assert.equal('role_source' in res.profile, false);
});
