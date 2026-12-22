import { FAB_THRESHOLDS, similarity, validateAgainstCorpus } from '../../src/matching/fabrication.js';
import { buildCorpus } from '../../src/corpus.js';
import { extractSkills } from '../../src/jobmatch/skills.js';
import { classifyTitle } from '../../src/jobmatch/titles.js';
import { levelFromTitle } from '../../src/jobmatch/level.js';
import { degreeLevels } from '../../src/jobmatch/requirements.js';

// Plural "s" is stripped so "REST API" matches "REST APIs".
const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim().split(' ')
  .map((w) => (/^\p{L}{3,}s$/u.test(w) ? w.slice(0, -1) : w)).join(' ');

const NUMBER_WORDS = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const NUMBER_WORD_RE = new RegExp(`\\b(?:${NUMBER_WORDS.join('|')}|twenty|thirty|forty|fifty|hundreds?|thousands?|millions?|dozens?|doubled?|tripled?|quadrupled|halved|twice)\\b`, 'gi');
const PERCENT_RE = /(\d+(?:\.\d+)?)\s*(?:%|percent\b)/gi;
const HEAD_RE = /\b(?:account executive|sdet|sre|swe|engineer|developer|programmer|tester|analyst|scientist|architect|designer|manager|director|consultant|specialist|administrator|coordinator|recruiter|accountant|controller|auditor|strategist|writer|supervisor|representative|president|founder|officer)\b/gi;
const HEAD_OF_RE = /\bhead of \p{L}[\p{L}\p{N}]*/giu;
const TITLE_SPLIT = /[,.;:()!?]+|\b(?:and|or|with|for|as|a|an|the|of|to|in|at|by|from)\b/gi;
// Each family counts only as a verb opening a clause, so "4,000 duplicate leads" is not a claim.
const CLAUSE_SPLIT = /[,;]|[.!?]\s|\s(?:and|while|who|which|that)\s/i;
const BULLET = /^[\s\-•*·–—]*/;
const LEAD_IN = /^[\s\-•*·–—]*(?:(?:i|we|also|having|has|have|had|helped(?: to)?|[\w-]+ly|responsible for|in charge of|accountable for|tasked with|charged with)\s+)*/i;
// A sales or account "lead" is a prospect, so only team-like roles count.
const LEAD = /\b(?:team|tech|technical|project|program|programme|engineering|qa|test|design|product|delivery|release|workstream|squad)\s+lead\b|\blead\s+(?:for|on)\b|^(?:responsible for|in charge of|accountable for|tasked with|charged with|led|leads?(?!\s+(?:scoring|generation|gen|qualification|nurturing|routing|lists?|sources?)\b)|leading|headed|heading|spearhead\w*|directed|directing|manage[sd]?|managing|oversaw|oversee\w*|supervis\w*|own(?:ed|s|ing)?|drove|drives?|driving)\b/i;
const CREATE = /^(?:build|built|builds|building|create[sd]?|creating|founded|founding|launch\w*|architected|architecting|design(?:ed|s|ing)?|develop(?:ed|s|ing)?|establish\w*|introduc\w*|pioneer\w*)\b/i;

// "three" also carries "3", so a CV and a line may write the same number either way.
const withDigits = (s) => s.replace(new RegExp(`\\b(?:${NUMBER_WORDS.join('|')})\\b`, 'gi'), (w) => `${w} ${NUMBER_WORDS.indexOf(w.toLowerCase()) + 2}`);
const strings = (v) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string').map((x) => x.trim()).filter(Boolean);
// shortcut: a method counts as stated when the CV names one of its tools from this short list; extend it when real drafts lose true lines
const TOOLS_OF = {
  test_automation: ['selenium', 'playwright', 'cypress', 'appium', 'rest_assured', 'testng', 'junit', 'pytest', 'puppeteer', 'bdd_cucumber', 'jest', 'mocha', 'nunit'],
  api_testing: ['postman', 'rest_assured'],
  performance_testing: ['jmeter', 'k6'],
  data_visualization: ['tableau', 'power_bi', 'd3'],
  crm: ['hubspot', 'salesforce'],
  machine_learning: ['pytorch', 'tensorflow', 'scikit_learn'],
  deep_learning: ['pytorch', 'tensorflow'],
};
const percents = (s) => [...s.matchAll(PERCENT_RE)].map((m) => Number(m[1]));
const jobsOf = (parsed) => (Array.isArray(parsed?.experience) ? parsed.experience : [])
  .filter((j) => typeof j?.company === 'string' && j.company.trim())
  .map((j) => ({ company: j.company.trim(), title: typeof j.title === 'string' ? j.title.trim() : '' }));

/**
 * `restore`: a refused bullet that rewords one of that job's own CV bullets gives way to the CV's line
 * (named in its `removed` row as `restored`), so a true line is not lost to the draft's wording.
 * @returns {{ summary: string, experience: Array<{company: string, title: string, bullets: string[]}>, skills: string[], removed: Array<{text: string, reason: string, restored?: string}> }}
 */
export function factGate(tailored, { cvText, parsed, restore = false } = {}) {
  const cv = typeof cvText === 'string' ? cvText : '';
  const corpus = buildCorpus(parsed, cv);
  const items = [...corpus.map((it) => it.text), ...cv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)].map(withDigits);
  const sourceText = [withDigits(cv), ...items].join('\n');
  const haystack = ` ${norm(sourceText)} `;
  const inSource = (s) => { const n = norm(s); return n !== '' && haystack.includes(` ${n} `); };
  const cvWords = new Set(norm(sourceText).split(' '));
  const sourcePercents = new Set(percents(sourceText));
  const cvJobs = jobsOf(parsed);
  const cvTitles = cvJobs.map((j) => j.title).filter(Boolean);
  const cvLevels = new Set(cvTitles.map(levelFromTitle));
  const cvSkills = new Set(extractSkills(`${sourceText}\n${strings(parsed?.skills).map((s) => `using ${s}`).join('\n')}`));
  for (const [method, tools] of Object.entries(TOOLS_OF)) if (tools.some((t) => cvSkills.has(t))) cvSkills.add(method);
  const cvDegrees = new Set(degreeLevels(sourceText));
  const removed = [];

  const badTitle = (line) => {
    const phrases = [...line.matchAll(HEAD_OF_RE)].map((m) => ({ phrase: m[0], head: 'head' }));
    for (const chunk of line.split(TITLE_SPLIT)) {
      for (const m of chunk.matchAll(HEAD_RE)) {
        const before = chunk.slice(0, m.index).trim().split(/\s+/).filter(Boolean).slice(-3);
        phrases.push({ phrase: [...before, m[0]].join(' '), head: m[0].split(' ').pop() });
      }
    }
    return phrases.some(({ phrase, head }) => {
      if (inSource(phrase)) return false;
      if (!cvWords.has(norm(head))) return true;
      const level = levelFromTitle(phrase);
      if (cvTitles.length > 0 && level !== null && !cvLevels.has(level)) return true;
      const words = phrase.split(/\s+/);
      // A catalogue title must be in the CV, or end in a 2+ word title that is.
      return classifyTitle(phrase).length > 0 && !words.slice(1, -1).some((_, i) => inSource(words.slice(i + 1).join(' ')));
    });
  };

  const badName = (line) => {
    for (const m of line.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’\-/+#]*/gu)) {
      const word = m[0].replace(/['’]s$/i, '');
      const atStart = /(?:^|[.!?:])[^\p{L}\p{N}]*$/u.test(line.slice(0, m.index));
      if (atStart && !/.[\p{Lu}\p{N}]/u.test(word)) continue;
      for (const part of word.split(/[-/]/)) {
        if (/\p{Lu}/u.test(part) && part !== 'I' && norm(part) !== '' && !cvWords.has(norm(part))) return true;
      }
    }
    return false;
  };

  const opens = (family, text) => text.split(CLAUSE_SPLIT).filter((c) => family.test(c.replace(BULLET, '')) || family.test(c.replace(LEAD_IN, '')));
  const unsupportedClaim = (line) => [LEAD, CREATE].some((family) => opens(family, line)
    .some((clause) => !items.some((it) => opens(family, it).length > 0 && similarity(clause, it) >= FAB_THRESHOLDS.MIN_SIM)));

  // shortcut: two numbers from the same CV line can swap places unnoticed ("from 4 days to 3 hours"), compare number order if it shows up in real drafts
  const checkLine = (line, employer) => {
    // Letter-led words with digits (HTML5, k6) are names when the CV has them.
    const plain = line.replace(/(?<![\p{L}\p{N}])\p{L}[\p{L}\p{N}]*\d[\p{L}\p{N}]*/gu, (w) => (cvWords.has(norm(w)) ? w.replace(/\d/g, '') : w));
    const { flags } = validateAgainstCorpus(plain, items, { minClaimTokens: 1 });
    if (flags.some((f) => f.ungrounded.some((e) => e.startsWith('#')))) return 'Number not in your CV';
    if (percents(line).some((p) => !sourcePercents.has(p))) return 'Number not in your CV';
    for (const [w] of line.matchAll(NUMBER_WORD_RE)) {
      const n = norm(w);
      const digit = NUMBER_WORDS.indexOf(n) + 2;
      if (!cvWords.has(n) && !(digit >= 2 && cvWords.has(String(digit)))) return 'Number not in your CV';
    }
    if (badTitle(line)) return 'Job title not in your CV';
    if (extractSkills(line).some((id) => !cvSkills.has(id))) return 'Skill not in your CV';
    if (degreeLevels(line).some((d) => !cvDegrees.has(d))) return 'Degree not in your CV';
    if (badName(line)) return 'Name not in your CV';
    if (flags.some((f) => f.ungrounded.length === 0 || f.ungrounded.some((e) => e.startsWith('$'))) || unsupportedClaim(line)) {
      return 'Claim not supported by your CV';
    }
    if (employer) {
      const bullets = corpus.filter((it) => it.kind === 'bullet').map((it) => ({ company: it.meta?.company ?? '', score: similarity(line, withDigits(it.text)) }));
      const best = Math.max(0, ...bullets.map((b) => b.score));
      const own = (b) => norm(b.company) === norm(employer);
      if (best >= FAB_THRESHOLDS.MIN_SIM && !bullets.some((b) => own(b) && b.score >= best)) return 'This belongs to another job in your CV';
    }
    return null;
  };
  // The line if it passes, else its row in `removed`.
  const gateLine = (employer) => (line) => {
    const reason = checkLine(line, employer);
    if (!reason) return line;
    const row = { text: line, reason };
    removed.push(row);
    return row;
  };
  const passed = (line) => typeof line === 'string';

  // Models often write "end-to-end" with non-breaking hyphens, which reads as different words.
  const hyphens = (s) => s.replace(/[\u2010\u2011]/g, '-');
  // The CV bullet a line rewords: its closest one, and only if that belongs to this very job.
  const ownBullet = (line, job) => {
    const scored = corpus.filter((it) => it.kind === 'bullet').map((it) => ({ ...it, score: similarity(hyphens(line), hyphens(withDigits(it.text))) }));
    const best = Math.max(FAB_THRESHOLDS.MIN_SIM, ...scored.map((b) => b.score));
    return scored.find((b) => b.score >= best && norm(b.meta.company) === norm(job.company) && norm(b.meta.title) === norm(job.title))?.text;
  };
  const restoreBullets = (job) => {
    const kept = job.bullets.filter(passed);
    // Already there, word for word or as a kept rewording that says most of it.
    const said = (own) => kept.some((b) => b === own || (ownBullet(b, job) === own && similarity(hyphens(own), hyphens(b)) >= FAB_THRESHOLDS.MIN_SIM));
    return job.bullets.map((b) => {
      const own = passed(b) ? null : ownBullet(b.text, job);
      if (!own || said(own)) return b;
      kept.push(own);
      b.restored = own;
      return own;
    });
  };

  const t = tailored && typeof tailored === 'object' ? tailored : {};
  const summary = (typeof t.summary === 'string' ? t.summary.trim() : '')
    .split(/(?<=[.!?])\s+/).filter(Boolean).map(gateLine()).filter(passed).join(' ');

  const experience = [];
  for (const entry of Array.isArray(t.experience) ? t.experience : []) {
    if (!entry || typeof entry !== 'object') continue;
    let company = typeof entry.company === 'string' ? entry.company.trim() : '';
    let title = typeof entry.title === 'string' ? entry.title.trim() : '';
    if (cvJobs.length > 0) {
      const atCompany = cvJobs.filter((j) => norm(j.company) === norm(company));
      if (atCompany.length === 0) {
        removed.push({ text: `${title} at ${company}`, reason: 'Employer not in your CV' });
        continue;
      }
      company = atCompany[0].company;
      const same = atCompany.find((j) => j.title && norm(j.title) === norm(title));
      if (same) title = same.title;
      else {
        removed.push({ text: title, reason: 'Job title not in your CV' });
        if (atCompany.length !== 1 || !atCompany[0].title) continue;
        title = atCompany[0].title;
      }
    } else if (!inSource(company)) {
      removed.push({ text: `${title} at ${company}`, reason: 'Employer not in your CV' });
      continue;
    } else if (!inSource(title)) {
      removed.push({ text: title, reason: 'Job title not in your CV' });
      continue;
    }
    const bullets = strings(entry.bullets).map(gateLine(company));
    const prev = experience.find((e) => norm(e.company) === norm(company) && norm(e.title) === norm(title));
    if (prev) prev.bullets.push(...bullets.filter((b) => !prev.bullets.includes(b)));
    else experience.push({ company, title, bullets });
  }
  // Last, once every entry for a job is in: a line kept further down counts as there too.
  for (const job of experience) job.bullets = (restore ? restoreBullets(job) : job.bullets).filter(passed);

  const seen = new Set();
  const skills = [];
  for (const skill of strings(t.skills)) {
    if (!inSource(skill)) removed.push({ text: skill, reason: 'Skill not in your CV' });
    else if (!seen.has(norm(skill))) { seen.add(norm(skill)); skills.push(skill); }
  }

  return { summary, experience, skills, removed };
}
