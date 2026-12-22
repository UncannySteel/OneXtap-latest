// Skill extraction (src/jobmatch/skills.js) and the shipped data/skills.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { extractSkills, findSkills, skillLabel } from '../../src/jobmatch/skills.js';
import { SKILLS } from '../../src/jobmatch/data/skills.js';

const x = extractSkills;
const has = (text, id) => x(text).includes(id);

const FAMILIES_CATEGORIES = ['testing', 'backend', 'frontend', 'mobile', 'devops', 'data', 'ml', 'security', 'design', 'product'];

test('the data has at least 400 skills and covers every family', () => {
  assert.ok(SKILLS.length >= 400, `${SKILLS.length} skills`);
  const categories = new Set(SKILLS.map((s) => s.category));
  for (const c of FAMILIES_CATEGORIES) assert.ok(categories.has(c), `category ${c}`);
});

test('ids are snake_case and unique; label, category and at least one form are present', () => {
  const seen = new Set();
  for (const s of SKILLS) {
    assert.match(s.id, /^[a-z][a-z0-9_]*$/);
    assert.ok(!seen.has(s.id), `duplicate id ${s.id}`);
    seen.add(s.id);
    assert.ok(s.label?.trim(), `${s.id} label`);
    assert.ok(s.category?.trim(), `${s.id} category`);
    assert.ok(s.synonyms.length + (s.exact ?? []).length + (s.context ?? []).length > 0, `${s.id} has no forms`);
    for (const t of s.context ?? []) assert.match(t, /^[A-Za-z]{1,6}$/, `${s.id} context token`);
  }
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
    const skill = SKILLS.find((s) => s.id === id);
    assert.ok(skill, `skill ${id}`);
    for (const syn of synonyms) assert.ok(skill.synonyms.includes(syn), `${id} lists "${syn}"`);
  }
  for (const syn of ['selenium', 'selenium webdriver', 'webdriver', 'rest assured', 'rest-assured', 'cucumber', 'gherkin', 'github actions']) {
    assert.ok(x(`We use ${syn}.`).length > 0, syn);
  }
});

test('words that are English are not plain synonyms', () => {
  const banned = new Set(['rest', 'api', 'node', 'spring', 'express', 'chef', 'linear', 'notion', 'excel', 'sketch', 'helm', 'go', 'c', 'r']);
  for (const s of SKILLS) {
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
  for (const v of [undefined, null, 5, {}, [], true, '']) assert.deepEqual(extractSkills(v), []);
  assert.doesNotThrow(() => extractSkills('İstanbul 😀 ß python'));
  assert.deepEqual(extractSkills('İstanbul Python'), ['python']);
  assert.doesNotThrow(() => extractSkills('a'.repeat(400000)));
});

test('KPI, product marketing and Swift-paced are not OKRs, go-to-market or Swift', () => {
  assert.deepEqual(x('KPI'), []);
  assert.deepEqual(x('track KPIs'), []);
  assert.deepEqual(x('OKRs'), ['okrs']);
  assert.deepEqual(x('product marketing'), []);
  assert.deepEqual(x('go-to-market'), ['go_to_market']);
  assert.deepEqual(x('Swift-paced'), []);
  assert.deepEqual(x('Swift - paced team'), []);
  assert.deepEqual(x('Swift'), ['swift']);
});

test('skillLabel gives the label, or the id when unknown', () => {
  assert.equal(skillLabel('react_native'), 'React Native');
  assert.equal(skillLabel('no_such_skill'), 'no_such_skill');
});

test('findSkills returns accepted matches in text order with their positions', () => {
  const text = 'We use C++, Java and React Native; Go to market plan. Python, Go.';
  const found = findSkills(text);
  assert.deepEqual(
    found.map((m) => [text.slice(m.start, m.end), ...m.ids]),
    [['C++', 'cpp'], ['Java', 'java'], ['React Native', 'react_native'], ['Go to market', 'go_to_market'], ['Python', 'python'], ['Go', 'go']],
  );
  assert.deepEqual(findSkills(''), []);
  assert.deepEqual(findSkills(null), []);
});

test('no phrase is listed under two skills, except the known pairs', () => {
  const allowed = new Set(['c/c++', 'iam roles']); // deliberate (c, cpp) and older (aws, iam)
  const owner = new Map();
  for (const s of SKILLS) {
    for (const f of [...s.synonyms, ...(s.exact ?? [])]) {
      const k = f.toLowerCase().replace(/[\s-]+/g, ' ');
      if (owner.has(k) && owner.get(k) !== s.id && !allowed.has(k)) assert.fail('"' + k + '" under ' + owner.get(k) + ' and ' + s.id);
      owner.set(k, s.id);
    }
  }
});

const ADS = [
  ['Hit quota as an Account Executive using HubSpot, Outreach.io and Gong; run cold calls and MEDDIC discovery.', ['cold_calling', 'gong', 'hubspot', 'outreach_salesloft', 'quota_attainment', 'sales_methodology']],
  ['Own a sales territory and build pipeline through lead generation and upselling.', ['lead_generation', 'territory_management', 'upselling']],
  ['Negotiation and key account management for B2B sales.', ['account_management', 'b2b_sales', 'negotiation']],
  ['Respond to RFPs and deliver product demos to prospects.', ['product_demos', 'rfp_response']],
  ['CRM and RevOps with Salesloft.', ['crm', 'outreach_salesloft', 'revenue_operations']],
  ['Cashier: POS systems, cash handling and visual merchandising.', ['cash_handling', 'merchandising', 'point_of_sale']],
  ['Customer success manager running QBRs, tracking NPS and reducing churn in Gainsight.', ['customer_retention', 'customer_success', 'gainsight', 'nps_csat', 'qbr']],
  ['Tier 2 support agent using Zendesk, live chat and a knowledge base; ITIL knowledge.', ['itil', 'knowledge_base', 'live_chat', 'technical_support', 'zendesk']],
  ['Call center agent handling escalations.', ['call_center', 'escalation_management']],
  ['Run SEO, SEM and Google Ads campaigns; report in Google Analytics.', ['google_ads', 'google_analytics', 'sem', 'seo']],
  ['Email marketing in Klaviyo and Mailchimp plus Braze lifecycle campaigns.', ['braze', 'email_marketing', 'klaviyo', 'lifecycle_marketing', 'mailchimp']],
  ['Content marketing and copywriting for a Shopify and WordPress store.', ['content_marketing', 'copywriting', 'shopify', 'wordpress']],
  ['Product marketing manager owning positioning and messaging.', ['positioning_messaging', 'product_marketing']],
  ['Social media management, influencer marketing and photography.', ['influencer_marketing', 'photography', 'social_media']],
  ['Public relations and media relations; write press releases.', ['public_relations']],
  ['Video editing in Final Cut Pro and video production.', ['video_editing', 'video_production']],
  ['CPA with GAAP and SOX experience; month-end close, AP/AR and FP&A.', ['accounts_payable', 'cpa', 'fpa', 'gaap', 'month_end_close', 'sox']],
  ['Build financial models with DCF and LBO analysis; M&A and due diligence.', ['due_diligence', 'financial_modeling', 'mergers_acquisitions']],
  ['Prepare tax returns and corporate tax provisions in QuickBooks.', ['quickbooks', 'tax']],
  ['Payroll processing in ADP Workforce Now with bank reconciliation.', ['adp', 'payroll', 'reconciliation']],
  ['Credit analysis and underwriting for commercial lending.', ['credit_analysis', 'lending', 'underwriting']],
  ['KYC, anti-money laundering and transaction monitoring.', ['kyc_aml']],
  ['Full-cycle recruiting using LinkedIn Recruiter and Boolean search.', ['boolean_search', 'linkedin_recruiter', 'recruiting']],
  ['HRIS and benefits administration in BambooHR; employee relations.', ['bamboohr', 'benefits_administration', 'employee_relations', 'hris']],
  ['SHRM-CP preferred; compensation analysis and workforce planning.', ['compensation', 'shrm', 'workforce_planning']],
  ['Instructional design with Articulate Storyline for our LMS; train the trainer sessions.', ['instructional_design', 'lms', 'training_delivery']],
  ['PMP-certified project manager skilled in Lean Six Sigma and process improvement.', ['lean_six_sigma', 'pmp', 'process_improvement', 'project_management']],
  ['Supply chain and logistics: inventory control, demand planning, procurement.', ['demand_planning', 'inventory_management', 'logistics', 'procurement', 'supply_chain']],
  ['Warehouse operations: forklift, pick and pack, shipping and receiving; OSHA.', ['forklift', 'order_fulfillment', 'osha', 'warehouse_management']],
  ['CDL-A driver; dispatcher coordinates fleet management.', ['cdl', 'dispatching', 'fleet_management']],
  ['Executive assistant: calendar management, travel coordination, Microsoft Office and PowerPoint.', ['calendar_management', 'ms_office', 'powerpoint', 'travel_coordination']],
  ['Quality control under ISO 9001 and GMP with HACCP.', ['gmp', 'haccp', 'iso_9001', 'quality_control']],
  ['Design in AutoCAD, SolidWorks and Revit; BIM.', ['autocad', 'bim', 'revit', 'solidworks']],
  ['PLC programming and SCADA; CNC machining; welding.', ['cnc_machining', 'control_systems', 'plc', 'welding']],
  ['PCB design in Altium, soldering, FPGA and Verilog.', ['fpga', 'pcb_design', 'soldering', 'verilog']],
  ['HVAC technician with EPA 608; plumbing and electrical systems; preventive maintenance.', ['electrical_systems', 'hvac', 'plumbing', 'preventive_maintenance']],
  ['Contract drafting, litigation and legal research on Westlaw.', ['contract_drafting', 'legal_research', 'litigation']],
  ['Privacy counsel for GDPR compliance and CCPA compliance; regulatory compliance.', ['privacy_law', 'regulatory_compliance']],
  ['RN license, BLS, medication administration, EHR charting in Epic; HIPAA compliance.', ['bls_cpr', 'electronic_health_records', 'hipaa', 'medication_administration', 'registered_nurse']],
  ['Medical billing and coding with ICD-10 and CPT codes.', ['medical_billing_coding']],
  ['Clinical research under good clinical practice.', ['clinical_trials', 'good_clinical_practice']],
  ['Lab: PCR, cell culture, flow cytometry, HPLC, NGS.', ['cell_culture', 'chromatography', 'flow_cytometry', 'pcr', 'sequencing_ngs']],
  ['BCBA using applied behavior analysis; crisis intervention.', ['aba_therapy', 'crisis_intervention']],
  ['Teacher with lesson planning, curriculum development and special education.', ['curriculum_development', 'teaching']],
  ['Line cook with ServSafe food handler card; menu planning.', ['cooking', 'food_safety']],
  ['Fundraising: major gifts, donor stewardship; grant writing.', ['fundraising', 'grant_writing']],
  ['Translation services using Trados; fluent in Spanish; French speaker.', ['french', 'spanish', 'translation']],
  ['Technical writer building user manuals in MadCap Flare.', ['technical_writing']],
  ['Bilingual German, native Japanese speaker; Hindi (fluent).', ['german', 'hindi', 'japanese']],
];

test('non-tech job ads give the expected skills', () => {
  for (const [text, ids] of ADS) assert.deepEqual([...x(text)].sort(), ids, text);
});

test('benefits, EEO and boilerplate sentences extract nothing', () => {
  for (const text of [
    'We offer health insurance, dental insurance, 401(k) matching and paid parental leave.',
    'Compensation range: $90,000-$120,000.',
    'Our recruiting team will review your application.',
    'We use AI tools in our interviewing process.',
    'We may use AI tools in our recruiting and interview process.',
    'Equal opportunity employer.',
    'Candidates must pass a background check.',
    'Flexible scheduling and generous benefits.',
    'Tax credits and commuter benefits available.',
    'You will receive a relocation and onboarding package.',
    'Some travel required (up to 10%).',
    'German office in Berlin',
    'French market',
    'Visa sponsorship is not available.',
    'Applications are managed in Greenhouse, Lever or Ashby.',
    'Teaching hospital affiliation.',
    'Please review our audit trail policy.',
    'Our payroll provider is ADP.',
    'Outreach to the community',
    'Follow us on social media for updates.',
    'Check your billing statements and collections policy.',
    'Learning and development budget and annual performance reviews.',
    'Join our payroll team and enjoy sourcing opportunities.',
    'We value teamwork, communication and leadership.',
    'Closing the deal requires strong outreach.',
    'Information security training is mandatory.',
    'A Series C e-commerce platform backed by venture capital.',
    'Epic Games is hiring.',
    'Join our Executive Chef team; ask Cristina Cordova.',
    'Send push notifications.',
    'Support payment processing.',
    'Virtual mental health counseling is covered.',
  ]) assert.deepEqual(x(text), [], text);
});
