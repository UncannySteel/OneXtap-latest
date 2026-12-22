export const SCORING = {
  weights: { title: 0.3, requirements: 0.4, experience: 0.3 },
  titleTiers: { primary: 1, secondary: 0.8, adjacent: 0.6, partial: 0.4 },
  noReq: 0.8,
  minReq: 3,
  prefBonus: 0.1,
  stretchYears: 1,
  aboveBand: 0.2,
  levelSteps: [1, 0.7, 0.3],
  unknownExperience: 0.8,
  minScore: 50,
  thinCap: 79, // just under the 80% "strong" band the view shows; thin postings that the CV doesn't fully meet can't look strong
  genericWords: new Set([
    'senior', 'junior', 'lead', 'staff', 'principal', 'intern', 'head', 'director', 'vp', 'chief', 'entry', 'level', 'mid', 'sr', 'jr',
    'engineer', 'engineering', 'developer', 'manager', 'management', 'specialist', 'analyst', 'associate', 'coordinator', 'assistant',
    'representative', 'officer', 'executive', 'consultant', 'administrator', 'technician', 'designer', 'architect', 'expert', 'agent',
    'operator', 'worker', 'team', 'member',
    'of', 'and', 'the', 'for', 'in', 'at', 'to', 'a', 'remote', 'hybrid', 'time', 'full', 'part',
  ]),
};
