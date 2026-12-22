// Fictional CV and job posting for the S4 AI-action tests (no real person or employer).

export const CV_TEXT = `Dana Okafor
QA Automation Engineer

Summary
QA automation engineer with 6 years of experience testing web and mobile apps.

Experience
Senior QA Engineer, Larkspur Health (Jan 2021 - Present)
- Built a Playwright test suite covering 420 end-to-end scenarios for the patient portal.
- Cut regression time from 3 days to 4 hours by running tests in parallel on GitHub Actions.
- Mentored 3 junior testers on API testing with Postman.

QA Engineer, Bramblewood Logistics (Jun 2018 - Dec 2020)
- Wrote Selenium and Java tests for the shipment tracking app.
- Tested REST APIs and reported defects in Jira.

Skills
Playwright, Selenium, Java, TypeScript, Postman, Jira, GitHub Actions, SQL

Education
BSc Computer Science, University of Leeds, 2018`;

// The shape src/resumeStore.js keeps in `record.parsed` (what buildCorpus reads).
export const PARSED = {
  summary: 'QA automation engineer with 6 years of experience testing web and mobile apps.',
  experience: [
    {
      company: 'Larkspur Health',
      title: 'Senior QA Engineer',
      startDate: 'Jan 2021',
      endDate: 'Present',
      description: [
        'Built a Playwright test suite covering 420 end-to-end scenarios for the patient portal.',
        'Cut regression time from 3 days to 4 hours by running tests in parallel on GitHub Actions.',
        'Mentored 3 junior testers on API testing with Postman.',
      ].join('\n'),
    },
    {
      company: 'Bramblewood Logistics',
      title: 'QA Engineer',
      startDate: 'Jun 2018',
      endDate: 'Dec 2020',
      description: [
        'Wrote Selenium and Java tests for the shipment tracking app.',
        'Tested REST APIs and reported defects in Jira.',
      ].join('\n'),
    },
  ],
  skills: ['Playwright', 'Selenium', 'Java', 'TypeScript', 'Postman', 'Jira', 'GitHub Actions', 'SQL'],
  education: [{ school: 'University of Leeds', degree: 'BSc', field: 'Computer Science', endDate: '2018' }],
};

// C8 explain `candidate`: CandidateInput fields plus years and level.
export const CANDIDATE = {
  summary: PARSED.summary,
  titles: ['Senior QA Engineer', 'QA Engineer'],
  skills: PARSED.skills,
  experience: PARSED.experience.map((e) => ({
    title: e.title, company: e.company, start: e.startDate, end: e.endDate, description: e.description,
  })),
  years: 6.5,
  level: 'senior',
};

export const JOB = {
  title: 'Senior SDET',
  company: 'Quillfern',
  text: `About the role
Quillfern is hiring a Senior SDET to own test automation for our payments platform.

Requirements
- 5+ years of experience in software testing
- Strong experience with Playwright or Cypress
- API testing with Postman or similar tools
- Experience with CI/CD pipelines

Nice to have
- Experience with k6 or other load-testing tools
- Kubernetes`,
};
