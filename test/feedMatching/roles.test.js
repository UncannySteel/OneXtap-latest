// Role families from titles and skills (matching/roles.js) and role_families.json.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileSkills } from '../../matching/skills.js';
import { compileRoles, roleFamilies } from '../../matching/roles.js';

const read = (name) => JSON.parse(readFileSync(new URL(`../../matching/config/${name}`, import.meta.url), 'utf8'));
const skillsConfig = read('skills.json');
const rolesConfig = read('role_families.json');
const skills = compileSkills(skillsConfig);
const compiled = compileRoles(rolesConfig, skills);
const fam = (title, s = []) => roleFamilies({ title, skills: s }, compiled);

const ALL = ['backend', 'data_engineering', 'data_science_ml', 'devops_sre', 'frontend', 'fullstack', 'mobile', 'product_design', 'product_management', 'sdet_qa', 'security'];

test('the shipped config has all 11 families and the spec sdet_qa rules', () => {
  assert.deepEqual(Object.keys(rolesConfig.families).sort(), ALL);
  const q = rolesConfig.families.sdet_qa;
  for (const p of ['sdet', 'qa', 'quality assurance', 'quality engineer', 'test engineer', 'test automation', 'automation engineer', 'software engineer in test', 'test lead', 'qe']) {
    assert.ok(q.title_include.includes(p), p);
  }
  for (const p of ['qa manager clinical', 'quality assurance food', 'quality control']) assert.ok(q.title_exclude.includes(p), p);
  assert.deepEqual(rolesConfig.families.fullstack.implies, ['backend', 'frontend']);
  assert.equal(rolesConfig.min_hint_skills, 3);
  assert.equal(rolesConfig.max_hint_families, 2);
  assert.deepEqual(rolesConfig.generic_default, ['backend']);
  for (const t of ['software engineer', 'software developer', 'software development engineer', 'sde', 'swe', 'developer', 'programmer', 'member of technical staff', 'engineering manager', 'tech lead', 'technical lead', 'founding engineer', 'product engineer', 'forward deployed engineer', 'engineer']) {
    assert.ok(rolesConfig.generic_titles.includes(t), t);
  }
  assert.equal(rolesConfig.generic_titles.at(-1), 'engineer', 'plain engineer is the last resort');
  for (const t of ['sales', 'solutions', 'support', 'customer', 'field', 'hardware', 'mechanical', 'electrical', 'electronics', 'manufacturing', 'civil', 'chemical', 'structural', 'firmware', 'embedded', 'asic', 'fpga', 'silicon', 'rf', 'optical', 'thermal', 'facilities']) {
    assert.ok(rolesConfig.generic_exclude.some((p) => p.split(' ').includes(t)), `generic_exclude covers ${t}`);
  }
  assert.equal(compiled.families.size, 11);
});

test('typical titles per family', () => {
  const cases = {
    sdet_qa: ['QA Engineer', 'Senior SDET', 'Software Development Engineer in Test', 'Software Engineer in Test', 'Quality Assurance Analyst', 'Test Automation Engineer', 'Automation Engineer', 'Quality Engineer', 'QE Lead', 'Test Engineer II', 'Sr. QA/Test Engineer'],
    backend: ['Backend Engineer', 'Back-End Developer', 'Software Engineer, Backend', 'Java Developer', 'Python Engineer', 'Golang Developer', 'Go Engineer', '.NET Developer', 'Ruby on Rails Engineer', 'Distributed Systems Engineer', 'Senior Staff Software Engineer - Backend Platform'],
    frontend: ['Frontend Engineer', 'Front-End Developer', 'Software Engineer, Front End', 'UI Engineer', 'Web Developer', 'React Developer', 'JavaScript Engineer', 'Angular Developer', 'Senior TypeScript Engineer'],
    mobile: ['iOS Engineer', 'Android Developer', 'Software Engineer, iOS', 'Mobile Engineer', 'Senior Mobile Developer', 'React Native Developer', 'Flutter Developer', 'Staff Android Engineer'],
    devops_sre: ['DevOps Engineer', 'Site Reliability Engineer', 'SRE', 'Platform Engineer', 'Infrastructure Engineer', 'Cloud Engineer', 'Senior DevOps/SRE', 'Release Engineer', 'Software Engineer, Infrastructure', 'Systems Administrator'],
    data_engineering: ['Data Engineer', 'Senior Data Engineer', 'Analytics Engineer', 'ETL Developer', 'Big Data Engineer', 'Data Platform Engineer', 'Database Administrator', 'Data Architect', 'BI Developer'],
    data_science_ml: ['Data Scientist', 'Machine Learning Engineer', 'ML Engineer', 'Applied Scientist', 'Research Scientist, NLP', 'AI Engineer', 'MLOps Engineer', 'Data Analyst', 'Computer Vision Engineer', 'Senior Staff Machine Learning Engineer - Content Platform'],
    security: ['Security Engineer', 'Application Security Engineer', 'Cloud Security Engineer', 'Product Security Engineer', 'Penetration Tester', 'Security Analyst', 'Detection and Response Engineer, Threat', 'Information Security Engineer'],
    product_design: ['Product Designer', 'Senior UX Designer', 'UI Designer', 'UX Researcher', 'Staff Product Designer, Growth', 'Interaction Designer', 'Visual Designer', 'Design Manager', 'Head of Design', 'Content Designer'],
    product_management: ['Product Manager', 'Senior Product Manager', 'Associate Product Manager', 'Technical Product Manager', 'Group Product Manager', 'Product Owner', 'Director of Product', 'Head of Product', 'Staff Product Manager, Payments', 'Principal Product Manager'],
  };
  for (const [family, titles] of Object.entries(cases)) {
    for (const t of titles) assert.ok(fam(t).includes(family), `${t} -> ${family} (got ${fam(t)})`);
  }
});

test('title normalisation: punctuation, case and accents', () => {
  assert.deepEqual(fam('  SENIOR   QA/Test Engineer '), ['sdet_qa']);
  assert.deepEqual(fam('Front-End (React) Developer'), ['frontend']);
  assert.deepEqual(fam('Sécurité Security Engineer'), ['security']);
  assert.deepEqual(fam('Engineer - QA; Automation'), ['sdet_qa']);
  assert.deepEqual(fam('SRE|Platform'), ['devops_sre']);
  assert.deepEqual(fam('Software Engineer [Backend]'), ['backend']);
  assert.deepEqual(fam('Sdet'), ['sdet_qa']);
  assert.deepEqual(fam('Qa'), ['sdet_qa']);
});

test('phrases are whole-word: qa is not inside "aqua", sre is not inside "sres"', () => {
  assert.deepEqual(fam('Aqua Culture Manager'), []);
  assert.deepEqual(fam('Squad Lead'), []);
  assert.deepEqual(fam('Androids Lover'), []);
});

test('excludes block a family', () => {
  assert.deepEqual(fam('QA Manager, Clinical'), []);
  assert.deepEqual(fam('Quality Assurance Specialist, Food Safety'), []);
  assert.deepEqual(fam('Quality Assurance Food Scientist'), []);
  assert.deepEqual(fam('Quality Control Engineer'), [], 'vetoed, and generic_exclude keeps it out of the fallback');
  assert.deepEqual(fam('Quality Control Inspector'), []);
  assert.deepEqual(fam('Hardware Test Engineer'), []);
  assert.deepEqual(fam('Security Guard'), []);
  assert.deepEqual(fam('Security Officer'), []);
  assert.deepEqual(fam('Product Marketing Manager'), []);
});

test('product designer titles do not catch chip, ASIC, physical, interior or instructional design', () => {
  for (const t of ['ASIC Design Engineer', 'Chip Designer', 'Physical Design Engineer', 'Interior Designer', 'Instructional Designer', 'Industrial Designer', 'Mechanical Design Engineer', 'Hardware Designer', 'Fashion Designer', 'Digital Design Engineer', 'RTL Designer', 'Game Designer', 'Senior Exterior Designer, Robot Industrial Design', 'Learning Experience Designer', 'Software Engineering Manager - UX Platform']) {
    assert.ok(!fam(t).includes('product_design'), `${t} -> ${fam(t)}`);
  }
});

test('implies: fullstack also gets backend and frontend, backend alone does not get fullstack', () => {
  assert.deepEqual(fam('Full Stack Engineer'), ['backend', 'frontend', 'fullstack']);
  assert.deepEqual(fam('Senior Full-Stack Developer'), ['backend', 'frontend', 'fullstack']);
  assert.deepEqual(fam('Fullstack Engineer, Growth'), ['backend', 'frontend', 'fullstack']);
  assert.deepEqual(fam('Backend Engineer'), ['backend']);
  assert.deepEqual(fam('Frontend Engineer'), ['frontend']);
});

test('several families, unique and sorted', () => {
  assert.deepEqual(fam('Backend and Frontend Engineer'), ['backend', 'frontend']);
  assert.deepEqual(fam('Software Engineer in Test, Android'), ['mobile', 'sdet_qa']);
  assert.deepEqual(fam('Machine Learning Security Engineer'), ['data_science_ml', 'security']);
  const out = fam('Full Stack Backend Frontend Engineer');
  assert.deepEqual(out, [...new Set(out)].sort());
});

test('generic titles take families from the skills', () => {
  const many = (...ids) => ids;
  assert.deepEqual(fam('Software Engineer', many('react', 'typescript', 'css', 'html')), ['frontend']);
  assert.deepEqual(fam('Software Engineer', many('kubernetes', 'terraform', 'aws', 'docker')), ['devops_sre']);
  assert.deepEqual(fam('Software Engineer II', many('pytorch', 'machine_learning', 'python', 'llm')), ['data_science_ml']);
  assert.deepEqual(fam('Senior Software Developer', many('ios', 'swift', 'swiftui')), ['mobile']);
  assert.deepEqual(fam('Engineering Manager', many('spark', 'airflow', 'dbt', 'sql')), ['data_engineering']);
  assert.deepEqual(fam('SDE', many('selenium', 'cypress', 'playwright')), ['sdet_qa']);
  assert.deepEqual(fam('Member of Technical Staff', many('owasp', 'penetration_testing', 'threat_modeling')), ['security']);
  assert.deepEqual(fam('Founding Engineer', many('java', 'spring_boot', 'postgresql')), ['backend']);
  assert.deepEqual(fam('Forward Deployed Engineer', many('react', 'css', 'html', 'java', 'spring_boot', 'postgresql', 'mysql')), ['backend', 'frontend']);
});

test('generic titles: at most max_hint_families, best first; below the minimum falls to the default', () => {
  const s = ['react', 'css', 'html', 'javascript', 'java', 'spring_boot', 'postgresql', 'ios', 'swift', 'swiftui'];
  const out = fam('Software Engineer', s);
  assert.equal(out.length, 2);
  assert.deepEqual(out, ['backend', 'frontend']);
  assert.deepEqual(fam('Software Engineer', ['react', 'css']), ['backend'], 'two hints are below the minimum');
  assert.deepEqual(fam('Software Engineer', []), ['backend']);
  assert.deepEqual(fam('Software Engineer'), ['backend']);
  assert.deepEqual(fam('Software Engineer', 'not an array'), ['backend']);
  assert.deepEqual(fam('Engineer', ['unknown_skill_a', 'unknown_skill_b', 'unknown_skill_c']), ['backend']);
});

test('a titled family wins over skills', () => {
  assert.deepEqual(fam('Frontend Engineer', ['kubernetes', 'terraform', 'aws', 'docker']), ['frontend']);
  assert.deepEqual(fam('Data Scientist', ['react', 'css', 'html']), ['data_science_ml']);
});

test('generic_exclude blocks non-software engineering', () => {
  for (const t of ['Sales Engineer', 'Mechanical Engineer', 'Solutions Engineer', 'Solutions Architect', 'Support Engineer', 'Technical Support Engineer', 'Customer Engineer', 'Field Engineer', 'Hardware Engineer', 'Electrical Engineer', 'Electronics Engineer', 'Manufacturing Engineer', 'Civil Engineer', 'Chemical Engineer', 'Structural Engineer', 'Firmware Engineer', 'Embedded Software Engineer', 'ASIC Engineer', 'FPGA Engineer', 'Silicon Engineer', 'RF Engineer', 'Optical Engineer', 'Thermal Engineer', 'Facilities Engineer', 'Network Engineer', 'Data Center Engineer']) {
    assert.deepEqual(fam(t, ['python', 'aws', 'sql', 'java']), [], t);
  }
});

test('"network" blocks only network-engineering titles, not "Software Engineer, Network ..."', () => {
  assert.deepEqual(fam('Software Engineer, Network Performance & Reliability'), ['backend']);
  assert.deepEqual(fam('Network Engineer'), []);
  assert.deepEqual(fam('Senior Network Architect'), []);
});

test('non-engineering titles get no family', () => {
  for (const t of ['Account Executive', 'Recruiter', 'Sales Development Representative', 'Customer Success Manager', 'Office Manager', 'Executive Assistant', 'Accountant', 'Marketing Manager', 'Product Marketing Manager', 'Technical Program Manager', 'Legal Counsel', 'Financial Analyst', 'Content Writer', 'Nurse Practitioner', 'Barista']) {
    assert.deepEqual(fam(t, ['python', 'aws', 'sql', 'java']), [], t);
  }
});

test('odd input gives []', () => {
  for (const v of [undefined, null, 5, {}, [], '', '   ', '/// ---']) assert.deepEqual(roleFamilies({ title: v, skills: [] }, compiled), []);
  assert.deepEqual(roleFamilies(undefined, compiled), []);
  assert.deepEqual(roleFamilies(null, compiled), []);
  assert.deepEqual(roleFamilies({ title: 'Backend Engineer' }, null), []);
  assert.deepEqual(roleFamilies({ title: 'Backend Engineer', skills: null }, compiled), ['backend']);
});

test('compileRoles rejects a malformed config with the file name', () => {
  const bad = (mutate, pattern) => {
    const cfg = structuredClone(rolesConfig);
    mutate(cfg);
    assert.throws(() => compileRoles(cfg, skills), pattern);
  };
  assert.doesNotThrow(() => compileRoles(structuredClone(rolesConfig), skills));
  assert.throws(() => compileRoles(null, skills), /role_families\.json/);
  assert.throws(() => compileRoles(structuredClone(rolesConfig), null), /role_families\.json.*compiled skills/);
  bad((c) => delete c.version, /role_families\.json.*version/);
  bad((c) => (c.version = 'x'), /version/);
  bad((c) => (c.families = {}), /families/);
  bad((c) => (c.families = []), /families/);
  bad((c) => (c.families.Bad_Id = c.families.backend), /snake_case/);
  bad((c) => delete c.families.backend.label, /label/);
  bad((c) => delete c.families.backend.target_title, /role_families\.json.*backend.*target_title/);
  bad((c) => (c.families.backend.target_title = ''), /target_title/);
  bad((c) => (c.families.backend.target_title = '  '), /target_title/);
  bad((c) => (c.families.backend.target_title = 7), /target_title/);
  bad((c) => (c.families.backend.target_title = 'x'.repeat(81)), /target_title/);
  bad((c) => (c.families.backend.title_include = []), /title_include/);
  bad((c) => (c.families.backend.title_include = ['ok', '']), /title_include/);
  bad((c) => (c.families.backend.title_include = ['ok', 7]), /title_include/);
  bad((c) => (c.families.backend.title_exclude = 'x'), /title_exclude/);
  bad((c) => (c.families.fullstack.implies = ['nonsense']), /implies unknown family "nonsense"/);
  bad((c) => (c.families.fullstack.implies = ['fullstack']), /implies itself/);
  bad((c) => (c.families.fullstack.implies = 'backend'), /implies/);
  bad((c) => (c.generic_titles = []), /generic_titles/);
  bad((c) => delete c.generic_titles, /generic_titles/);
  bad((c) => (c.skill_hints.nonsense = []), /unknown family "nonsense"/);
  bad((c) => (c.skill_hints.backend = ['not_a_skill']), /unknown skill "not_a_skill"/);
  bad((c) => (c.skill_hints.backend = 'java'), /skill_hints\.backend/);
  bad((c) => delete c.skill_hints, /skill_hints/);
  bad((c) => (c.min_hint_skills = 0), /min_hint_skills/);
  bad((c) => (c.max_hint_families = 1.5), /max_hint_families/);
  bad((c) => (c.generic_default = ['nonsense']), /generic_default names unknown family/);
  bad((c) => delete c.generic_default, /generic_default/);
});

test('a vetoed family match still falls back to the generic title rule', () => {
  // "privacy" is not a security exclude, so this one is security outright.
  assert.deepEqual(fam('Software Engineer, Security, Privacy'), ['security']);
  // Vetoed by product_design's "engineering" exclude, then generic.
  assert.deepEqual(fam('Manager, Software Engineering - UX Platform', ['react', 'typescript', 'css', 'javascript']), ['frontend']);
  // Marketing in a software title is a domain, not a reason to drop it.
  assert.deepEqual(fam('Senior Software Engineer, Marketing Technology'), ['backend']);
  assert.deepEqual(fam('Hardware Test Engineer'), []);
});

test('exclude_all: customer-facing engineering roles get no family', () => {
  for (const t of ['Specialist Solutions Architect (Security)', 'MLOps Field Engineer', 'Support Engineer, AI & Automations',
    'Data Engineering Solutions Specialist', 'Senior Customer Engineer AI', 'Solution Engineering Manager (Acquisition)', 'Sales Engineer']) {
    assert.deepEqual(fam(t, ['python', 'kubernetes', 'terraform', 'spark', 'airflow']), [], t);
  }
  // Not customer-facing: unaffected.
  assert.deepEqual(fam('Data Engineer'), ['data_engineering']);
  assert.ok(fam('Forward Deployed Engineer', ['java', 'spring_boot', 'postgresql']).includes('backend'));
});

test('every shipped family has a target_title of at most 80 characters (version 3)', () => {
  assert.equal(rolesConfig.version, 3);
  for (const [id, f] of Object.entries(rolesConfig.families)) {
    assert.ok(typeof f.target_title === 'string' && f.target_title.trim() && f.target_title.length <= 80, id);
  }
  assert.equal(rolesConfig.families.sdet_qa.target_title, 'QA Automation Engineer / SDET');
  assert.equal(rolesConfig.families.data_science_ml.target_title, 'Data Scientist / Machine Learning Engineer');
});
