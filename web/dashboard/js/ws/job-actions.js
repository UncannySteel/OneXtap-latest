import { h, fill } from '../ui/dom.js';
import { button, note, tag, spinner } from '../ui/controls.js';
import { log as baseLog } from '@app/logger.js';
import { explainJobFit, customiseCv } from '@app/jobsApi.js';

const log = baseLog.child('job-actions');

// Job Match AI actions: Explain my fit (a requirements table), Customise CV
// (tailored sections, then what the fact check replaced or removed) and the Cover Letter
// handoff. Styles: css/job-actions.css.
//
// The first two cost a credit each (the server charges, server/routes/jobMatch.js),
// so a result is kept for the page's life: closing a panel, or a filter change
// that redraws the cards, never costs a second credit for the same CV and job.
const results = new Map(); // key -> promise of the answer
const ready = new Set();   // keys whose answer has arrived
const MAX_JOB_CHARS = 20_000; // the server reads the first 12,000 (server/prompts/explainFit.js)

const keyOf = (kind, job, source) => `${kind}|${job?.id}|${JSON.stringify(source)}`;

/** Whether this action's answer is already here, so opening it is free. */
export const isReady = (kind, job, source) => ready.has(keyOf(kind, job, source));

let coverJob = null;
/** The job "Cover letter" was pressed on, once (js/ws/cover-letter.js). */
export function takeCoverJob() {
  const job = coverJob;
  coverJob = null;
  return job;
}

const str = (v) => (typeof v === 'string' ? v : '');
const arr = (v) => (Array.isArray(v) ? v : []);
const FIT = { met: ['Met', 'olive'], partial: ['Partial', 'amber'], gap: ['Gap', 'clay'] };

function unusable(container, detail) {
  if (detail && !detail.gone && detail.text) return false;
  fill(container, note('amber', detail?.gone
    ? 'This posting has been taken down, so there is nothing to compare against.'
    : 'The job description could not be loaded, so there is nothing to compare against.'));
  return true;
}

// Asks once per key, shows the spinner, then the rendered result or a clay note.
// Cancelling stops the drawing, not the request: its credit is already spent.
function run(container, key, request, render, onSettled) {
  let live = true;
  fill(container, spinner('Asking the AI…'));
  if (!results.has(key)) {
    const pending = request();
    results.set(key, pending);
    pending.then((data) => {
      if (data.refunded) results.delete(key); else ready.add(key);
    }, () => results.delete(key)).finally(() => onSettled?.());
  }
  results.get(key).then((data) => {
    if (live) fill(container, render(data));
  }, (err) => {
    log.warn('request failed', { errName: err?.name, status: err?.status });
    if (live) fill(container, note('clay', err?.message || 'Request failed'));
  });
  return { cancel() { live = false; } };
}

const requestJob = (job, detail) => ({ title: detail.title || job?.title || '', company: job?.company || '', text: detail.text.slice(0, MAX_JOB_CHARS) });

export function explainFit(container, { job, candidate, detail, onSettled }) {
  if (unusable(container, detail)) return { cancel() {} };
  const experience = arr(candidate?.experience).map((e) => ({
    title: str(e?.title), company: str(e?.company), start: str(e?.start), end: str(e?.end), description: str(e?.description),
  }));
  // The request has no education field, so it rides in the summary or a held degree reads as a gap.
  const education = arr(candidate?.education)
    .map((e) => [str(e?.degree), str(e?.field)].filter(Boolean).join(' in '))
    .filter(Boolean).join('; ');
  const summary = [str(candidate?.summary), education && `Education: ${education}`].filter(Boolean).join('\n\n');
  const body = {
    job: requestJob(job, detail),
    candidate: {
      summary,
      titles: experience.map((e) => e.title),
      skills: arr(candidate?.skills).filter((s) => typeof s === 'string'),
      experience,
      years: candidate?.years ?? null,
      level: candidate?.level ?? null,
    },
  };
  return run(container, keyOf('explain', job, candidate), () => explainJobFit(body), renderExplain, onSettled);
}

function renderExplain(data) {
  const rows = arr(data.requirements);
  if (!rows.length) return note('slate', 'No requirements could be read from this posting, so you were not charged.');
  return h('div.ja-explain', null,
    h('p.ja-verdict', null, str(data.verdict)),
    h('div.ja-table-wrap', null,
      h('table.ja-table', null,
        h('thead', null, h('tr', null, ['Requirement', 'Importance', 'Fit', 'Your evidence'].map((c) => h('th', { scope: 'col' }, c)))),
        h('tbody', null, rows.map((r) => {
          const [fitLabel, fitTone] = FIT[r.status] || FIT.gap;
          return h('tr', null,
            h('td', { 'data-label': 'Requirement' }, str(r.text)),
            h('td', { 'data-label': 'Importance' }, r.importance === 'must' ? tag('Must', 'ink') : tag('Nice')),
            h('td', { 'data-label': 'Fit' }, tag(fitLabel, fitTone)),
            h('td', { 'data-label': 'Your evidence' }, r.evidence ? h('q.ja-ev', null, r.evidence) : h('span.meta-note', null, '—')));
        })))),
    h('p.meta-note', null, 'Evidence is quoted from your CV. A quote the AI could not match word for word is left out.'));
}

export function tailorCv(container, { job, resume, detail, onSettled }) {
  if (unusable(container, detail)) return { cancel() {} };
  const cvText = str(resume?.cvText);
  const parsed = resume?.parsed && typeof resume.parsed === 'object' ? resume.parsed : null;
  if (!cvText.trim() && !parsed) {
    fill(container, note('amber', 'Customise CV needs an uploaded resume.'));
    return { cancel() {} };
  }
  const body = { job: requestJob(job, detail), resume: { cvText, parsed } };
  return run(container, keyOf('tailor', job, resume), () => customiseCv(body), (data) => renderTailor(data, job), onSettled);
}

function cvPlainText({ summary, experience, skills }) {
  const parts = [];
  if (summary) parts.push(summary);
  const roles = arr(experience).filter((e) => e);
  if (roles.length) {
    parts.push('EXPERIENCE', ...roles.map((e) => [`${str(e.title)}, ${str(e.company)}`, ...arr(e.bullets).map((b) => `- ${b}`)].join('\n') + '\n'));
  }
  if (arr(skills).length) parts.push('SKILLS', arr(skills).join(', '));
  return parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

const slug = (s) => str(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

function renderTailor(data, job) {
  const text = cvPlainText(data);
  const status = h('span.ja-status.meta-note', { role: 'status' });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = 'Copied to the clipboard.';
    } catch (err) {
      log.warn('copy failed', { errName: err?.name });
      status.textContent = 'Copy failed: select the text and copy it yourself.';
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = h('a', { href: url, download: `cv-${slug(job?.company)}-${slug(job?.title)}.txt` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0); // revoking in the click's tick can cancel the download
  };
  const roles = arr(data.experience).filter((e) => e);
  // A refused line whose own CV line went back in its place is replaced, not gone.
  const refused = arr(data.removed).filter((r) => r);
  const replaced = refused.filter((r) => str(r.restored));
  const removed = refused.filter((r) => !str(r.restored));
  const skills = arr(data.skills);
  const empty = !str(data.summary) && !roles.length && !skills.length;
  const block = (title, ...content) => h('div.explain-block', null, h('p.label', null, title), content);
  const refusedList = (rows) => h('ul.explain-list', null, rows.map((r) => h('li', null,
    h('p', null, str(r.text)),
    h('p.explain-ev', null, str(r.reason)),
    str(r.restored) && h('p.explain-ev', null, `Used instead: ${r.restored}`))));
  return h('div.ja-tailor', null,
    empty
      ? note('amber', 'Nothing in the AI draft could be confirmed against your CV, so you were not charged. Try again.')
      : h('div.ja-actions', null,
        button('Copy', { icon: 'copy', size: 'sm', onClick: copy }),
        button('Download .txt', { icon: 'save', size: 'sm', onClick: download }),
        status),
    !empty && data.refunded && note('amber', "Nothing the AI wrote could be confirmed against your CV, so only your CV's own details are shown and you were not charged."),
    str(data.summary) && block('Summary', h('p', null, data.summary)),
    roles.length > 0 && block('Experience', roles.map((e) => h('div.ja-role', null,
      h('p.explain-req', null, `${str(e.title)} · ${str(e.company)}`),
      arr(e.bullets).length > 0 && h('ul', null, arr(e.bullets).map((b) => h('li', null, b)))))),
    skills.length > 0 && block('Skills', h('p', null, skills.join(', '))),
    replaced.length > 0 && block('Replaced with your own line',
      h('p.meta-note', null, 'The fact check could not confirm how the AI worded these lines, so the line from your CV is used instead.'),
      refusedList(replaced)),
    removed.length > 0 && block('Removed by the fact check',
      h('p.meta-note', null, 'These lines named a number, employer, title, skill or claim your CV does not support, so they were taken out.'),
      refusedList(removed)));
}

export function openCoverLetter({ job, detail }) {
  coverJob = { company: str(job?.company), role: str(job?.title), description: str(detail?.text) };
  location.hash = '#/cover-letter';
}
