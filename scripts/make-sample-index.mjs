import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync, readdirSync, rmSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ROLES } from '../src/jobmatch/index.js';

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web/public/jobs-index-sample');
const generatedAt = '2026-12-11T06:00:00.000Z';

const ROLE_GROUP = Object.fromEntries(ROLES.map((r) => [r.id, r.group]));

const ATS = {
  'Northwind Labs': 'greenhouse', 'Bluefin Systems': 'lever', 'Quillstone Software': 'ashby', 'Harbor Analytics': 'greenhouse',
  'Tidewater Health': 'lever', 'Pinecrest Cloud': 'ashby', 'Marlowe Payments': 'greenhouse', 'Ironleaf Robotics': 'lever',
  'Cobalt Orchard': 'ashby', 'Lumen Freight': 'greenhouse',
};

// [company, title, loc, countries, remote, posted, level, roles, req, pref, minYears, degree]
const ROWS = [
  ['Northwind Labs', 'Senior QA Automation Engineer', 'London, UK', ['GB'], 'hybrid', '2026-12-08', 'senior', ['qa_automation'], ['selenium', 'java', 'api_testing'], [], 5, 'bachelor'],
  ['Bluefin Systems', 'QA Engineer', 'Austin, TX, USA', ['US'], 'onsite', '2026-12-01', 'mid', ['qa_automation'], ['playwright', 'typescript'], ['cypress'], 3, 'bachelor'],
  ['Quillstone Software', 'Manual QA Tester', 'Pune, India', ['IN'], 'onsite', '2026-11-20', 'junior', ['qa_manual'], ['manual_testing', 'jira'], [], 1, null],
  ['Harbor Analytics', 'Performance Test Engineer', 'Remote', [], 'remote', '2026-12-05', 'senior', ['performance_tester'], ['jmeter', 'api_testing'], ['prometheus'], 6, 'bachelor'],
  ['Tidewater Health', 'QA Lead', 'Toronto, Canada', ['CA'], 'hybrid', '2026-11-15', 'manager', ['qa_automation'], ['selenium', 'python'], ['ci_cd'], 8, 'bachelor'],
  ['Pinecrest Cloud', 'Software Development Engineer in Test', 'Berlin, Germany', ['DE'], 'hybrid', '2026-12-10', 'mid', ['qa_automation', 'backend'], ['java', 'selenium', 'postgresql'], ['docker'], 4, 'bachelor'],
  ['Marlowe Payments', 'QA Analyst', 'Bengaluru, India', ['IN'], 'hybrid', '2026-10-22', 'junior', ['qa_manual'], [], ['sql'], null, null],
  ['Ironleaf Robotics', 'Test Automation Engineer', 'Munich, Germany', ['DE'], 'onsite', '2026-11-28', 'mid', ['qa_automation'], ['python', 'api_testing'], ['docker'], 3, 'bachelor'],
  ['Cobalt Orchard', 'Staff QA Engineer', 'Remote', [], 'remote', '2026-12-02', 'staff', ['qa_automation'], ['playwright', 'typescript', 'ci_cd'], [], 7, 'bachelor'],
  ['Lumen Freight', 'Principal Performance Engineer', 'Chicago, IL, USA', ['US'], 'hybrid', '2026-10-18', 'principal', ['performance_tester', 'backend'], ['jmeter', 'java'], [], 10, 'master'],
  ['Northwind Labs', 'QA Intern', 'London, UK', ['GB'], 'onsite', '2026-11-25', 'intern', ['qa_manual'], [], ['selenium'], null, null],
  ['Northwind Labs', 'Senior QA Automation Engineer', 'Austin, TX, USA', ['US'], 'onsite', '2026-11-29', 'senior', ['qa_automation'], ['selenium', 'java', 'api_testing'], [], 5, 'bachelor'],
  ['Quillstone Software', 'Backend Engineer', 'San Francisco, CA, USA', ['US'], 'hybrid', '2026-12-09', 'mid', ['backend'], ['go', 'postgresql', 'aws'], ['kubernetes'], 4, 'bachelor'],
  ['Pinecrest Cloud', 'Frontend Engineer', 'London, UK', ['GB'], 'hybrid', '2026-12-03', 'mid', ['frontend'], ['react', 'typescript'], ['graphql'], 3, null],
  ['Marlowe Payments', 'Full Stack Engineer', 'Remote', [], 'remote', '2026-11-30', 'senior', ['fullstack'], ['nodejs', 'react', 'postgresql'], ['aws'], 6, 'bachelor'],
  ['Ironleaf Robotics', 'Mobile Engineer', 'Bangalore, India', ['IN'], 'hybrid', '2026-11-12', 'mid', ['mobile'], ['kotlin', 'swift'], ['react_native'], 3, 'bachelor'],
  ['Cobalt Orchard', 'DevOps Engineer', 'Vancouver, Canada', ['CA'], 'hybrid', '2026-12-06', 'senior', ['devops'], ['kubernetes', 'terraform', 'aws'], ['python'], 5, null],
  ['Lumen Freight', 'Staff Backend Engineer', 'Berlin, Germany', ['DE'], 'hybrid', '2026-11-22', 'staff', ['backend'], ['java', 'postgresql', 'kafka'], ['kubernetes'], 8, 'bachelor'],
  ['Northwind Labs', 'Engineering Manager', 'New York, NY, USA', ['US'], 'hybrid', '2026-10-30', 'manager', ['backend'], ['java', 'people_management'], ['aws'], 10, 'master'],
  ['Harbor Analytics', 'Junior Frontend Developer', 'Mumbai, India', ['IN'], 'onsite', null, 'junior', ['frontend'], ['javascript', 'react'], [], 1, null],
  ['Tidewater Health', 'Principal Engineer', null, [], 'unknown', '2026-12-04', 'principal', ['backend'], ['java', 'distributed_systems'], ['go'], 10, null],
  ['Bluefin Systems', 'Backend Engineer, Data Platform', 'Munich, Germany', ['DE'], 'hybrid', '2026-12-07', 'senior', ['backend', 'data_engineer'], ['python', 'spark', 'sql'], [], 5, 'bachelor'],
  ['Harbor Analytics', 'Data Analyst', 'Manchester, UK', ['GB'], 'hybrid', '2026-12-01', 'mid', ['data_analyst'], ['sql', 'tableau'], ['python'], 2, 'bachelor'],
  ['Quillstone Software', 'Data Engineer', 'Remote', [], 'remote', '2026-11-18', 'senior', ['data_engineer'], ['sql', 'python', 'spark'], ['airflow'], 5, 'bachelor'],
  ['Tidewater Health', 'Data Scientist', 'Toronto, Canada', ['CA'], 'onsite', '2026-10-25', 'senior', ['data_scientist'], ['python', 'machine_learning', 'sql'], ['spark'], 7, 'phd'],
  ['Marlowe Payments', 'Junior Data Analyst', 'Chennai, India', ['IN'], 'onsite', '2026-11-27', 'junior', ['data_analyst'], ['sql', 'excel'], ['tableau'], null, 'bachelor'],
  ['Pinecrest Cloud', 'Analytics Intern', 'Seattle, WA, USA', ['US'], 'hybrid', '2026-12-10', 'intern', ['data_analyst'], ['sql'], ['python'], null, null],
  ['Ironleaf Robotics', 'Account Executive', 'Chicago, IL, USA', ['US'], 'onsite', '2026-12-02', 'mid', ['account_executive'], ['salesforce', 'b2b_sales', 'negotiation'], ['hubspot'], 3, 'bachelor'],
  ['Cobalt Orchard', 'Sales Development Representative', 'Austin, TX, USA', ['US'], 'onsite', '2026-12-08', 'junior', ['sdr'], ['cold_calling', 'hubspot'], [], 1, null],
  ['Lumen Freight', 'Senior Account Manager', 'London, UK', ['GB'], 'hybrid', '2026-11-14', 'senior', ['account_manager'], ['salesforce', 'negotiation'], ['b2b_sales'], 6, 'bachelor'],
  ['Northwind Labs', 'Enterprise Account Executive', 'Toronto, Canada', ['CA'], 'hybrid', '2026-10-20', 'senior', ['account_executive'], ['b2b_sales', 'salesforce', 'negotiation'], [], 7, 'bachelor'],
  ['Bluefin Systems', 'Sales Manager', 'Remote', [], 'remote', '2026-12-05', 'manager', ['account_executive'], ['b2b_sales', 'people_management'], ['salesforce'], 8, null],
  ['Quillstone Software', 'Sales Development Representative', 'Hyderabad, India', ['IN'], 'onsite', '2026-11-11', 'junior', ['sdr'], ['cold_calling'], ['hubspot'], null, null],
  ['Harbor Analytics', 'Account Manager', 'Frankfurt, Germany', ['DE'], 'hybrid', '2026-11-24', 'mid', ['account_manager'], ['hubspot', 'negotiation'], [], 3, null],
  ['Tidewater Health', 'Product Designer', 'Berlin, Germany', ['DE'], 'hybrid', '2026-12-03', 'mid', ['product_designer'], ['figma', 'prototyping'], ['user_research'], 4, null],
  ['Pinecrest Cloud', 'Product Manager', 'London, UK', ['GB'], 'hybrid', '2026-11-26', 'senior', ['product_manager'], ['product_roadmap', 'sql'], ['saas_b2b'], 6, 'bachelor'],
  ['Marlowe Payments', 'Customer Success Manager', 'New York, NY, USA', ['US'], 'hybrid', '2026-12-09', 'mid', ['customer_success'], ['customer_onboarding', 'salesforce'], ['sql'], 3, null],
  ['Ironleaf Robotics', 'Customer Support Specialist', 'Remote', [], 'remote', '2026-11-19', 'junior', ['customer_support'], ['zendesk'], [], null, null],
  ['Cobalt Orchard', 'Product Marketing Manager', 'Vancouver, Canada', ['CA'], 'hybrid', '2026-10-28', 'senior', ['product_marketing'], ['positioning_messaging', 'copywriting'], ['sql'], 5, 'bachelor'],
  ['Lumen Freight', 'Financial Analyst', 'Chicago, IL, USA', ['US'], 'onsite', '2026-11-16', 'mid', ['financial_analyst'], ['excel', 'financial_modeling'], ['sql'], 3, 'bachelor'],
  ['Northwind Labs', 'Technical Recruiter', 'London, UK', ['GB'], 'hybrid', '2026-12-10', 'mid', ['recruiter'], ['sourcing'], [], 2, null],
  ['Bluefin Systems', 'Office Manager', 'Austin, TX, USA', ['US'], 'onsite', '2026-11-23', null, [], [], [], null, null],
  ['Harbor Analytics', 'Operations Coordinator', null, [], 'unknown', null, 'junior', [], ['excel'], [], null, null],
  ['Quillstone Software', 'Legal Counsel', 'London, UK', ['GB'], 'hybrid', '2026-10-15', 'senior', [], [], [], 7, null],
];

const uuid = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

const jobs = ROWS.map(([company, title, loc, countries, remote, posted, level, roles, req, pref, minYears, degree], i) => {
  const ats = ATS[company];
  const slug = company.toLowerCase().replace(/ /g, '-');
  const externalId = ats === 'greenhouse' ? String(4100000 + i) : uuid(i);
  const groups = roles.length ? [...new Set(roles.map((r) => ROLE_GROUP[r]))] : ['other'];
  return {
    id: `${ats}:${slug}:${externalId}`, ats, slug, externalId, company, title,
    url: ats === 'greenhouse' ? `https://boards.greenhouse.io/${slug}/jobs/${externalId}`
      : ats === 'lever' ? `https://jobs.lever.co/${slug}/${externalId}`
        : `https://jobs.ashbyhq.com/${slug}/${externalId}`,
    loc, countries, remote, posted, level, roles, groups, req, pref, minYears, degree,
    hash: createHash('sha256').update(title + '\n' + (loc || '')).digest('hex'),
  };
});

const writeAtomic = (name, data) => {
  const final = path.join(outDir, name);
  writeFileSync(final + '.tmp', data);
  renameSync(final + '.tmp', final);
};

mkdirSync(outDir, { recursive: true });
const byGroup = {};
for (const job of jobs) for (const g of job.groups) (byGroup[g] ||= []).push(job);

const groups = {};
for (const [group, list] of Object.entries(byGroup)) {
  const file = `jobs-${group}.json.gz`;
  writeAtomic(file, gzipSync(JSON.stringify({ version: 1, generatedAt, group, jobs: list })));
  groups[group] = { file, count: list.length, bytes: statSync(path.join(outDir, file)).size };
}
for (const f of readdirSync(outDir)) {
  if (/^jobs-.*\.json\.gz$/.test(f) && !Object.values(groups).some((g) => g.file === f)) rmSync(path.join(outDir, f));
}

const boards = new Set(jobs.map((j) => `${j.ats}:${j.slug}`)).size;
const manifest = {
  version: 1, generatedAt, extractorVersion: 'sample', rolesVersion: 1, groups,
  totals: { jobs: jobs.length, boards, boardsOk: boards, boardsFailed: 0 },
};
writeAtomic('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(`wrote ${jobs.length} jobs in ${Object.keys(groups).length} shards`);
