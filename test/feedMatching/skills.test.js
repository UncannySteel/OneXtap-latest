// Skill extraction (matching/skills.js) and the shipped skills.json.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileSkills, extractSkills } from '../../matching/skills.js';

const shipped = JSON.parse(readFileSync(new URL('../../matching/config/skills.json', import.meta.url), 'utf8'));
const compiled = compileSkills(shipped);
const x = (text) => extractSkills(text, compiled);
const has = (text, id) => x(text).includes(id);

const FAMILIES_CATEGORIES = ['testing', 'backend', 'frontend', 'mobile', 'devops', 'data', 'ml', 'security', 'design', 'product'];

test('shipped skills.json compiles, has at least 180 skills and covers every family', () => {
  assert.ok(shipped.skills.length >= 180, `${shipped.skills.length} skills`);
  assert.equal(compiled.version, shipped.version);
  const categories = new Set(shipped.skills.map((s) => s.category));
  for (const c of FAMILIES_CATEGORIES) assert.ok(categories.has(c), `category ${c}`);
  for (const s of shipped.skills) assert.match(s.id, /^[a-z][a-z0-9_]*$/);
});

test('the owner-specified ids carry at least the specified synonyms', () => {
  const spec = {
    selenium: ['selenium', 'selenium webdriver', 'webdriver'],
    playwright: ['playwright'],
    cypress: ['cypress'],
    appium: ['appium'],
    rest_assured: ['rest assured', 'restassured', 'rest-assured'],
    testng: ['testng'],
    junit: ['junit'],
    pytest: ['pytest'],
    postman: ['postman'],
    api_testing: ['api testing', 'api automation', 'rest api testing'],
    jmeter: ['jmeter'],
    k6: ['k6'],
    bdd_cucumber: ['cucumber', 'bdd', 'gherkin'],
    ci_cd: ['ci/cd', 'ci cd', 'continuous integration', 'jenkins', 'github actions', 'gitlab ci'],
    java: ['java'],
    python: ['python'],
    typescript: ['typescript'],
    javascript: ['javascript', 'java script'],
  };
  for (const [id, synonyms] of Object.entries(spec)) {
    const skill = shipped.skills.find((s) => s.id === id);
    assert.ok(skill, `skill ${id}`);
    for (const syn of synonyms) assert.ok(skill.synonyms.includes(syn), `${id} lists "${syn}"`);
  }
  for (const syn of ['selenium', 'selenium webdriver', 'webdriver', 'rest assured', 'rest-assured', 'cucumber', 'gherkin', 'github actions']) {
    assert.ok(x(`We use ${syn}.`).length > 0, syn);
  }
});

test('words that are English are not plain synonyms', () => {
  const banned = new Set(['rest', 'api', 'node', 'spring', 'express', 'chef', 'linear', 'notion', 'excel', 'sketch', 'helm', 'go', 'c', 'r']);
  for (const s of shipped.skills) {
    for (const syn of s.synonyms) assert.ok(!banned.has(syn.toLowerCase()), `${s.id} synonym "${syn}"`);
  }
});

test('Java does not match inside JavaScript, and both can appear', () => {
  assert.deepEqual(x('JavaScript'), ['javascript']);
  assert.deepEqual(x('Java'), ['java']);
  assert.deepEqual(x('java script and TypeScript'), ['javascript', 'typescript']);
  assert.deepEqual([...x('Java and JavaScript')].sort(), ['java', 'javascript']);
  assert.deepEqual(x('Java-based services'), ['java']);
});

test('C#, C++ and .NET end and start cleanly', () => {
  assert.deepEqual(x('C#'), ['csharp']);
  assert.deepEqual(x('C++'), ['cpp']);
  assert.deepEqual(x('We use C++, C# and .NET.'), ['cpp', 'csharp', 'dotnet']);
  assert.deepEqual(x('.NET Core'), ['dotnet']);
  assert.deepEqual(x('dotnet'), ['dotnet']);
  assert.ok(has('The C++17 standard', 'cpp'));
});

test('.NET is not found inside ASP.NET, which is its own skill', () => {
  assert.deepEqual(x('ASP.NET'), ['aspnet']);
  assert.deepEqual(x('ASP.NET Core'), ['aspnet']);
  assert.deepEqual(x('ASP.NET and .NET'), ['aspnet', 'dotnet']);
});

test('C/C++ yields both c and cpp', () => {
  assert.deepEqual([...x('Proficiency in C/C++')].sort(), ['c', 'cpp']);
  assert.deepEqual([...x('c/c++')].sort(), ['c', 'cpp']);
});

test('Go counts as Golang, or as Go in programming context', () => {
  assert.ok(has('Experience with golang', 'go'));
  assert.ok(has('Experience with Golang services', 'go'));
  for (const text of [
    'Java, Go, and Rust',
    'Python/Go',
    'Go developer',
    'experience with Go',
    'written in Go',
    'Go or Python',
    'Backend Engineer (Go)',
    'Languages: Go, Java',
    'Go services at scale',
  ]) {
    assert.ok(has(text, 'go'), text);
  }
});

test('plain English "go" never counts', () => {
  for (const text of [
    'go',
    'Go-to-market',
    'go-to-market strategy',
    'We go live next week',
    'Go above and beyond',
    'people on the go',
    "Let's go",
    'Go to the store',
    'Go Beyond the numbers',
    'Go-live support',
  ]) {
    assert.ok(!has(text, 'go'), text);
  }
  assert.deepEqual(x('Go to market plan'), ['go_to_market']);
});

test('React Native is separate from React; "react" the verb is not React', () => {
  assert.deepEqual(x('React Native'), ['react_native']);
  assert.deepEqual(x('React-Native'), ['react_native']);
  assert.deepEqual(x('react   native'), ['react_native']);
  assert.deepEqual([...x('React Native and React')].sort(), ['react', 'react_native']);
  assert.deepEqual(x('React'), ['react']);
  assert.deepEqual(x('react.js'), ['react']);
  assert.deepEqual(x('react to incidents'), []);
  assert.deepEqual(x('React to incidents quickly'), []);
  assert.deepEqual(x('ability to react under pressure'), []);
});

test('R needs context: R&D is not R, "Python, R" is', () => {
  assert.ok(!has('R&D', 'r'));
  assert.ok(!has('our R&D team', 'r'));
  assert.ok(!has('R and D', 'r'));
  assert.ok(has('Python, R', 'r'));
  assert.ok(has('Python or R', 'r'));
  assert.ok(has('SQL/R', 'r'));
  assert.ok(has('statistical computing in R', 'r'));
  assert.ok(has('R packages', 'r'));
  assert.ok(!has('Oracle(R) Database', 'r'));
});

test('C needs context: C-level and Series C are not C', () => {
  assert.ok(!has('C-level executives', 'c'));
  assert.ok(!has('presenting to the C-suite', 'c'));
  assert.ok(!has('C‑level', 'c'));
  assert.ok(!has('Series C funding', 'c'));
  assert.ok(!has('a Series C company', 'c'));
  assert.ok(!has('Vitamin C', 'c'));
  assert.ok(!has('experience in C suite', 'c'));
  assert.ok(has('C programming', 'c'));
  assert.ok(has('C and C++', 'c'));
  assert.ok(has('experience with C', 'c'));
  assert.ok(has('Python, C, Java', 'c'));
});

test('context tokens chain in a list, in either direction', () => {
  assert.deepEqual([...x('Python, Go, R')].sort(), ['go', 'python', 'r']);
  assert.deepEqual([...x('R, Go, Python')].sort(), ['go', 'python', 'r']);
});

test('exact-case words: Swift, Spark, Rails, Helm, Hive, Excel, Sketch, Envoy', () => {
  assert.deepEqual(x('Swift'), ['swift']);
  assert.deepEqual(x('swift'), []);
  assert.deepEqual(x('a swift response'), []);
  assert.deepEqual(x('Spark'), ['spark']);
  assert.deepEqual(x('spark joy'), []);
  assert.ok(has('Ruby on Rails', 'rails'));
  assert.ok(!has('guard rails', 'rails'));
  assert.ok(!has('Payment Rails', 'rails'));
  assert.deepEqual(x('Helm'), ['helm']);
  assert.deepEqual(x('the helm of the company'), []);
  assert.deepEqual(x('Helm charts'), ['helm']);
  assert.deepEqual(x('Hive'), ['hadoop']);
  assert.deepEqual(x('Excel'), ['excel']);
  assert.deepEqual(x('excel at communication'), []);
  assert.deepEqual(x('Excel in a fast-paced team'), []);
  assert.deepEqual(x('Sketch'), ['sketch']);
  assert.deepEqual(x('sketch out a plan'), []);
  assert.deepEqual(x('Envoy'), ['service_mesh']);
  assert.deepEqual(x('envoy'), []);
});

test('generic words are not skills', () => {
  for (const text of ['a REST of the team', 'api', 'node', 'spring season', 'express shipping', 'chef de cuisine', 'linear regression', 'notion of', 'rust never sleeps']) {
    assert.deepEqual(x(text), [], text);
  }
  assert.deepEqual(x('REST API'), ['rest_api']);
  assert.deepEqual(x('Spring Boot'), ['spring_boot']);
  assert.deepEqual(x('Node.js and Express.js'), ['nodejs', 'express']);
  assert.deepEqual(x('NodeJS'), ['nodejs']);
});

test('leftmost-longest: no double counting', () => {
  assert.deepEqual(x('react native'), ['react_native']);
  assert.deepEqual(x('rest api testing'), ['api_testing']);
  assert.deepEqual(x('Selenium WebDriver'), ['selenium']);
  assert.deepEqual(x('GitHub Actions'), ['ci_cd']);
  assert.deepEqual(x('Next.js'), ['nextjs']);
  assert.deepEqual(x('Apache Spark'), ['spark']);
});

test('result order: most frequent first, then first position', () => {
  assert.deepEqual(x('python java python'), ['python', 'java']);
  assert.deepEqual(x('java python'), ['java', 'python']);
  assert.deepEqual(x('java python python java kotlin'), ['java', 'python', 'kotlin']);
  assert.deepEqual(x('sql sql sql python python java'), ['sql', 'python', 'java']);
  assert.deepEqual(x('Python, Python, Go, Go, Go, Go'), ['go', 'python']);
});

test('matching is case-insensitive for plain synonyms and bounded by words', () => {
  assert.deepEqual(x('PYTHON'), ['python']);
  assert.deepEqual(x('(Python)'), ['python']);
  assert.deepEqual(x('python3'), ['python']);
  assert.deepEqual(x('pythonic'), []);
  assert.deepEqual(x('xjava'), []);
  assert.deepEqual(x('java_8'), []);
  assert.deepEqual(x('CI/CD'), ['ci_cd']);
  assert.deepEqual(x('CI-CD pipelines'), ['ci_cd']);
  assert.deepEqual(x('RestAssured'), ['rest_assured']);
  assert.deepEqual(x('rest-assured'), ['rest_assured']);
  assert.deepEqual(x('k6'), ['k6']);
  assert.deepEqual(x('k6.io'), ['k6']);
});

test('extractSkills never throws and gives [] for non-string input', () => {
  for (const v of [undefined, null, 5, {}, [], true, '']) assert.deepEqual(extractSkills(v, compiled), []);
  assert.deepEqual(extractSkills('python', null), []);
  assert.doesNotThrow(() => extractSkills('İstanbul 😀 ß python', compiled));
  assert.deepEqual(extractSkills('İstanbul Python', compiled), ['python']);
  assert.doesNotThrow(() => extractSkills('a'.repeat(400000), compiled));
});

test('compileSkills rejects malformed config with the file name', () => {
  const ok = { version: 1, skills: [{ id: 'a', label: 'A', category: 'x', synonyms: ['aa'] }] };
  const bad = (mutate, pattern) => {
    const cfg = structuredClone(ok);
    mutate(cfg);
    assert.throws(() => compileSkills(cfg), pattern);
  };
  assert.doesNotThrow(() => compileSkills(ok));
  assert.throws(() => compileSkills(null), /skills\.json/);
  assert.throws(() => compileSkills([]), /skills\.json/);
  bad((c) => delete c.version, /skills\.json.*version/);
  bad((c) => (c.version = 'one'), /skills\.json.*version/);
  bad((c) => (c.version = 0), /version/);
  bad((c) => (c.skills = []), /skills\.json.*skills/);
  bad((c) => (c.skills = {}), /skills\.json.*skills/);
  bad((c) => c.skills.push({ id: 'a', label: 'A2', category: 'x', synonyms: ['ab'] }), /duplicate skill id "a"/);
  bad((c) => (c.skills[0].id = 'Bad-Id'), /snake_case/);
  bad((c) => (c.skills[0].id = '1x'), /snake_case/);
  bad((c) => delete c.skills[0].label, /label/);
  bad((c) => delete c.skills[0].category, /category/);
  bad((c) => delete c.skills[0].synonyms, /synonyms/);
  bad((c) => (c.skills[0].synonyms = [1]), /synonyms/);
  bad((c) => (c.skills[0].synonyms = ['']), /synonyms/);
  bad((c) => (c.skills[0].exact = 'React'), /exact/);
  bad((c) => (c.skills[0].context = ['Go Lang!']), /context token/);
  bad((c) => ((c.skills[0].synonyms = []), delete c.skills[0].exact), /no synonyms/);
  bad((c) => c.skills.push(null), /skills\[1\]/);
});

test('a synonym listed under two skills yields both (ambiguity is allowed)', () => {
  const c = compileSkills({
    version: 1,
    skills: [
      { id: 'one', label: 'One', category: 'x', synonyms: ['both'] },
      { id: 'two', label: 'Two', category: 'x', synonyms: ['both', 'second'] },
    ],
  });
  assert.deepEqual(extractSkills('both', c).sort(), ['one', 'two']);
  assert.deepEqual(extractSkills('second', c), ['two']);
});

test('not_before cancels a match followed by the listed words', () => {
  const c = compileSkills({
    version: 1,
    skills: [{ id: 'ex', label: 'Ex', category: 'x', synonyms: [], exact: ['Excel'], not_before: ['in', 'at'] }],
  });
  assert.deepEqual(extractSkills('Excel', c), ['ex']);
  assert.deepEqual(extractSkills('Excel, Word', c), ['ex']);
  assert.deepEqual(extractSkills('Excel in math', c), []);
  assert.deepEqual(extractSkills('Excel at it', c), []);
  assert.deepEqual(extractSkills('Excel instruments', c), ['ex']);
});
