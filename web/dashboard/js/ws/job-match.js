import { h, ico, fill } from '../ui/dom.js';
import { section, field, select, input as textInput, button, note, skeleton, spinner, emptyState } from '../ui/controls.js';
import { fileDrop } from '../ui/file-drop.js';
import { resumeSwitcher } from '../ui/switchers.js';
import { storage } from '../util.js';
import { indexBaseUrl, loadIndex } from '../jobmatch/index-data.js';
import { PAGE_SIZE, LEVEL_LABELS, experienceLabel, collapseRoles, relatedCounts, defaultCountries, profileCountry, resumeCountries, savedFilters } from '../jobmatch/view-model.js';
import { rolesPanel } from '../jobmatch/roles.js';
import { filtersPanel } from '../jobmatch/filters.js';
import { jobCard } from '../jobmatch/card.js';
import { ROLES, LEVELS, fromResume, fromProfile, buildCandidate, matchJobs } from '@app/jobmatch/index.js';
import { parseResumeFile, MAX_RESUME_LABEL } from '@app/resumeParse.js';
import { saveParsedResume, listResumes } from '@app/resumeStore.js';
import { loadProfileStore, listProfiles } from '@app/profileStore.js';
import { log as baseLog } from '@app/logger.js';

const log = baseLog.child('job-match');

// Job Matches: one view. A CV (resume or My Profiles profile) is turned into a
// candidate (C5), the static job index is loaded for the switched-on roles'
// groups, and matchJobs (C6) runs in the browser. Nothing here logs the CV,
// the skills, the profile or job text: counts only.

const SOURCE_KEY = 'dashboard.jobmatch.source';
const FILTERS_KEY = 'dashboard.jobmatch.filters';
const LEVEL_OPTIONS = [...LEVELS, 'manager'].map((value) => ({ value, label: LEVEL_LABELS[value] || value }));
const SOURCES = [['resume', 'Resume'], ['profile', 'My Profiles profile']];

/** Re-renders a region and puts focus back on the control that had it. */
function keepFocus(container, render) {
  const active = document.activeElement;
  const fid = active && container.contains(active) ? active.dataset?.fid : null;
  render();
  if (fid) container.querySelector(`[data-fid="${fid}"]`)?.focus();
}

const resumeKey = (r) => (r ? `${r.id}|${r.sourceHash || ''}|${r.parsedAt || ''}` : '');
const customId = (text) => buildCandidate({}, { customRoles: [text] }).roles.primary.find((r) => r.custom)?.id;

export function mount(body, ctx) {
  let alive = true;
  let source = storage.get(SOURCE_KEY, 'resume') === 'profile' ? 'profile' : 'resume';
  let resume = null;
  let resumeSeen = null;                // resumeKey of the resume the input was built from
  let resumeCount = null;               // null until the store has been read
  let profileStore = null;
  let profileId = null;
  let input = null;
  let cand = null;
  let overrides = {};
  let added = [];
  let customs = [];
  let off = new Set();
  let relOn = new Set();
  const kept = savedFilters(storage.get(FILTERS_KEY, null));
  let countriesChosen = kept.countries !== null;   // the reader's own choice, kept over any CV's default
  let filters = { ...kept, countries: kept.countries ?? [] };
  let counts = null;
  let cards = [];
  let manifest = null;
  let shown = PAGE_SIZE;
  let handles = [];
  let runSeq = 0;
  const loads = new Map();             // loadIndex promises by sorted groups, so a filter change does not refetch the manifest
  let sourceSeq = 0;
  let countrySeq = 0;
  let editing = false;
  let countryCodes = [];
  let panel = null;
  let drop = null;
  let dropUploading = false;
  let dropError = '';

  // ---------- layout ----------
  const togglesEl = h('div.chips', { role: 'group', 'aria-label': 'Where your CV comes from' });
  const dropEl = h('div');
  const profileEl = h('div');
  const expEl = h('div');
  const switcher = resumeSwitcher({
    toast: ctx.toast,
    onChange: (store) => {
      const id = store?.activeResumeId;
      resume = id && store?.resumes?.[id] ? { id, ...store.resumes[id] } : null;
      resumeCount = listResumes(store).length;
      if (!alive) return;
      renderCv();
      if (source !== 'resume' || resumeKey(resume) === resumeSeen) return;   // a rename must not reset the overrides
      resumeSeen = resumeKey(resume);
      setInput(resume ? fromResume(resume) : null);
    },
  });
  const rolesEl = h('div');
  const filtersEl = h('div');
  const matchesEl = h('div');
  fill(body,
    section({ label: 'Your CV', title: 'What you are matched on', desc: 'Upload a resume, pick one you have used before, or use a My Profiles profile. Matching runs in this browser.' },
      h('div.card.jm-cv', null, togglesEl, switcher.el, dropEl, profileEl, expEl)),
    section({ label: 'Roles', title: 'Which jobs to look at', desc: 'Roles from your CV are on. Switch on related roles to widen the search.' }, rolesEl),
    section({ label: 'Filters', title: 'Narrow the list', desc: 'Changes apply straight away.' }, filtersEl),
    section({ label: 'Matches', title: 'Jobs your CV would pass' }, matchesEl));

  // ---------- your CV ----------
  function renderCv() {
    drop?.destroy();
    drop = null;
    keepFocus(togglesEl, () => fill(togglesEl, SOURCES.map(([id, label]) => h('button.chip', {
      type: 'button', 'aria-pressed': String(source === id), 'data-fid': `src-${id}`, onclick: () => setSource(id),
    }, label))));
    switcher.el.hidden = source !== 'resume';

    if (source === 'resume' && resumeCount === 0) {
      const zone = h('div.drop.drop-tall', null,
        h('div.drop-icon', null, ico(dropUploading ? 'spark' : 'upload', 22)),
        h('div.drop-text', null,
          h('p.drop-title', null, dropUploading ? 'Reading your resume…' : 'Drop a resume here, or use the picker'),
          h('p.drop-sub', null, dropUploading
            ? 'Pulling out your skills and experience.'
            : `Your matches are built from your resume, so there are none until there is one. PDF or image, up to ${MAX_RESUME_LABEL}.`)),
        dropUploading && spinner(),
        dropError && h('p.drop-err', { role: 'alert' }, dropError));
      drop = fileDrop(zone, {
        isDisabled: () => dropUploading,
        onDragChange: (on) => { if (on && dropError) { dropError = ''; zone.querySelector('.drop-err')?.remove(); } },
        onDrop: handleResumeDrop,
      });
      fill(dropEl, zone);
    } else {
      fill(dropEl);
    }

    keepFocus(profileEl, () => fill(profileEl, source === 'profile' && profileStore && field({
      label: 'Profile',
      control: select(listProfiles(profileStore).map((p) => ({ value: p.id, label: p.name })), {
        value: profileId,
        'data-fid': 'profile',
        onchange: (e) => { profileId = e.target.value; setInput(fromProfile(profileStore.profiles[profileId])); },
      }),
    })));
  }

  async function handleResumeDrop(files) {
    dropError = '';
    if (files.length > 1) {
      dropError = 'Drop one resume at a time.';
      renderCv();
      return;
    }
    dropUploading = true;
    renderCv();
    try {
      const parsed = await parseResumeFile(files[0]);
      if (!parsed.ok) {
        dropError = parsed.error.message;
        return;
      }
      await saveParsedResume(parsed);
      if (!alive) return;
      await switcher.refresh();
      ctx.toast('Resume read.');
    } catch (e) {
      log.warn('resume drop upload failed', { errName: e?.name });
      dropError = e?.message || 'Upload failed.';
    } finally {
      dropUploading = false;
      if (alive) renderCv();
    }
  }

  async function setSource(next) {
    source = next;
    storage.set(SOURCE_KEY, next);
    const seq = ++sourceSeq;
    if (next === 'resume') {
      renderCv();
      resumeSeen = resumeKey(resume);
      setInput(resume ? fromResume(resume) : null);
      return;
    }
    try {
      profileStore ??= await loadProfileStore();
    } catch (e) {
      log.warn('profiles unreadable', { errName: e?.name });
      ctx.toast('Could not read your profiles.', 'error');
      return;
    }
    if (!alive || seq !== sourceSeq) return;
    if (!profileStore.profiles[profileId]) profileId = profileStore.activeProfileId;
    renderCv();
    setInput(profileStore.profiles[profileId] ? fromProfile(profileStore.profiles[profileId]) : null);
  }

  // ---------- experience ----------
  function renderExp() {
    keepFocus(expEl, () => {
      if (!cand) { fill(expEl); return; }
      const overridden = overrides.years !== undefined || overrides.level !== undefined;
      const editor = editing && h('div.fgrid', null,
        field({
          label: 'Years', span: 2,
          control: textInput({
            type: 'number', min: '0', max: '60', step: '0.5', value: cand.years, 'data-fid': 'exp-years',
            onchange: (e) => {
              const n = e.target.value === '' ? NaN : Number(e.target.value);
              if (Number.isFinite(n) && n >= 0 && n <= 60) { overrides.years = n; update(); }
            },
          }),
        }),
        field({
          label: 'Level', span: 2,
          control: select(LEVEL_OPTIONS, {
            value: cand.level, 'data-fid': 'exp-level',
            onchange: (e) => { overrides.level = e.target.value; update(); },
          }),
        }),
        h('div.f.span-2', null, button('Done', { size: 'sm', onClick: () => { editing = false; renderExp(); }, attrs: { 'data-fid': 'exp-done' } })));
      fill(expEl, h('div.chips', null,
        h('span', null, experienceLabel(cand.years, cand.level, !overridden)),
        button('Change', { size: 'sm', onClick: () => { editing = !editing; renderExp(); }, attrs: { 'aria-expanded': String(editing), 'data-fid': 'exp-change' } }),
        overridden && button('Reset to detected', { size: 'sm', onClick: () => { delete overrides.years; delete overrides.level; update(); }, attrs: { 'data-fid': 'exp-reset' } })),
      editor);
    });
  }

  // ---------- roles ----------
  function renderRoles(onRoles) {
    keepFocus(rolesEl, () => fill(rolesEl, h('div.card', null, rolesPanel({
      primary: cand.roles.primary,
      related: cand.roles.related,
      on: new Set(onRoles.map((r) => r.id)),
      counts,
      removable: new Set([...added, ...customs.map(customId)]),
      catalogue: ROLES,
      onToggle,
      onAdd,
      onRemove,
    }))));
  }

  function onToggle(id) {
    const set = cand.roles.primary.some((r) => r.id === id) ? off : relOn;
    if (!set.delete(id)) set.add(id);
    update();
  }

  function onAdd(text) {
    const t = text.toLowerCase();
    const role = ROLES.find((r) => r.label.toLowerCase() === t || r.id.toLowerCase() === t);
    if (!role) {
      if (!customs.some((c) => c.toLowerCase() === t)) customs.push(text);
    } else if (cand.roles.related.some((r) => r.id === role.id)) {
      relOn.add(role.id);
    } else {
      if (!cand.roles.primary.some((r) => r.id === role.id) && !added.includes(role.id)) added.push(role.id);
      off.delete(role.id);
    }
    update();
  }

  function onRemove(id) {
    added = added.filter((a) => a !== id);
    customs = customs.filter((c) => customId(c) !== id);
    off.delete(id);
    update();
  }

  // ---------- filters ----------
  // Every change the reader makes is kept for the next visit; a CV's default country is not, so it can still follow the CV.
  function keepFilters(next) {
    if (next.countries.join() !== filters.countries.join()) countriesChosen = true;
    filters = next;
    storage.set(FILTERS_KEY, { ...filters, countries: countriesChosen ? filters.countries : null });
  }

  function renderFilters() {
    panel = filtersPanel({ filters, onChange: (next) => { keepFilters(next); update(); } });
    panel.setCountryOptions(countryCodes);
    fill(filtersEl, panel.el);
  }

  // A button-driven change: the panel keeps its own controls, so it is re-created.
  function setFilters(patch) {
    keepFilters({ ...filters, ...patch });
    renderFilters();
    update();
  }

  // ---------- input, candidate, run ----------
  function setInput(next) {
    input = next;
    overrides = {};
    added = [];
    customs = [];
    off = new Set();
    relOn = new Set();
    counts = null;
    editing = false;
    const seq = ++countrySeq;
    if (input && source === 'resume' && !countriesChosen) {
      // A resume's default countries need the profiles, so the run waits for them and starts with the right countries.
      resumeDefaults(input.text).then((countries) => {
        if (!alive || seq !== countrySeq) return;
        if (!countriesChosen) filters = { ...filters, countries };
        renderFilters();
        update();
      });
      return;
    }
    if (input) {
      if (!countriesChosen) filters = { ...filters, countries: defaultCountries(profileCountry(profileStore?.profiles?.[profileId]), navigator.language) };
      renderFilters();
    }
    update();
  }

  // The active profile's country, else the resume phone's calling code, else anywhere. Unreadable profiles count as none.
  async function resumeDefaults(text) {
    try {
      profileStore ??= await loadProfileStore();
    } catch (e) {
      log.warn('profiles unreadable', { errName: e?.name });
    }
    return resumeCountries(profileStore?.profiles?.[profileStore.activeProfileId] ?? null, text);
  }

  function update() {
    if (!alive) return;
    if (!input) {
      runSeq += 1;
      cand = null;
      closeCards();
      fill(rolesEl);
      renderExp();
      fill(matchesEl, emptyState({
        iconName: 'briefcase',
        title: 'Start with your CV',
        body: 'Upload a resume or pick a profile above, and every open job it would pass shows here.',
      }));
      return;
    }
    cand = buildCandidate(input, { ...overrides, roles: { add: added }, customRoles: customs });
    const onRoles = [...cand.roles.primary.filter((r) => !off.has(r.id)), ...cand.roles.related.filter((r) => relOn.has(r.id))];
    renderRoles(onRoles);
    renderExp();
    run(onRoles);
  }

  function load(base, groups) {
    const key = [...groups].sort().join(',');
    if (!loads.has(key)) {
      const pending = loadIndex(base, groups);
      loads.set(key, pending);
      pending.catch(() => loads.delete(key));
    }
    return loads.get(key);
  }

  async function run(onRoles) {
    const my = ++runSeq;
    const stale = () => !alive || my !== runSeq;
    if (!onRoles.length) {
      cards = [];
      closeCards();
      fill(matchesEl, note('slate', 'Switch on at least one role above to see matches.'));
      return;
    }
    const groups = [...new Set(onRoles.map((r) => r.group))];
    const base = indexBaseUrl(location.search, import.meta.env.VITE_JOBS_INDEX_URL);
    // Cached shards answer at once: the skeleton only shows when the load takes a moment.
    const wait = setTimeout(() => {
      if (stale()) return;
      closeCards();
      fill(matchesEl, skeleton(3, ['100%', '100%', '100%']).map((el) => { el.classList.add('skel-card'); return el; }));
    }, 200);
    let loaded;
    try {
      loaded = await load(base, groups);
    } catch (e) {
      clearTimeout(wait);
      if (stale()) return;
      log.warn('job index load failed', { errName: e?.name });
      closeCards();
      fill(matchesEl, h('div.jm-error', null, note('clay', 'The job index is not available.'), button('Try again', { size: 'sm', onClick: update })));
      return;
    }
    clearTimeout(wait);
    if (stale()) return;

    const prefs = { ...filters, roles: onRoles };
    const t0 = performance.now();
    // shortcut: scoring runs on the main thread (measured in the browser: ~100 ms for 50k jobs with every related role on, ~55 ms more for the chip counts), move it to a Worker if a loaded set passes ~100k jobs.
    cards = collapseRoles(matchJobs(loaded.jobs, cand, prefs));
    shown = PAGE_SIZE;   // new results start at page one
    log.info('matched', { jobs: loaded.jobs.length, cards: cards.length, ms: Math.round(performance.now() - t0) });
    manifest = loaded.manifest;
    countryCodes = [...new Set(loaded.jobs.flatMap((j) => j.countries))].sort();
    panel.setCountryOptions(countryCodes);
    renderMatches();

    // The related chips count jobs in other groups too (shards already loaded are memoised).
    try {
      const all = await load(base, [...new Set([...groups, ...cand.roles.related.map((r) => r.group)])]);
      if (stale()) return;
      counts = relatedCounts(all.jobs, cand, prefs, cand.roles.related);
      renderRoles(onRoles);
      if (!cards.length) renderMatches();   // the empty state suggests related roles by count
    } catch (e) {
      log.warn('related counts failed', { errName: e?.name });
    }
  }

  /** The server may have charged a credit: the settings pill should say so. */
  async function refreshCredits() {
    const credits = await ctx.getCredits().catch(() => null);
    if (credits !== null && alive) ctx.setCredits(credits);
  }

  // ---------- matches ----------
  function closeCards() {
    for (const handle of handles) handle.close();
    handles = [];
  }

  function renderMatches() {
    closeCards();
    if (!cards.length) {
      const related = cand.roles.related
        .filter((r) => !relOn.has(r.id) && (counts?.get(r.id) || 0) > 0)
        .sort((a, b) => counts.get(b.id) - counts.get(a.id))
        .slice(0, 3);
      const action = h('div.chips', null,
        related.map((r) => button(`Add ${r.label} (${counts.get(r.id)})`, { size: 'sm', onClick: () => { relOn.add(r.id); update(); } })),
        filters.countries.length > 0 && button('Search all countries', { size: 'sm', onClick: () => setFilters({ countries: [] }) }),
        !filters.remoteOk && button('Show remote jobs from other countries', { size: 'sm', onClick: () => setFilters({ remoteOk: true }) }),
        filters.minScore > 50 && button('Lower the minimum to 50%', { size: 'sm', onClick: () => setFilters({ minScore: 50 }) }));
      fill(matchesEl, emptyState({ iconName: 'briefcase', title: `No jobs at ${filters.minScore}% or more`, body: 'Widen the search:', action }));
      return;
    }
    const postings = cards.reduce((n, c) => n + c.jobs.length, 0);
    const generated = new Date(manifest?.generatedAt);
    const date = Number.isNaN(generated.getTime()) ? '' : ` · index of ${new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(generated)}`;
    const deps = {
      explainCandidate: () => ({ ...input, years: cand.years, level: cand.level }),
      tailorResume: () => (source === 'resume' ? resume : { cvText: input.text, parsed: input }),
      unlimited: () => ctx.getUser?.()?.credits === Infinity,
      onCharged: refreshCredits,
    };
    const list = h('div.jobs');
    const add = (from, to) => {
      for (const card of cards.slice(from, to)) {
        const handle = jobCard(card, deps);
        handles.push(handle);
        list.append(handle.el);
      }
    };
    add(0, shown);
    const more = button('', { onClick: () => { const from = shown; shown += PAGE_SIZE; add(from, shown); label(); } });
    const moreRow = h('div.more-row', null, more);
    const label = () => {
      const left = cards.length - shown;
      if (left <= 0) { moreRow.remove(); return; }
      more.querySelector('.btn-label').textContent = `Show ${Math.min(PAGE_SIZE, left)} more`;
    };
    label();
    fill(matchesEl,
      h('div.results-head', null, h('p.results-count', null, `${cards.length} roles · ${postings} postings${date}`)),
      list,
      cards.length > shown && moreRow);
  }

  // ---------- boot ----------
  renderCv();
  renderExp();
  update();
  if (source === 'profile') setSource('profile');

  return {
    unmount() {
      alive = false;
      closeCards();
      switcher.destroy();
      drop?.destroy();
      drop = null;
    },
  };
}
