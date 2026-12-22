import { h, fill, ico, uid } from '../ui/dom.js';
import { button, note, tag, spinner } from '../ui/controls.js';
import { safeHtml, safeHref } from '../ui/safe-html.js';
import { explainFit, tailorCv, openCoverLetter, isReady } from '../ws/job-actions.js';
import { fetchJobDetail } from '@app/jobdetail/index.js';
import { skillLabel } from '@app/jobmatch/index.js';
import { log as baseLog } from '@app/logger.js';
import { matchTone, placesOf, placesSummary, FLAG_TEXT } from './view-model.js';

const log = baseLog.child('job-card');

// job.id -> promise of its C7 detail, for the page's life; a rejection is dropped so "Try again" refetches.
const details = new Map();

function detailOf(job) {
  if (!details.has(job.id)) {
    const p = fetchJobDetail({ ats: job.ats, slug: job.slug, externalId: job.externalId });
    p.catch(() => details.delete(job.id));
    details.set(job.id, p);
  }
  return details.get(job.id);
}

const DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function postedOn(posted) {
  if (typeof posted !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(posted)) return null;
  const date = new Date(`${posted}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : DATE.format(date);
}

const link = (href, ...children) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, ...children);

/** One results card. card = { job, result, jobs } (one company + title; job/result = the best match; jobs = all its postings).
 *  deps.explainCandidate() → the object to pass as explainFit's `candidate`; deps.tailorResume() → the object to pass as tailorCv's `resume`
 *  (the view builds both; call them at click time). deps.unlimited() → Premium, which pays nothing;
 *  deps.onCharged() → called when an AI answer or its failure is in, so the balance can be re-read.
 *  → { el, close() }; close() cancels any running AI request and empties and hides the panel. */
export function jobCard(card, { explainCandidate, tailorResume, unlimited, onCharged }) {
  const { job, result } = card;
  const score = result.score;
  const titleId = uid('jm-title');
  const panelId = uid('jm-panel');
  const places = placesOf(card);
  const posted = postedOn(job.posted);
  const applyHref = safeHref(job.url);

  const panel = h('div.job-detail-wrap', { id: panelId, hidden: true });
  const el = h('article.job', { 'aria-labelledby': titleId });
  let seq = 0;
  let open = null;
  let handle = null;

  const toggle = (kind) => (event) => {
    if (event.detail > 1) return; // the second click of a double click would close what the first opened
    const wasOpen = open === kind;
    close();
    if (!wasOpen) show(kind);
  };
  const buttons = {
    details: button('Details', { size: 'sm', icon: 'list', onClick: toggle('details'), attrs: { 'aria-expanded': 'false', 'aria-controls': panelId } }),
    explain: button('Explain my fit', { size: 'sm', icon: 'spark', onClick: toggle('explain'), attrs: { 'aria-expanded': 'false', 'aria-controls': panelId } }),
    tailor: button('Customise CV', { size: 'sm', icon: 'pen', onClick: toggle('tailor'), attrs: { 'aria-expanded': 'false', 'aria-controls': panelId } }),
  };

  const costs = {
    explain: () => isReady('explain', job, explainCandidate()),
    tailor: () => isReady('tailor', job, tailorResume()),
  };
  function renderCosts() {
    for (const [kind, paid] of Object.entries(costs)) {
      buttons[kind].querySelector('.btn-cost')?.remove();
      buttons[kind].append(h('span.btn-cost', null, paid() ? 'ready' : unlimited() ? 'free' : '1 credit'));
    }
  }
  const onSettled = () => { renderCosts(); onCharged(); };
  renderCosts();

  function show(kind) {
    open = kind;
    panel.hidden = false;
    buttons[kind].setAttribute('aria-expanded', 'true');
    el.classList.add('is-open');
    load(kind);
  }

  function load(kind) {
    const mine = ++seq;
    handle?.cancel();
    handle = null;
    fill(panel, spinner('Loading the posting…'));
    detailOf(job).then((detail) => {
      if (mine !== seq) return;
      if (detail.gone) el.classList.add('is-gone');
      if (kind === 'details') {
        fill(panel, detail.gone
          ? note('amber', 'This posting has been taken down.')
          : h('div.job-detail', null, detail.html ? safeHtml(detail.html) : h('p', null, detail.text)));
      } else if (kind === 'explain') {
        handle = explainFit(panel, { job, candidate: explainCandidate(), detail, onSettled });
      } else {
        handle = tailorCv(panel, { job, resume: tailorResume(), detail, onSettled });
      }
    }, (err) => {
      if (mine !== seq) return;
      log.warn('job detail failed', { errName: err?.name });
      fill(panel,
        note('clay', 'The posting could not be loaded. Check your connection and try again.'),
        button('Try again', { size: 'sm', onClick: () => load(kind) }));
    });
  }

  // The description rides along when the posting can be read; without it the page asks for a paste.
  async function coverLetter() {
    const detail = await detailOf(job).catch(() => null);
    openCoverLetter({ job, detail });
  }

  function close() {
    seq++;
    handle?.cancel();
    handle = null;
    open = null;
    panel.replaceChildren();
    panel.hidden = true;
    for (const b of Object.values(buttons)) b.setAttribute('aria-expanded', 'false');
    el.classList.remove('is-open');
  }

  const matched = result.matched.slice(0, 5);
  const missing = result.missing.slice(0, 5);

  el.append(
    h('div.job-top', null,
      h('div.job-id', null,
        h('h3.job-title', { id: titleId }, job.title),
        h('div.job-meta', null,
          h('span', null, ico('building', 14), job.company),
          places.length === 1
            ? h('span', null, ico('pin', 14), places[0].place)
            : h('details.jm-places', null,
              h('summary', null, ico('pin', 14), placesSummary(card)),
              h('ul.openings', null, places.map(({ place, url }) => {
                const href = safeHref(url);
                return h('li', null, href ? link(href, place) : place);
              }))),
          posted && h('span', null, ico('clock', 14), `Posted ${posted}`))),
      tag(`${score}%`, matchTone(score), { title: 'How well this job matches your CV', 'aria-label': `${score} percent match` })),
    h('div.job-signals', null,
      matched.length > 0 && h('div.chips', null, h('span.jm-k', null, 'You have'), matched.map((id) => tag(skillLabel(id), 'olive'))),
      missing.length > 0 && h('div.chips.jm-missing', null, h('span.jm-k', null, 'Missing'), missing.map((id) => tag(skillLabel(id)))),
      result.flags.length > 0 && h('div.chips', null, result.flags.map((f) => tag(FLAG_TEXT[f] ?? f, 'amber')))),
    h('div.job-acts', null,
      applyHref && h('a.btn.btn-solid.btn-sm', { href: applyHref, target: '_blank', rel: 'noopener noreferrer' },
        ico('external', 14), h('span.btn-label', null, 'Apply on company site')),
      buttons.details,
      buttons.explain,
      buttons.tailor,
      button('Cover letter', { size: 'sm', icon: 'mail', onClick: coverLetter })),
    panel);

  return { el, close };
}
