import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileTitleFilter, classifyTitle } from '../../src/jobmatch/titles.js';

const rows = [
  [{ positive: ['engineer'] }, 'Software Engineer II', true],
  [{ positive: ['engineer'] }, 'Designer', false],
  [{ positive: ['ai'] }, 'AI Researcher', true],
  [{ positive: ['ai'] }, 'Maintenance Lead', false],
  [{ positive: ['qa'] }, 'QA Analyst', true],
  [{ positive: ['qa'] }, 'Sales Manager Qatar', false],
  [{ positive: ['word:sales'] }, 'Sales Rep', true],
  [{ positive: ['word:sales'] }, 'Presales Rep', false],
  [{ positive: ['stem:eng'] }, 'Lead Engineer', true],
  [{ positive: ['stem:eng'] }, 'Foreng Lead', false],
  [{ positive: ['engineering + manager'] }, 'Manager, Engineering', true],
  [{ positive: ['engineering + manager'] }, 'Engineering Manager', true],
  [{ positive: ['engineering + manager'] }, 'Engineering Lead', false],
  [{ positive: ['engineer'], negative: ['intern'] }, 'Engineer', true],
  [{ positive: ['engineer'], negative: ['intern'] }, 'Engineer Intern', false],
  [{ positive: ['engineer'], negative: ['alert unless manager | director'] }, 'Alert Engineer', false],
  [{ positive: ['engineer'], negative: ['alert unless manager | director'] }, 'Alert Engineer Manager', true],
  [{ positive: ['engineer'], negative: ['alert unless manager | director'] }, 'Alert Engineer Director', true],
  [{ positive: ['c++'] }, 'C++ Developer', true],
  [{ positive: ['c++'] }, 'C Developer', false],
  [{ positive: ['front end'] }, 'Front-End Dev', true],
  [{ positive: ['front end'] }, 'Front/End Dev', true],
  [{ positive: ['cafe'] }, 'Café Manager', true],
  [{ positive: [] }, 'Engineer', false],
  [{ positive: ['engineer'] }, null, false],
  [{ positive: ['engineer'] }, 5, false],
  [{ positive: ['engineer'] }, '', false],
];

test('compileTitleFilter syntax', () => {
  for (const [spec, title, expected] of rows) {
    assert.equal(compileTitleFilter(spec)(title), expected, `${JSON.stringify(spec)} on ${JSON.stringify(title)}`);
  }
});

test('classifyTitle returns an array and ignores odd input', () => {
  assert.ok(Array.isArray(classifyTitle('Software Engineer')));
  assert.deepEqual(classifyTitle(null), []);
});

test('classifyTitle on hand-labelled titles', (t) => {
  const rows = JSON.parse(readFileSync(new URL('./titles-labelled.json', import.meta.url), 'utf8'));
  const missed = [], wrong = [];
  for (const [title, required, allowed] of rows) {
    const found = classifyTitle(title);
    if (required.length && !found.some((id) => required.includes(id))) missed.push(title);
    else if (found.some((id) => !required.includes(id) && !allowed.includes(id))) wrong.push(title);
  }
  const missedShare = missed.length / rows.length;
  const cleanShare = 1 - (missed.length + wrong.length) / rows.length;
  t.diagnostic(`missed ${missedShare.toFixed(3)}, clean ${cleanShare.toFixed(3)} of ${rows.length}`);
  assert.ok(missedShare <= 0.06, `missed share too high:\n${missed.join('\n')}`);
  assert.ok(cleanShare >= 0.88, `clean share too low:\nmissed:\n${missed.join('\n')}\nwrong:\n${wrong.join('\n')}`);
});

const QA = ['qa_engineer', 'qa_automation', 'qa_manual', 'performance_tester', 'qa_lead', 'game_tester'];

test('keyword faults stay fixed', () => {
  const QA = ['qa_engineer', 'qa_automation', 'qa_manual', 'performance_tester', 'qa_lead'];
  const table = [
    [['Sales Reporting Analyst'], ['data_analyst'], ['account_executive']],
    [['Mechanical Technician'], ['field_technician'], []],
    [['Embedded DSP Engineer'], ['embedded'], ['social_worker']],
    [['Manuscript Editor', 'Promotions Editor', 'Geographic Editor'], ['editor_journalist'], []],
    [['Strategy Consultant, Customer & Product', 'Senior Consultant - Network Strategy'], ['management_consultant'], []],
    [['Barrel Room Associate'], [], ['fitness_coach']],
    [['Data Stewardship Lead', 'Land Development Director'], [], ['fundraising']],
    [['Product Manager, Onboarding'], ['product_manager'], ['implementation_specialist']],
    [['Product Manager, Logistics'], ['product_manager'], ['logistics']],
    [['Data Analyst, Fraud'], ['data_analyst'], ['fraud_aml']],
    [['Customer Success Manager, Restaurants'], ['customer_success'], ['hospitality']],
    [['Quality Engineer', 'Senior Quality Engineer'], ['quality_control'], QA],
    [['Supplier Quality Engineer', 'Quality Engineer, Mechanical', 'Senior Manufacturing Quality Engineer'], ['quality_control'], ['qa_engineer']],
    [['Quality Control Inspector'], ['quality_control'], ['qa_engineer']],
    [['Network Automation Engineer', 'Build Automation Engineer', 'Board Test Engineer'], [], QA],
    [['Dev Tester'], ['qa_manual'], []],
    [['Performance Testing Lead'], ['performance_tester'], []],
    [['IT Operations Engineer'], ['it_operations'], ['backend']],
    [['Developer Advocate'], ['developer_advocate'], ['backend']],
    [['QA Engineer, Network Security', 'Senior QA Engineer - Security Products'], ['qa_engineer'], ['security_engineer']],
    [['QA Engineer, Medical Devices Software', 'QA Analyst, Clinical Systems'], ['qa_engineer'], []],
    [['SDET, Network Platform', 'Senior SDET - Hardware Integration'], ['qa_automation'], []],
    [['Performance QA Engineer'], ['performance_tester'], []],
    [['Security Engineer, Identity Platform'], ['iam_engineer'], []],
    [['Program Manager, Sales'], ['program_manager'], []],
    [['Network Test Engineer', 'Hardware Test Engineer'], [], ['qa_engineer', 'qa_automation']],
  ];
  for (const [titles, required, forbidden] of table) for (const title of titles) {
    const found = classifyTitle(title);
    assert.ok(required.every((id) => found.includes(id)), `${title}: missing ${required} in ${found}`);
    assert.ok(!forbidden.some((id) => found.includes(id)), `${title}: forbidden in ${found}`);
  }
});

test('group qa is software testing only', () => {
  for (const title of ["Spacecraft Systems Integration & Test Engineer",
    "Manager, Spacecraft Systems Integration & Test",
    "Director, Payload Systems Integration & Test",
    "Payload Systems Integration & Test Engineer II",
    "Senior Environmental Test Engineer",
    "Aerospace Component Test Engineer",
    "PCBs Test Engineer (Aerospace)- Relocation Assistance",
    "Drivetrain Test Engineer",
    "Bilingual Field Quality Engineer (Fontana, CA)",
    "Senior Quality Engineer (GD&T)",
    "Senior Specialist, QA Operations (Temporary)",
    "Senior Director of Asset Quality Assurance",
    "Manager, EMEA FCC Monitoring & Testing",
    "Manager, FCC Monitoring & Testing, Asia",
    "Senior Manager, Operations Global Quality Assurance (KYC/TM/CS)",
    "Performance Engineer, Kernels",
    "Performance Engineer, Inference",
    "Machine Learning Performance Engineer",
    "CoDesign & NextGen Performance Engineer",
    "Principal Database Performance Engineer - Core Engineering (C++)",
    "Senior Cloud Performance Engineer",
    "Senior Software Engineer, Performance Engineering",
    "Test Engineer",
    "Quality Engineer",
    "Systems Test Engineer (I-III)",
    "Component Test Engineer (II-Senior)",
    "Spacecraft Test Engineering Intern (Summer 2027)",
    "Assembly, Integration & Test (AI&T) Lead",
    "Engineering Manager Test and Launch Site",
    "Senior Manager, Hardware Reliability & Test",
    "Senior Manager, Test Operations",
    "Technical Program Manager, On-Orbit Tests",
    "Operational Quality Assurance Manager",
    "Manager, Quality Assurance - Analytical and Client Services",
    "Senior Compliance Analyst, Financial Crime Compliance QA",
    "Legal & Policy Localization Tester – Website UAT",
    "Vehicle Performance Test Engineer"]) {
    const found = classifyTitle(title);
    assert.ok(!QA.some((id) => found.includes(id)), `${title}: qa role in ${found}`);
  }
  for (const title of ["Software Development Test Engineer - II",
    "QA Engineer - Core Database (remote)",
    "Performance QA Engineer",
    "Performance Testing Lead",
    "Principal Performance Test Engineer",
    "Dev Tester",
    "Senior Director, Software Development Engineer in Test",
    "SDET Manager",
    "Assoc. SDET",
    "Staff GPU Inference SDET",
    "Sr. Software Engineer in Test 資深軟體測試工程師",
    "AI Inference Core - Senior SDET, Release Integration Testing",
    "QA Automation Manager",
    "QA Manager",
    "Senior Software Test Engineer I (Contractor)",
    "Quality Assurance Analyst/Engineer (Remote @Colombia or @Mexico)",
    "Senior Software Quality Assurance Engineer and Tester",
    "QA Intern (Anti-Spoofing Testing)",
    "PRINCIPAL QA SW ENGINEER 10380-  Layer2/Layer3 Protocol Testing- Python |Data Center Networking",
    "Senior Software Engineer, Test",
    "Software Engineer Test - II",
    "Software Developer in Test II",
    "IT Test Automation Engineer",
    "QA Engineer, Network Security",
    "Senior SDET - Hardware Integration",
    "Mobile Test Engineer",
    "Test Manager",
    "Game Tester",
    "Lead QA Engineer"]) {
    const found = classifyTitle(title);
    assert.ok(QA.some((id) => found.includes(id)), `${title}: no qa role in ${found}`);
  }
  for (const [title, id] of [["Test Engineer","hardware_engineer"],["Drivetrain Test Engineer","hardware_engineer"],["Performance Engineer, Kernels","software_engineer"],["Quality Engineer","quality_control"],["Manager, Quality Assurance","quality_control"],["Network Test Engineer","network_engineer"]]) {
    assert.ok(classifyTitle(title).includes(id), `${title}: lost ${id}`);
  }
});
