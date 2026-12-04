// Navigation + workspace registry. Add a workspace here and it appears on
// the dashboard, in the dock list, and gets a route at #/<id>; its view is
// the module of the same id in js/ws/ (see js/workspaces.js).
//
// `feature` is the flag in the application type's `features`
// (src/applicationTypes.js) that shows it: a type that turns it off hides the
// workspace everywhere, and a route to it lands on Overview. The labels are
// Job's; a type renames Answer Studio and Cover Letter (js/application-type.js).

export const overview = { id: 'overview', label: 'Overview', icon: 'overview' };

export const workspaces = [
  {
    id: 'job-matches',
    label: 'Job Matches',
    icon: 'briefcase',
    description: 'Roles matched to your resume, ranked by fit.',
    feature: 'jobMatches',
  },
  {
    id: 'my-profiles',
    label: 'My Profiles',
    icon: 'user',
    description: 'The details autofill uses: who you are, where you have worked, what you know.',
    feature: 'profiles',
  },
  {
    id: 'answer-studio',
    label: 'Answer Studio',
    icon: 'pen',
    description: 'Draft and save answers to common application questions.',
    feature: 'vault',
  },
  {
    id: 'cover-letter',
    label: 'Cover Letter',
    icon: 'file',
    description: 'Cover letters tailored to each application.',
    feature: 'coverLetter',
  },
];

// Links from outside the dashboard name a workspace the old way: the
// extension popup opens it with ?view=vault / cover / jobs / profiles.
export const legacyViews = {
  jobs: 'job-matches',
  profiles: 'my-profiles',
  vault: 'answer-studio',
  cover: 'cover-letter',
};

// Plans, as the landing page prices them (web/src/features/pricing, where they
// are "Free" and "Premium"). `id` is what services.js reports as user.plan.
// Only what the product actually does: the plans differ in custom forms (My
// Profiles, Premium only) and the AI's credit limit, nothing else.
export const plans = [
  {
    id: 'standard',
    name: 'Standard',
    price: '$0',
    period: 'forever',
    features: ['Unlimited autofill applications', '3 AI credits for written answers, cover letters and fit explanations', 'Profiles and answers kept on your device'],
  },
  {
    id: 'pro',
    name: 'Pro',
    price: '$5',
    period: 'per month',
    features: ['Custom forms: any site’s own questions, filled every time', 'Unlimited AI answers and cover letters, tailored to each job', 'Unlimited fit explanations on job matches', 'No credits to count or run out of', 'Cancel anytime, it runs to the end of your month'],
  },
];
