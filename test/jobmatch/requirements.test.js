import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRequirements, degreeLevels } from '../../src/jobmatch/requirements.js';

const lines = (...a) => a.join('\n');
const run = (rows, pick) => {
  for (const [input, want] of rows) assert.deepEqual(pick(parseRequirements(input)), want, JSON.stringify(input));
};
const skills = (r) => [r.req, r.pref];

test('heading kinds', () => {
  run([
    ['Requirements\n• Java', [['java'], []]],
    ['Requirements:\n- Java', [['java'], []]],
    ['## **Minimum Qualifications**\n* Java', [['java'], []]],
    ['What you’ll need:\n• Java', [['java'], []]],
    ['What you\'ll bring\n• Java', [['java'], []]],
    ['ABOUT YOU\n• Java', [['java'], []]],
    ['Who you are\n· Java', [['java'], []]],
    ['Requirements: Java and SQL', [['java', 'sql'], []]],
    ['Preferred Qualifications\n• Java\nRequired Skills\n• SQL', [['sql'], ['java']]],
    ['Nice to have:\n• Docker\nRequirements\n• Java', [['java'], ['docker']]],
    ['Bonus points\n• Docker\nRequirements\n• Java', [['java'], ['docker']]],
    ['What we’re looking for\n• Java', [['java'], []]],
    ['Requirements\n• Java\nTHE STACK\n• Python\nTools:\n• Docker', [['java', 'python', 'docker'], []]],
    ['Responsibilities\n• Build Java services', [['java'], []]],
    ['What you’ll do:\n• Build Java services', [['java'], []]],
  ], skills);
});

test('skip sections and intro', () => {
  run([
    ['Requirements\n• Java\nBenefits\n• Python gym\nAbout us\nWe use Docker.', [['java'], []]],
    ['Benefits & Perks:\n• Java', [[], []]],
    ['Compensation: Java\nWhy join Acme\n• SQL', [[], []]],
    ['We use Java.\nAbout Acme\nWe love SQL.', [['java'], []]],
    ['Equal Opportunity Employer\n• Java', [[], []]],
  ], skills);
});

test('no headings, or a must section without skills, falls back', () => {
  run([
    ['We need Java and Python.\nYou will use Docker.', [['java', 'python', 'docker'], []]],
    ['Responsibilities\n• Build Java services\nRequirements\n• Team player\n• Communication', [['java'], []]],
    ['About the role\nBuild apps in React.\nRequirements\n• 5 years of experience', [['react'], []]],
  ], skills);
});

test('pref lines inside must', () => {
  run([
    ['Requirements\n• Java\n• Docker is a plus\n• Kubernetes (nice to have)\n• SQL preferred', [['java'], ['docker', 'kubernetes', 'sql']]],
    ['Requirements\n• Java required; Docker a plus', [['java'], ['docker']]],
    ['Requirements\n• Java\n• Knowledge of AWS ideally', [['java'], ['aws']]],
  ], skills);
});

test('alternatives', () => {
  run([
    ['Requirements\n• Java\n• Cloud platforms such as AWS', [['java'], ['aws']]],
    ['Requirements\n• Java\n• Tools like Docker and Kubernetes', [['java'], ['docker', 'kubernetes']]],
    ['Requirements\n• Java\n• Frameworks (e.g. React) and SQL', [['java', 'sql'], ['react']]],
    ['Requirements\n• Experience with one of Java, Python', [[], ['java', 'python']]],
    ['Requirements\n• SQL\n• At least one cloud: AWS, Docker', [['sql'], ['aws', 'docker']]],
    ['Requirements\n• Java or similar\n• SQL', [['sql'], ['java']]],
    ['Requirements\n• Docker or equivalent\n• SQL', [['sql'], ['docker']]],
    ['Requirements\n• Java, Python or Docker\n• SQL', [['sql'], ['java', 'python', 'docker']]],
    ['Requirements\n• React/Vue or Angular\n• SQL', [['sql'], ['react', 'vue', 'angular']]],
    ['Requirements\n• Java, Python, and SQL', [['java', 'python', 'sql'], []]],
    ['Requirements\n• Java, Python or Docker\n• Java', [['java'], ['python', 'docker']]],
    ['Requirements\n• Java or Python, and SQL', [['sql'], ['java', 'python']]],
  ], skills);
});

test('req and pref never overlap', () => {
  const r = parseRequirements('Requirements\n• Java\n• SQL\nNice to have\n• Java\n• Docker\n• Docker');
  assert.deepEqual(r.req, ['java', 'sql']);
  assert.deepEqual(r.pref, ['docker']);
});

test('minYears', () => {
  const y = (s) => parseRequirements(s).minYears;
  const must = (s) => y(`Requirements\n• ${s}`);
  for (const [s, want] of [
    ['5+ years of experience', 5],
    ['5 years of experience', 5],
    ['3-5 years of experience', 3],
    ['3 to 5 years of experience', 3],
    ['3–5+ yrs experience', 3],
    ['Minimum of five years of experience', 5],
    ['five (5)+ years of experience', 5],
    ['5 or more years of experience', 5],
    ['Ten years experience', 10],
    ['Total 4 years experience', 4],
    ['4 years in software engineering', 4],
    ['7 years of experience with a BS or 5 years with an MS', 5],
    ['2+ years of experience in sales', 2],
    ['5+ years of experience in software engineering using Java', 5],
    ['2+ years of SQL', null],
    ['3+ years of hands-on experience with Docker', null],
    ['5+ years of Java experience', null],
    ['Must be 18 years of age', null],
    ['We were founded 20 years ago and need experience', null],
    ['Experience over the last 10 years', null],
    ['Bachelor\'s degree or 4-year degree and experience', null],
    ['4 year vesting, experience welcome', null],
    ['2-year contract, relevant experience', null],
    ['25 years of experience', null],
    ['5+ years of experience. Python preferred', 5],
  ]) assert.equal(must(s), want, s);
  assert.equal(y('Requirements\n• 3 years of experience\n• 6 years of experience leading teams'), 6);
  assert.equal(y('Requirements\n• 7 years of experience with a BS\nor 5 years of experience with an MS'), 5);
  assert.equal(y('Requirements\n• 5 years of experience\nPreferred Qualifications\n• 8 years of experience'), 5);
  assert.equal(y('Preferred\n• 8 years of experience'), null);
  assert.equal(y('Benefits\n• 8 years of experience'), null);
  assert.equal(y('Requirements: Java\nResponsibilities\n• 4 years of experience'), 4);
  assert.equal(y('Requirements: Java\n• 5 years of experience preferred'), null);
  assert.equal(y('Looking for 6+ years of experience\nBenefits\n• Gym'), 6);
  assert.equal(y('Requirements: 5+ years of experience'), 5);
});

test('degree', () => {
  const d = (s) => parseRequirements(`Requirements\n• ${s}`).degree;
  for (const [s, want] of [
    ['Bachelor\'s degree in CS', 'bachelor'],
    ['Bachelor’s or Master’s degree', 'bachelor'],
    ['Master\'s degree', 'master'],
    ['PhD in physics', 'phd'],
    ['Ph.D. or doctorate', 'phd'],
    ['BS/MS in Computer Science', 'bachelor'],
    ['BS in Computer Science', 'bachelor'],
    ['B.S. or M.S. degree', 'bachelor'],
    ['MS degree', 'master'],
    ['MBA', 'master'],
    ['BTech or MTech', 'bachelor'],
    ['4-year degree or equivalent experience', 'bachelor'],
    ['Proficient in MS Office and MS Excel', null],
    ['Knows MS SQL and the BA team', null],
    ['Bachelor\'s degree. Master\'s preferred', 'bachelor'],
    ['Master\'s degree preferred', null],
    ['BCom or B.Com or BComm', 'bachelor'],
    ['BBA, BFA', 'bachelor'],
    ['B.Eng or BEng or BCA', 'bachelor'],
    ['M.Com or MEng', 'master'],
    ['M.Eng, MCA or MFA', 'master'],
    ['J.D. or JD', null],
  ]) assert.equal(d(s), want, s);
  assert.equal(parseRequirements('Preferred\n• PhD').degree, null);
  assert.equal(parseRequirements('Looking for a master\'s degree.\nBenefits\n• BS').degree, 'master');
});

test('degreeLevels', () => {
  for (const [s, want] of [
    ['PhD, Bachelor\'s, Master of Science', ['bachelor', 'master', 'phd']],
    ['MSc or BSc', ['bachelor', 'master']],
    ['MS Office', []],
    ['BS, MS', ['bachelor', 'master']],
    ['a bachelor party', ['bachelor']],
    ['', []],
    [42, []],
    [null, []],
  ]) assert.deepEqual(degreeLevels(s), want, String(s));
});

test('odd input', () => {
  const empty = { req: [], pref: [], minYears: null, degree: null };
  for (const x of [undefined, null, 5, {}, [], '', '   ', '\n\n', ':', '•', '###']) assert.deepEqual(parseRequirements(x), empty);
  assert.deepEqual(parseRequirements('Requirements\r\n• Java\r\n'), { ...empty, req: ['java'] });
  assert.deepEqual(parseRequirements('Requirements:'), empty);
  assert.deepEqual(parseRequirements(parseRequirements('x\ny').req), empty);
});

const POSTING = lines(
  'Senior Backend Engineer',
  'Acme Cloud builds payments software used by 2,000 companies. We were founded 12 years ago.',
  '',
  'About the role',
  'You will build services in Python and ship them on AWS.',
  'Responsibilities:',
  '• Design and run APIs backed by SQL databases',
  '• Mentor engineers and improve our Docker based pipelines',
  '',
  'What you’ll need',
  '• 5+ years of professional software engineering experience',
  '• Strong Python and SQL skills',
  '• Experience with cloud platforms such as AWS or GCP',
  '• Familiarity with Java, Python or Go is welcome',
  '• Bachelor’s or Master’s degree in Computer Science, or equivalent experience',
  '• Kubernetes experience is a plus',
  '',
  'Nice to have',
  '• Experience with React',
  '• 8+ years of experience',
  '',
  'Benefits',
  '• Generous salary, 25 days leave, and a Figma license',
  '• MBA tuition support',
  'Equal Opportunity Employer',
  'We value diversity. Apply with your resume.',
);

test('full posting', () => {
  const r = parseRequirements(POSTING);
  assert.deepEqual(r.req, ['python', 'sql']);
  assert.deepEqual(r.pref, ['aws', 'gcp', 'java', 'go', 'kubernetes', 'react']);
  assert.equal(r.minYears, 5);
  assert.equal(r.degree, 'bachelor');
});

test('loose headings: a keyword anywhere in a short non-bullet line', () => {
  const mustHeads = ['Requirements of the IT Test Automation Engineer', 'What We Need From You', 'What you need to be great in this role',
    'The Ideal Candidate Is:', 'EDUCATION AND/OR EXPERIENCE:', 'Qualifications Required', 'Required Skills, Knowledge and Abilities',
    'Minimum Skills / Competencies Required', 'What you have…', 'Your Expertise', 'What excites us', 'You might be a fit if you:',
    'QUALIFICATIONS AND SKILLS', 'We are looking for', 'Experience', '**Requirements**'];
  for (const h of mustHeads) assert.deepEqual(skills(parseRequirements(`${h}\n• Java`)), [['java'], []], h);
  const prefHeads = ['It Would Be Nice If You Had', 'It’d be great if you have', 'Nice to have, but not required:', 'We’d love it if you:',
    'Preferred Skills / Qualifications', 'What will set you apart?', 'Bonus Points', 'Desirable'];
  for (const h of prefHeads) assert.deepEqual(skills(parseRequirements(`Requirements\n• SQL\n${h}\n• Java`)), [['sql'], ['java']], h);
  const quiet = ['Key Responsibilities:', 'Responsibilities of the Data Engineer', 'What you’ll accomplish', 'Benefits and Perks', 'Physical Requirements',
    'Why you’ll love working at Acme', 'About Acme Cloud', 'Salary Range', 'What Success Looks Like'];
  for (const h of quiet) assert.deepEqual(skills(parseRequirements(`Requirements\n• SQL\n${h}\n• Java`)), [['sql'], []], h);
  // not headings (the kind stays must): a bullet, a sentence, a years figure, "experience" behind a noun
  for (const l of ['• Strong skills', 'Strong Python skills.', 'Looking for 6+ years of experience', 'Employee Experience', 'Customer Experience']) {
    assert.ok(parseRequirements(`Requirements\n• SQL\n${l}\n• Java`).req.includes('java'), l);
  }
});

test('a short line naming a skill, or a long one, is content', () => {
  for (const l of ['Python skills needed', 'We value strong written and verbal communication skills here too']) {
    assert.deepEqual(skills(parseRequirements(`Nice to have\n• Docker\n${l}\n• Java`)), [[], l[0] === 'P' ? ['docker', 'python', 'java'] : ['docker', 'java']], l);
  }
  assert.deepEqual(skills(parseRequirements('Nice to have\n• Docker\nPython skills:\n• Java')), [['python', 'java'].slice(1), ['docker']], 'colon-ended is a heading');
});

test('inline headings on a bullet apply to that bullet only; desired lists', () => {
  run([
    ['Requirements\n• Java\n• Nice to have: Docker\n• SQL', [['java', 'sql'], ['docker']]],
    ['Requirements\n• Java\n• Experience: 4+ years of SQL\n• Python', [['java', 'sql', 'python'], []]],
    ['Requirements\n• Java\n• Nice to have: SQL. Experience with React.\n• Python', [['java', 'python'], ['sql', 'react']]],
    ['Desired Skills & Experience\n• Java', [['java'], []]],
    ['Requirements\n• Java\nDesired Skills\n• SQL', [['java'], ['sql']]],
    ['Ideal candidate\n• A leader\nDesired Skills & Experience:\n• 3+ years of experience\n• Java', [['java'], []]],
    ['Requirements\n• Java\n• Nice to have, but not required:\n• SQL', [['java'], ['sql']]],
  ], skills);
  assert.equal(parseRequirements('Ideal candidate\n• A leader\nDesired Skills & Experience:\n• 3+ years of experience').minYears, 3);
});

test('years: gerunds, first figure vs alternatives, partial pref clauses', () => {
  for (const [s, want] of [
    ['2+ years supporting C-level executives', 2],
    ['3+ years administering firewalls', 3],
    ['1+ years in an outbound SDR role', 1],
    ['15+ years of experience, including 3-4 years of professional services', 15],
    ['7+ years of marketing experience, including 3+ years in growth', 7],
    ['4+ years of recruiting experience, with at least 3+ years focused on GTM', 4],
    ['2+ years supporting C-level executives or founders; startup experience strongly preferred', 2],
    ['2+ years of experience in sales, ideally in B2B software', 2],
    ['3-5 years of copywriting experience (agency background preferred)', 3],
    ['5-8 years of people management - food industry required (meat industry highly preferred)', 5],
    ['Minimum of 15 years of progressive pharmaceutical or biotechnology experience in technical development, including at least 5-8 years in manufacturing', 15],
    ['7+ years of experience with a BS or 5+ years with an MS', 5],
    ['2 years of experience in an office role, or 2-3 years of informal support', 2],
    ['6 years of experience, or at least 4 years with a degree', 4],
    ['Five years running a business', null],
    ['3+ years of Java experience', null],
  ]) assert.equal(parseRequirements(`Requirements\n• ${s}`).minYears, want, s);
});

test('parentheses and including', () => {
  run([
    ['Requirements\n• Java (Kubernetes a plus)', [['java'], ['kubernetes']]],
    ['Requirements\n• Docker, SQL (nice to have)', [['docker'], ['sql']]],
    ['Requirements\n• Expert SQL, including hands-on experience with Docker', [['sql', 'docker'], []]],
    ['Requirements\n• Cloud platforms including AWS', [[], ['aws']]],
  ], skills);
  assert.equal(parseRequirements('Requirements\n• Bachelor’s degree in accounting (CPA a plus)').degree, 'bachelor');
  assert.equal(parseRequirements('Requirements\n• Master’s degree (PhD preferred)').degree, 'master');
});
