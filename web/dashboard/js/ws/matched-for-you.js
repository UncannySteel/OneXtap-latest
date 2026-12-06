import { h, ico, fill, uid } from '../ui/dom.js';
import { section, field, select, button, setBusy, note, tag, skeleton, spinner, checkbox } from '../ui/controls.js';
import { fileDrop } from '../ui/file-drop.js';
import { resumeSwitcher } from '../ui/switchers.js';
import { safeHtml, safeHref } from '../ui/safe-html.js';
import { explanationBody } from './fit-explanation.js';
import { storage } from '../util.js';
import { parseResumeFile, MAX_RESUME_LABEL } from '@app/resumeParse.js';
import { getActiveResume, saveParsedResume } from '@app/resumeStore.js';
import { getActiveLegacyProfile } from '@app/profileStore.js';
import { DEFAULT_PROFILE } from '@app/profileDefaults.js';
import { fetchFeedVocabulary, updateMatchProfile, matchJobs, fetchJobDetail, explainJob } from '@app/jobsApi.js';
import { log as baseLog } from '@app/logger.js';

const log = baseLog.child('ui');

// Matched for you: the job feed, matched to a profile built from your resume.
//
//   - ROLES ARE CHOSEN. The role picker (up to 3 of the vocabulary's role
//     families) decides which roles are listed. It exists to make the role
//     accurate; skills still come from the resume, and every job still shows
//     its match percentage.
//   - The match profile is built by the server from the parsed resume, then
//     KEPT ON THIS DEVICE (localStorage, 'onextap_match_profile', CLAUDE.md
//     rule 8). Your edits (roles, level, skills) are kept per resume, so a
//     vocabulary change rebuilds the same profile.
//   - Filters apply at once (debounced): there is no model in a match request.
//   - Job descriptions are network HTML: they only ever reach the page through
//     ui/safe-html.js.
//   - "Why this match?" is the one thing that costs a credit (the server
//     charges it, Premium is free); reopening one already read is free.
//   - Nothing here logs the resume, the skills or the profile.

// ---------- constants ----------

const STORE_KEY = 'onextap_match_profile';
const STORE_VERSION = 1;
const MAX_STORED_PROFILES = 5;
const PAGE_SIZE = 20;
const MAX_LISTED = 400;
const FILTER_DEBOUNCE_MS = 300;
const SKILLS_SHOWN = 12;
const MAX_MATCHED_CHIPS = 5;
const MAX_MISSING_CHIPS = 5;
const MAX_TITLE_CHIPS = 3;
const BAND_STRONG = 80;
const BAND_GOOD = 65;
const LEVEL_LABELS = {
  intern: 'Intern', junior: 'Junior', mid: 'Mid-level', senior: 'Senior', staff: 'Staff', principal: 'Principal', manager: 'Manager',
};
const POSTED_OPTIONS = [
  { value: '', label: 'Any time' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
];

/**
 * The last page(s) of matches, kept across leaving the tab: `{ key, jobs, total }`.
 * Memory only (listings are third-party data, and a reload means a new day's
 * pool). The key is the exact question: resume, profile build and filters.
 */
let lastFeed = null;

// ---------- pure helpers ----------

const asArray = (value) => (Array.isArray(value) ? value : []);
const asObjectArray = (value) => asArray(value).filter((item) => item && typeof item === 'object');
const asStrings = (value) => asArray(value).filter((item) => typeof item === 'string' && item);
const finiteOr = (value, fallback) => (Number.isFinite(value) ? value : fallback);
const isUnavailable = (error) => error?.status === 404 || error?.status === 503;

function relativeTime(iso) {
  const parsed = Date.parse(typeof iso === 'string' ? iso : '');
  if (!Number.isFinite(parsed)) return null;
  const diff = Date.now() - parsed;
  if (diff < 0) return 'just posted';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return minutes <= 1 ? 'just posted' : `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

/** The four plain fields /api/jobs/explain expects (never a built profile). */
function parsedProfileOf(resume) {
  const parsed = resume?.parsed || {};
  return {
    skills: asArray(parsed.skills),
    titles: asArray(parsed.titles),
    seniority: finiteOr(parsed.seniority, null),
    yearsExperience: finiteOr(parsed.yearsExperience, null),
  };
}

// update-match-profile's limits (LIMITS in server/lib/feedProfile.js): over
// one is a 400, so the body is cut to fit instead. Recent entries come first
// in a parsed resume, so a cut keeps the ones that matter.
const RESUME_LIMITS = Object.freeze({ cvTextChars: 60_000, titles: 20, skills: 300, experience: 30, summaryChars: 5_000 });

/** The resume as update-match-profile takes it. */
function resumeBody(resume) {
  const parsed = resume?.parsed || {};
  const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
  return {
    titles: asStrings(parsed.titles).slice(0, RESUME_LIMITS.titles),
    yearsExperience: finiteOr(parsed.yearsExperience, null),
    skills: asStrings(parsed.skills).slice(0, RESUME_LIMITS.skills),
    summary: text(parsed.summary, RESUME_LIMITS.summaryChars),
    experience: asObjectArray(parsed.experience).slice(0, RESUME_LIMITS.experience),
    cvText: text(resume?.cvText, RESUME_LIMITS.cvTextChars),
  };
}

const resumeStamp = (resume) => (resume ? `${resume.id}|${resume.sourceHash || ''}|${resume.parsedAt || ''}` : '');

function normaliseVocabulary(raw) {
  const skills = new Map();
  const skillIdByLabel = new Map();
  for (const item of asObjectArray(raw?.skills)) {
    const id = String(item.id ?? '');
    if (!id) continue;
    const label = String(item.label || id);
    skills.set(id, label);
    skillIdByLabel.set(label.toLowerCase(), id);
  }
  const roles = asObjectArray(raw?.role_families)
    .map((item) => ({ id: String(item.id ?? ''), label: String(item.label || item.id || '') }))
    .filter((item) => item.id);
  return {
    version: raw?.version ?? null,
    skills,
    skillIdByLabel,
    roles,
    roleLabel: new Map(roles.map((r) => [r.id, r.label])),
    levels: asStrings(raw?.levels),
    countries: asStrings(raw?.countries),
    maxRoles: Math.max(1, finiteOr(raw?.max_roles, 3)),
    minScore: Math.min(100, Math.max(0, finiteOr(raw?.min_score, 50))),
  };
}

// Country names for display, in the browser's language.
function regionNames() {
  try {
    return new Intl.DisplayNames([navigator.language || 'en'], { type: 'region' });
  } catch {
    return null;
  }
}

// Profile countries are English names ("United States"), whatever the
// browser's language, so they are matched against English region names.
function englishRegionNames() {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
}

/** The ISO-2 code of the browser's region, when the vocabulary knows it. */
function browserRegion(vocab) {
  try {
    const region = new Intl.Locale(navigator.language || '').region;
    return region && vocab.countries.includes(region) ? region : null;
  } catch {
    return null; // no region in the browser's language
  }
}

/**
 * Where to start the country filter: the active profile's country, else the
 * browser's region, else nowhere. A profile nobody has filled in still says
 * the default country (src/profileDefaults.js), so that one value counts as
 * "not set" whenever the browser names another region.
 */
async function defaultCountries(vocab) {
  const names = englishRegionNames();
  const region = browserRegion(vocab);
  let fromProfile = null;
  try {
    const profile = await getActiveLegacyProfile();
    const country = String(profile?.country || '').trim();
    const folded = country.toLowerCase();
    if (/^[a-z]{2}$/.test(folded) && vocab.countries.includes(folded.toUpperCase())) {
      fromProfile = folded.toUpperCase();
    } else if (folded && names) {
      fromProfile = vocab.countries.find((code) => {
        try { return String(names.of(code) || '').toLowerCase() === folded; } catch { return false; }
      }) || null;
    }
    const untouched = country === DEFAULT_PROFILE.country;
    if (fromProfile && untouched && region && region !== fromProfile) return [region];
  } catch (error) {
    log.warn('active profile country unreadable', { errName: error?.name });
  }
  if (fromProfile) return [fromProfile];
  if (region) return [region];
  return [];
}

const freshFilters = (countries = []) => ({ min_score: 50, countries, remote_ok: true, remote_only: false, posted: '' });

// ---------- the device store (rule 8: this device only) ----------

function readStore() {
  const raw = storage.get(STORE_KEY, null);
  return raw && raw.v === STORE_VERSION && raw.byResume && typeof raw.byResume === 'object' ? raw : { v: STORE_VERSION, byResume: {} };
}

function readEntry(resumeId) {
  const entry = readStore().byResume[resumeId];
  return entry && typeof entry === 'object' && entry.profile && typeof entry.profile === 'object' ? entry : null;
}

function writeEntry(resumeId, entry) {
  const store = readStore();
  store.byResume[resumeId] = entry;
  const ids = Object.keys(store.byResume);
  if (ids.length > MAX_STORED_PROFILES) {
    ids.sort((a, b) => finiteOr(store.byResume[a]?.builtAt, 0) - finiteOr(store.byResume[b]?.builtAt, 0));
    for (const id of ids.slice(0, ids.length - MAX_STORED_PROFILES)) delete store.byResume[id];
  }
  storage.set(STORE_KEY, store);
}

/** What update-match-profile calls "edits": only what the user changed, in a stable order. */
function canonEdits(edits) {
  const out = {};
  if (Array.isArray(edits?.role_families)) out.role_families = edits.role_families.slice();
  if (edits?.seniority) out.seniority = edits.seniority;
  if (asArray(edits?.add_skills).length) out.add_skills = asArray(edits.add_skills).slice().sort();
  if (asArray(edits?.remove_skills).length) out.remove_skills = asArray(edits.remove_skills).slice().sort();
  return out;
}

/** Copies the group a job belongs to: same company, title and place, ignoring case. */
function groupKey(job) {
  return [job?.company_name, job?.title, job?.location_raw].map((part) => String(part || '').trim().toLowerCase()).join('|');
}

function groupJobs(jobs) {
  const groups = new Map();
  for (const job of jobs) {
    const key = groupKey(job);
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { key, best: job, openings: [job] });
    } else {
      group.openings.push(job);
      if (finiteOr(job.match, 0) > finiteOr(group.best.match, 0)) group.best = job;
    }
  }
  return [...groups.values()];
}

const matchTone = (match) => (match >= BAND_STRONG ? 'ink' : match >= BAND_GOOD ? 'olive' : undefined);

// ---------- the view ----------

export function mount(body, ctx) {
  let alive = true;

  // The two inputs everything waits for.
  let vocab = null;
  let vocabState = 'loading';           // loading | ready | unavailable | error
  let vocabError = '';
  let resume = null;
  let resumeLoading = true;
  let lastStamp = null;

  // The match profile of the active resume.
  let entry = null;                      // { stamp, profile, edits, resumeRoles, filters, builtAt }
  let profileState = 'idle';             // idle | building | ready | error | unavailable
  let profileError = '';
  let updating = false;
  let updateError = '';
  let draft = null;
  let rolesOpen = false;
  let skillsExpanded = false;
  let skillError = '';
  let filters = freshFilters();
  let profileSeq = 0;

  // The matches.
  let feed = { state: 'idle', jobs: [], total: 0, error: '', loadingMore: false, moreError: '' };
  let feedSeq = 0;
  let feedTimer = null;
  let cardState = new Map();             // group key -> { detail, openings, explain }
  let explainBusy = false;

  let dropUploading = false;
  let dropError = '';
  let drop = null;

  // ---------- layout ----------
  const resumeSec = h('div');
  const profileSec = h('div');
  const filtersSec = h('div');
  const matchesSec = h('div');
  fill(body, resumeSec, profileSec, filtersSec, matchesSec);

  const switcher = resumeSwitcher({
    toast: ctx.toast,
    onChange: (store) => {
      const id = store?.activeResumeId;
      resume = id && store?.resumes?.[id] ? { id, ...store.resumes[id] } : null;
      resumeLoading = false;
      onResumeChanged();
    },
  });

  const labelOfSkill = (id) => vocab?.skills.get(id) || id;
  const labelOfRole = (id) => vocab?.roleLabel.get(id) || id;
  const labelOfLevel = (id) => LEVEL_LABELS[id] || id;
  const countryName = (code) => {
    try { return regionNames()?.of(code) || code; } catch { return code; }
  };

  /** Re-renders a region and puts focus back on the control that had it. */
  function keepFocus(container, render) {
    const active = document.activeElement;
    const fid = active && container.contains(active) ? active.dataset?.fid : null;
    render();
    if (fid) container.querySelector(`[data-fid="${fid}"]`)?.focus();
  }

  // ---------- resume ----------
  function renderResume() {
    let content;
    if (resumeLoading || resume) {
      drop?.destroy();
      drop = null;
    }
    if (resumeLoading) {
      content = skeleton(2, ['100%', '66%']);
    } else if (!resume) {
      const zone = h('div.drop.drop-tall', null,
        h('div.drop-icon', null, ico(dropUploading ? 'spark' : 'upload', 22)),
        h('div.drop-text', null,
          h('p.drop-title', null, dropUploading ? 'Reading your resume…' : 'Drop a resume here, or use the picker'),
          h('p.drop-sub', null, dropUploading
            ? 'Pulling out your skills and experience.'
            : `Your matches are built from your resume, so there are none until there is one. PDF or image, up to ${MAX_RESUME_LABEL}.`)),
        dropUploading && spinner(),
        dropError && h('p.drop-err', { role: 'alert' }, dropError));
      drop?.destroy();
      drop = fileDrop(zone, {
        isDisabled: () => dropUploading,
        onDragChange: (on) => { if (on && dropError) { dropError = ''; zone.querySelector('.drop-err')?.remove(); } },
        onDrop: handleResumeDrop,
      });
      content = zone;
    } else {
      const parsed = parsedProfileOf(resume);
      content = h('div.chips.resume-summary', null,
        tag(`${parsed.skills.length} skills`, 'ink'),
        tag(Number.isFinite(parsed.yearsExperience) ? `${parsed.yearsExperience} yrs experience` : 'Experience not detected', 'ink'),
        parsed.titles.slice(0, MAX_TITLE_CHIPS).map((title) => tag(title)),
        parsed.titles.length > MAX_TITLE_CHIPS && h('span.meta-note', null, `+${parsed.titles.length - MAX_TITLE_CHIPS} more titles`),
        resume.needsReupload && tag('Re-upload needed', 'amber'));
    }
    fill(resumeSec, section({ label: 'Resume', title: 'What you are matched on', desc: 'Upload a resume or pick one you have used before. Your skills and experience come from it.' },
      h('div.card', null, switcher.el, h('div.resume-body', null, content))));
  }

  async function handleResumeDrop(files) {
    dropError = '';
    if (files.length > 1) {
      dropError = 'Drop one resume at a time.';
      renderResume();
      return;
    }
    dropUploading = true;
    renderResume();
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
      if (alive) renderResume();
    }
  }

  // ---------- the flow: vocabulary + resume -> profile -> matches ----------
  function loadVocabulary() {
    vocabState = 'loading';
    renderAll();
    fetchFeedVocabulary()
      .then((raw) => {
        if (!alive) return;
        vocab = normaliseVocabulary(raw);
        vocabState = vocab.roles.length ? 'ready' : 'unavailable';
        renderAll();
        maybeStart();
      })
      .catch((error) => {
        if (!alive) return;
        log.warn('feed vocabulary failed', { status: error?.status });
        vocabState = isUnavailable(error) ? 'unavailable' : 'error';
        vocabError = error?.message || 'Could not load the job feed.';
        renderAll();
      });
  }

  function onResumeChanged() {
    renderResume();
    const stamp = resumeStamp(resume);
    if (stamp === lastStamp) return;
    lastStamp = stamp;
    profileSeq += 1;
    feedSeq += 1;
    clearTimeout(feedTimer);
    entry = null;
    draft = null;
    profileState = 'idle';
    updateError = '';
    rolesOpen = false;
    skillsExpanded = false;
    cardState = new Map();
    feed = { state: 'idle', jobs: [], total: 0, error: '', loadingMore: false, moreError: '' };
    renderAll();
    maybeStart();
  }

  async function maybeStart() {
    if (!alive || vocabState !== 'ready' || resumeLoading || !resume) return;
    const stamp = resumeStamp(resume);
    const seq = ++profileSeq;
    const stored = readEntry(resume.id);
    const fresh = stored && stored.stamp === stamp ? stored : null;
    filters = { ...freshFilters(), ...(stored?.filters || {}) };
    if (!stored?.filters) {
      const countries = await defaultCountries(vocab);
      if (!alive || seq !== profileSeq) return;
      filters = freshFilters(countries);
    }
    if (fresh && fresh.profile.version === vocab.version) {
      entry = { ...fresh, filters };
      profileState = 'ready';
      initDraft();
      rolesOpen = asArray(entry.profile.role_families).length === 0;
      renderAll();
      if (!rolesOpen) scheduleMatch(0);
      return;
    }
    // A new resume, or a vocabulary that moved: build again, with the same edits when there are any.
    await buildProfile(stored && stored.stamp === stamp ? canonEdits(stored.edits) : {}, { initial: true, previous: stored });
  }

  /**
   * Asks the server for the profile. `initial` is the first build for this
   * resume (the section shows its progress); otherwise it is the user's
   * "Update profile", which keeps the old profile on screen until it lands.
   */
  async function buildProfile(edits, { initial, previous = entry } = {}) {
    const seq = ++profileSeq;
    const stamp = resumeStamp(resume);
    const resumeId = resume.id;
    if (initial) {
      profileState = 'building';
      profileError = '';
    } else {
      updating = true;
      updateError = '';
    }
    renderProfile();
    try {
      const result = await updateMatchProfile({ resume: resumeBody(resume), edits });
      if (!alive || seq !== profileSeq) return;
      const profile = result?.profile;
      if (!profile || typeof profile !== 'object') throw new Error('The job feed sent back something we could not read.');
      profile.skills = asStrings(profile.skills);
      profile.role_families = asStrings(profile.role_families);
      const resumeRoles = profile.role_source === 'resume' ? profile.role_families : (previous?.resumeRoles ?? null);
      entry = { stamp, profile, edits, resumeRoles, filters, builtAt: Date.now() };
      writeEntry(resumeId, entry);
      profileState = 'ready';
      updating = false;
      initDraft();
      rolesOpen = profile.role_families.length === 0;
      feedSeq += 1;
      cardState = new Map();
      feed = { state: 'idle', jobs: [], total: 0, error: '', loadingMore: false, moreError: '' };
      renderAll();
      if (!rolesOpen) scheduleMatch(0);
    } catch (error) {
      if (!alive || seq !== profileSeq) return;
      log.warn('match profile failed', { status: error?.status });
      updating = false;
      if (initial) {
        profileState = isUnavailable(error) ? 'unavailable' : 'error';
        profileError = error?.message || 'Could not build your match profile.';
      } else {
        updateError = error?.message || 'Could not update your match profile.';
      }
      renderAll();
    }
  }

  // ---------- the draft: what the profile section edits ----------
  function initDraft() {
    const profile = entry.profile;
    const edits = entry.edits || {};
    draft = {
      roles: profile.role_families.slice(),
      fromResume: profile.role_source !== 'chosen',
      seniority: typeof profile.seniority === 'string' ? profile.seniority : '',
      seniorityTouched: Boolean(edits.seniority),
      add: new Set(asStrings(edits.add_skills)),
      remove: new Set(asStrings(edits.remove_skills)),
    };
    skillError = '';
  }

  /** The skills the resume itself gave: the profile's, less what an edit added, plus what an edit removed. */
  function resumeOwnSkills() {
    const edits = entry.edits || {};
    const added = new Set(asStrings(edits.add_skills));
    const own = entry.profile.skills.filter((id) => !added.has(id));
    for (const id of asStrings(edits.remove_skills)) if (!own.includes(id)) own.push(id);
    return own;
  }

  function draftSkills() {
    const out = resumeOwnSkills().filter((id) => !draft.remove.has(id));
    for (const id of draft.add) if (!out.includes(id)) out.push(id);
    return out;
  }

  function draftEdits() {
    const edits = {};
    if (!draft.fromResume) edits.role_families = draft.roles.slice();
    if (draft.seniorityTouched && draft.seniority) edits.seniority = draft.seniority;
    if (draft.add.size) edits.add_skills = [...draft.add];
    if (draft.remove.size) edits.remove_skills = [...draft.remove];
    return canonEdits(edits);
  }

  const isDirty = () => Boolean(draft) && JSON.stringify(draftEdits()) !== JSON.stringify(canonEdits(entry.edits));
  const needsRoles = () => Boolean(draft) && !draft.fromResume && draft.roles.length === 0;

  // ---------- the profile section ----------
  let rolesEl = null;
  let skillsEl = null;
  let barEl = null;

  const disclosure = () => h('p.filters-note', null, ico('info', 13),
    h('span', null, 'Building this profile sends your resume to our server, and a summary of it to Supabase, once. The profile is kept on this device.'));

  function renderProfile() {
    rolesEl = null;
    skillsEl = null;
    barEl = null;
    if (vocabState !== 'ready' || !resume || profileState === 'unavailable') {
      fill(profileSec);
      return;
    }
    let content;
    if (profileState === 'building' || profileState === 'idle') {
      content = h('div.card', null,
        h('p.busy-row', null, h('span.spin', { 'aria-hidden': 'true' }), 'Reading your resume into a match profile…'),
        skeleton(3, ['100%', '80%', '60%']),
        disclosure());
    } else if (profileState === 'error') {
      content = h('div.card', null,
        note('amber', h('p', null, profileError), h('button.link-btn', { type: 'button', onclick: () => buildProfile(canonEdits(entry?.edits), { initial: true }) }, 'Try again')),
        disclosure());
    } else {
      rolesEl = h('div.rolepick');
      skillsEl = h('div.skill-chips');
      barEl = h('div.apply-bar');
      const levels = vocab.levels.length ? vocab.levels : Object.keys(LEVEL_LABELS);
      const levelSel = select([
        { value: '', label: 'Not specified' },
        ...levels.map((id) => ({ value: id, label: labelOfLevel(id) })),
      ], {
        value: draft.seniority,
        onchange: (e) => {
          draft.seniority = e.target.value;
          draft.seniorityTouched = Boolean(e.target.value);
          renderBar();
        },
      });
      const listId = uid('skill-list');
      const skillInput = h('input.f-in', {
        type: 'text', id: uid('skill-in'), list: listId, autocomplete: 'off', spellcheck: 'false', placeholder: 'Add a skill',
        'aria-label': 'Add a skill', 'aria-describedby': 'skill-err',
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); addSkill(skillInput); } },
      });
      const skillErr = h('p.f-err', { role: 'alert', id: 'skill-err' });
      skillErr.textContent = skillError;
      skillInput.dataset.fid = 'skill-add';
      content = h('div.card', null,
        rolesEl,
        h('div.fgrid', null, field({ label: 'Seniority', span: 2, control: levelSel, hint: 'Where you are aiming, not only where you have been.' })),
        h('div.f.span-6', null,
          h('label.f-k', { for: skillInput.id }, 'Skills'),
          skillsEl,
          h('div.skill-add', null,
            skillInput,
            h('datalist', { id: listId }, [...vocab.skills.values()].map((label) => h('option', { value: label }))),
            button('Add', { kind: 'ghost', size: 'sm', icon: 'plus', onClick: () => addSkill(skillInput) })),
          skillErr,
          h('p.f-hint', null, 'Skills come from your resume. Remove any that are not really yours, or add ones it left out.')),
        barEl,
        disclosure());
      skillsEl.skillErr = skillErr;
    }
    fill(profileSec, section({ label: 'Match profile', title: 'Your match profile', desc: 'The roles, level and skills your matches are built on.' }, content));
    if (rolesEl) {
      renderRoles();
      renderSkills();
      renderBar();
    }
  }

  // The role picker: a pill that opens a panel of toggle chips.
  const rolesPanelId = uid('roles-panel');
  function renderRoles() {
    if (!rolesEl || !draft) return;
    keepFocus(rolesEl, () => {
      const max = vocab.maxRoles;
      const chosen = draft.roles;
      const full = chosen.length >= max;
      const resumeRoles = asStrings(entry.resumeRoles);
      const summary = chosen.length ? chosen.map(labelOfRole).join(', ') : 'Choose up to ' + max + ' roles';
      const pill = h('button.rolepick-btn', {
        type: 'button',
        'aria-expanded': String(rolesOpen),
        'aria-controls': rolesPanelId,
        'aria-describedby': 'rolepick-hint',
        onclick: () => { rolesOpen = !rolesOpen; renderRoles(); },
      },
      h('span.switch-dot', { 'aria-hidden': 'true' }),
      h('span.rolepick-text', { id: 'rolepick-text', class: chosen.length ? '' : 'is-empty' }, summary),
      h('span.rolepick-count', null, `${chosen.length}/${max}`),
      ico('chevron', 16));
      pill.dataset.fid = 'roles-pill';

      let panel = null;
      if (rolesOpen) {
        panel = h('div.rolepick-panel', { id: rolesPanelId, role: 'group', 'aria-label': 'Roles to list',
          onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); rolesOpen = false; renderRoles(); rolesEl.querySelector('[data-fid="roles-pill"]')?.focus(); } } },
        chosen.length === 0 ? note('amber', h('p', null, 'Choose the roles you want listed.')) : null,
        h('div.chips', null, vocab.roles.map((role) => {
          const on = chosen.includes(role.id);
          const blocked = full && !on;
          const chip = h('button.chip.is-toggle', {
            type: 'button',
            'aria-pressed': String(on),
            'aria-disabled': blocked ? 'true' : null,
            title: blocked ? `Up to ${max} roles. Remove one to add another.` : null,
            onclick: () => toggleRole(role.id),
          }, role.label, resumeRoles.includes(role.id) && h('span.chip-count', null, 'from your resume'));
          chip.dataset.fid = `role-${role.id}`;
          return chip;
        })),
        h('div.rolepick-foot', null,
          h('span.meta-note', { role: 'status', 'aria-live': 'polite' }, `${chosen.length} of ${max} chosen${full ? '. Remove one to add another.' : ''}`),
          !draft.fromResume && h('button.link-btn', { type: 'button', 'data-fid': 'roles-reset', onclick: resetRoles }, 'Use my resume’s roles')));
      }
      fill(rolesEl,
        h('p.f-k', { id: 'rolepick-label' }, 'Roles to list'),
        pill,
        h('p.f-hint', { id: 'rolepick-hint' }, 'Only jobs in these roles are listed. Your skills still come from your resume.'),
        panel);
      pill.setAttribute('aria-labelledby', 'rolepick-label rolepick-text');
    });
  }

  function toggleRole(id) {
    const max = vocab.maxRoles;
    let roles = draft.roles.slice();
    if (roles.includes(id)) roles = roles.filter((r) => r !== id);
    else if (roles.length < max) roles.push(id);
    else return;
    draft.roles = roles;
    draft.fromResume = false;
    renderRoles();
    renderBar();
  }

  function resetRoles() {
    draft.fromResume = true;
    draft.roles = asStrings(entry.resumeRoles).slice(0, vocab.maxRoles);
    if (!draft.roles.length && entry.profile.role_source === 'resume') draft.roles = entry.profile.role_families.slice();
    renderRoles();
    renderBar();
  }

  function renderSkills() {
    if (!skillsEl) return;
    keepFocus(skillsEl, () => {
      const all = draftSkills();
      const shown = skillsExpanded ? all : all.slice(0, SKILLS_SHOWN);
      const hidden = all.length - shown.length;
      fill(skillsEl,
        all.length === 0
          ? h('p.muted', null, 'No skills yet. Add the ones you want matched.')
          : h('div.chips', { role: 'list', 'aria-label': 'Your skills' },
            shown.map((id) => h('span.chip', { role: 'listitem' }, labelOfSkill(id),
              h('button.chip-x', { type: 'button', 'aria-label': `Remove ${labelOfSkill(id)}`, 'data-fid': `skill-x-${id}`, onclick: () => removeSkill(id) }, ico('x', 11)))),
            hidden > 0 && h('button.chip.is-toggle', { type: 'button', 'data-fid': 'skills-more', onclick: () => { skillsExpanded = true; renderSkills(); } }, `+${hidden} more`),
            skillsExpanded && all.length > SKILLS_SHOWN && h('button.link-btn', { type: 'button', 'data-fid': 'skills-less', onclick: () => { skillsExpanded = false; renderSkills(); } }, 'Show fewer')));
    });
  }

  function removeSkill(id) {
    if (draft.add.has(id)) draft.add.delete(id);
    else draft.remove.add(id);
    skillError = '';
    renderSkills();
    renderBar();
    setSkillError('');
  }

  function addSkill(inputEl) {
    const text = inputEl.value.trim();
    if (!text) return;
    const id = vocab.skillIdByLabel.get(text.toLowerCase()) || (vocab.skills.has(text) ? text : null);
    if (!id) {
      setSkillError(`“${text}” is not a skill we match on yet. Pick one from the list.`);
      return;
    }
    if (draft.remove.has(id)) draft.remove.delete(id);
    else if (!draftSkills().includes(id)) draft.add.add(id);
    inputEl.value = '';
    setSkillError('');
    renderSkills();
    renderBar();
    inputEl.focus();
  }

  function setSkillError(message) {
    skillError = message;
    const el = skillsEl?.skillErr;
    if (el) el.textContent = message;
  }

  function renderBar() {
    if (!barEl || !draft) return;
    const dirty = isDirty();
    const blocked = needsRoles();
    const updateBtn = button('Update profile', { kind: 'solid', icon: 'refresh', onClick: doUpdate, disabled: !dirty || blocked || updating });
    if (updating) setBusy(updateBtn, true, 'Updating…');
    const discard = button('Discard changes', { kind: 'ghost', size: 'sm', onClick: () => { initDraft(); renderRoles(); renderSkills(); renderBar(); } });
    discard.hidden = !dirty || updating;
    fill(barEl,
      updateBtn,
      discard,
      h('span.meta-note', { role: 'status' }, updating
        ? 'Rebuilding your profile…'
        : blocked
          ? 'Choose at least one role, or use your resume’s roles.'
          : dirty
            ? 'Not applied yet: the matches below still use the previous profile.'
            : 'These are the roles, level and skills your matches use.'),
      updateError && h('div.apply-err', null, note('clay', h('p', null, updateError))));
    // The form is rebuilt for each state; the error sits under the buttons.
  }

  function doUpdate() {
    if (!draft || !isDirty() || needsRoles() || updating) return;
    buildProfile(draftEdits(), { initial: false });
  }

  // ---------- the filters section ----------
  let countryChipsEl = null;
  function renderFilters() {
    if (vocabState !== 'ready' || !resume || profileState !== 'ready') {
      countryChipsEl = null;
      fill(filtersSec);
      return;
    }
    const minOut = h('output.range-out', { 'aria-hidden': 'true' }, `${filters.min_score}%`);
    const range = h('input.range', {
      type: 'range', min: String(Math.round(vocab.minScore)), max: '100', step: '1', value: String(filters.min_score),
      'aria-valuetext': `${filters.min_score} percent`,
      oninput: (e) => { minOut.textContent = `${e.target.value}%`; e.target.setAttribute('aria-valuetext', `${e.target.value} percent`); },
      onchange: (e) => setFilters({ min_score: Math.round(finiteOr(Number(e.target.value), 50)) }),
    });
    const rangeId = uid('minscore');
    range.id = rangeId;
    countryChipsEl = h('div.country-chips');
    const postedSel = select(POSTED_OPTIONS, { value: filters.posted, onchange: (e) => setFilters({ posted: e.target.value }) });
    const remoteOnly = checkbox({ label: 'Remote only', checked: filters.remote_only, onChange: (on) => { setFilters({ remote_only: on }); syncRemote(); } });
    const includeRemote = checkbox({ label: 'Include remote jobs', checked: filters.remote_only || filters.remote_ok, onChange: (on) => setFilters({ remote_ok: on }) });
    const remoteBox = includeRemote.querySelector('input');
    const syncRemote = () => {
      remoteBox.disabled = filters.remote_only;
      remoteBox.checked = filters.remote_only || filters.remote_ok;
    };
    syncRemote();
    fill(filtersSec, section({ label: 'Filters', title: 'Narrow the list', desc: 'Changes apply straight away.' },
      h('div.card', null,
        h('div.f.span-6', null,
          h('label.f-k', { for: rangeId }, 'Minimum match'),
          h('div.range-row', null, range, minOut),
          h('p.f-hint', null, 'Only jobs scoring at least this are listed.')),
        h('div.f.span-6', null,
          h('p.f-k', { id: 'countries-label' }, 'Countries'),
          countryChipsEl),
        h('div.fgrid', null,
          field({ label: 'Posted within', span: 2, control: postedSel }),
          h('div.f.span-4.f-check', null, h('div.check-row', null, includeRemote, remoteOnly))))));
    renderCountries();
  }

  function renderCountries() {
    if (!countryChipsEl) return;
    keepFocus(countryChipsEl, () => {
      const options = vocab.countries.filter((code) => !filters.countries.includes(code))
        .map((code) => ({ value: code, label: countryName(code) }))
        .sort((a, b) => a.label.localeCompare(b.label));
      const add = select([{ value: '', label: 'Add a country…' }, ...options], {
        value: '',
        'aria-labelledby': 'countries-label',
        onchange: (e) => {
          const code = e.target.value;
          if (code) setFilters({ countries: [...filters.countries, code] }, { rerenderCountries: true });
        },
      });
      add.dataset.fid = 'country-add';
      fill(countryChipsEl,
        filters.countries.length
          ? h('div.chips', { role: 'list', 'aria-label': 'Chosen countries' }, filters.countries.map((code) => h('span.chip', { role: 'listitem' }, countryName(code),
            h('button.chip-x', { type: 'button', 'aria-label': `Remove ${countryName(code)}`, 'data-fid': `country-x-${code}`,
              onclick: () => setFilters({ countries: filters.countries.filter((c) => c !== code) }, { rerenderCountries: true }) }, ico('x', 11)))))
          : h('p.muted', null, 'Anywhere. Add a country to list only jobs there.'),
        options.length > 0 && add);
    });
  }

  function setFilters(patch, { rerenderCountries = false } = {}) {
    filters = { ...filters, ...patch };
    if (entry) {
      entry = { ...entry, filters };
      writeEntry(resume.id, entry);
    }
    if (rerenderCountries) renderCountries();
    scheduleMatch(FILTER_DEBOUNCE_MS);
  }

  // ---------- matching ----------
  const canMatch = () => vocabState === 'ready' && profileState === 'ready' && entry && asArray(entry.profile.role_families).length > 0;

  function matchFilters() {
    return {
      min_score: Math.min(100, Math.max(50, Math.round(finiteOr(filters.min_score, 50)))),
      remote_only: Boolean(filters.remote_only),
      posted_within_days: filters.posted === '7' || filters.posted === '30' ? Number(filters.posted) : null,
    };
  }

  function matchBody(offset) {
    return {
      profile: { ...entry.profile, countries: filters.countries.slice(), remote_ok: filters.remote_only ? true : Boolean(filters.remote_ok) },
      filters: matchFilters(),
      limit: PAGE_SIZE,
      offset,
    };
  }

  const feedKey = () => JSON.stringify([entry.stamp, entry.builtAt, matchFilters(), filters.countries, filters.remote_only || filters.remote_ok]);

  function scheduleMatch(delay) {
    clearTimeout(feedTimer);
    const seq = ++feedSeq;
    if (!canMatch()) {
      feed = { state: 'idle', jobs: [], total: 0, error: '', loadingMore: false, moreError: '' };
      renderMatches();
      return;
    }
    const key = feedKey();
    if (lastFeed && lastFeed.key === key) {
      feed = { state: 'ready', jobs: lastFeed.jobs, total: lastFeed.total, error: '', loadingMore: false, moreError: '' };
      renderMatches();
      return;
    }
    feed = { ...feed, state: 'loading', error: '', jobs: [], total: 0, moreError: '' };
    renderMatches();
    feedTimer = setTimeout(() => runMatch(seq, 0, key), delay);
  }

  async function runMatch(seq, offset, key) {
    try {
      const result = await matchJobs(matchBody(offset));
      if (!alive || seq !== feedSeq) return;
      const incoming = asObjectArray(result?.jobs);
      const have = new Set(feed.jobs.map((job) => job.job_id));
      const jobs = offset === 0 ? incoming : [...feed.jobs, ...incoming.filter((job) => !have.has(job.job_id))];
      const total = finiteOr(result?.total, jobs.length);
      feed = { state: 'ready', jobs, total, error: '', loadingMore: false, moreError: '' };
      lastFeed = { key, jobs, total };
    } catch (error) {
      if (!alive || seq !== feedSeq) return;
      log.warn('job match failed', { status: error?.status, offset });
      if (offset > 0) {
        feed = { ...feed, loadingMore: false, moreError: error?.message || 'Could not load more jobs.' };
      } else if (isUnavailable(error)) {
        feed = { state: 'unavailable', jobs: [], total: 0, error: '', loadingMore: false, moreError: '' };
      } else {
        feed = { state: 'error', jobs: [], total: 0, error: error?.message || 'Could not match jobs.', loadingMore: false, moreError: '' };
      }
    }
    renderMatches();
  }

  function showMore() {
    if (feed.loadingMore || !canMatch()) return;
    feed = { ...feed, loadingMore: true, moreError: '' };
    renderMatches();
    runMatch(feedSeq, feed.jobs.length, feedKey());
  }

  // ---------- the matches section ----------
  function renderMatches() {
    if (!resume) {
      fill(matchesSec);
      return;
    }
    let content;
    let heading = null;
    if (vocabState === 'loading') {
      content = h('div.card', null, skeleton(3, ['100%', '100%', '100%']).map((el) => { el.classList.add('skel-card'); return el; }));
    } else if (vocabState === 'unavailable' || profileState === 'unavailable' || feed.state === 'unavailable') {
      content = unavailableBox();
    } else if (vocabState === 'error') {
      content = h('div.card', null, note('amber', h('p', null, vocabError), h('button.link-btn', { type: 'button', onclick: loadVocabulary }, 'Try again')));
    } else if (profileState !== 'ready') {
      content = h('div.card', null, h('p.muted', null, profileState === 'error' ? 'Your matches appear once your match profile is built.' : 'Building your match profile first…'));
    } else if (!canMatch()) {
      content = h('div.card', null, h('div.empty-box', null, ico('briefcase', 22),
        h('p.empty-title', null, 'Choose the roles you want listed.'),
        h('p.muted', null, 'Your resume did not show a clear role. Pick up to three above and your matches appear.'),
        button('Choose roles', { kind: 'solid', size: 'sm', onClick: () => { rolesOpen = true; renderRoles(); rolesEl?.scrollIntoView({ behavior: 'smooth', block: 'center' }); rolesEl?.querySelector('[data-fid]')?.focus(); } })));
    } else {
      const min = matchFilters().min_score;
      const groups = groupJobs(feed.jobs);
      let list;
      if (feed.state === 'loading') {
        list = h('div.ranking', null,
          h('p.busy-row', { role: 'status' }, h('span.spin', { 'aria-hidden': 'true' }), 'Finding your matches…'),
          skeleton(3, ['100%', '100%', '100%']).map((el) => { el.classList.add('skel-card'); return el; }));
      } else if (feed.state === 'error') {
        list = note('amber', h('p', null, feed.error), h('button.link-btn', { type: 'button', onclick: () => scheduleMatch(0) }, 'Try again'));
      } else if (groups.length === 0) {
        list = h('div.empty-box', null, ico('briefcase', 22),
          h('p.empty-title', null, `No jobs at ${min}% or more right now.`),
          h('p.muted', null, 'Try a lower minimum match, another country, or one more role. New jobs arrive every day.'));
      } else {
        const listed = feed.jobs.length;
        const cap = Math.min(feed.total, MAX_LISTED);
        list = h('div.jobs', null,
          groups.map(renderCard),
          feed.moreError && note('amber', h('p', null, feed.moreError), h('button.link-btn', { type: 'button', onclick: showMore }, 'Try again')),
          listed < cap && h('div.more-row', null, (() => {
            const more = button('Show more', { kind: 'ghost', onClick: showMore, disabled: feed.loadingMore });
            if (feed.loadingMore) setBusy(more, true, 'Loading…');
            return more;
          })()),
          listed >= MAX_LISTED && feed.total > MAX_LISTED && h('p.meta-note', null, `Showing the first ${MAX_LISTED}. Raise the minimum match or choose a country to see fewer, better jobs.`));
      }
      const total = finiteOr(feed.total, 0);
      heading = h('p.results-count', { role: 'status' }, feed.state === 'ready' ? `${total} ${total === 1 ? 'job' : 'jobs'} at ${min}% or more` : '');
      content = h('div.card.results', null, h('div.results-head', null, heading), list);
    }
    fill(matchesSec, section({ label: 'Matches', title: 'Matched for you' }, content));
  }

  function unavailableBox() {
    return h('div.card', null, h('div.empty-box', null, ico('clock', 22),
      h('p.empty-title', null, 'Matched for you is not available yet.'),
      h('p.muted', null, 'The daily job feed is not switched on for this account yet. AI ranking works in the meantime.'),
      ctx.switchJobTab && button('Try AI ranking', { kind: 'solid', size: 'sm', onClick: () => ctx.switchJobTab('rank') })));
  }

  // ---------- a job card ----------
  const stateOf = (key) => {
    if (!cardState.has(key)) cardState.set(key, { detail: { open: false, status: 'idle', html: '', error: '' }, openings: false, explain: { open: false, loading: false, error: '', data: null } });
    return cardState.get(key);
  };

  function refreshCard(key) {
    const old = matchesSec.querySelector(`[data-group="${CSS.escape(key)}"]`);
    const group = groupJobs(feed.jobs).find((g) => g.key === key);
    if (!old || !group) return;
    const active = document.activeElement;
    const fid = active && old.contains(active) ? active.dataset?.fid : null;
    old.replaceWith(renderCard(group));
    if (fid) matchesSec.querySelector(`[data-group="${CSS.escape(key)}"] [data-fid="${fid}"]`)?.focus();
  }

  function renderCard(group) {
    const job = group.best;
    const state = stateOf(group.key);
    const gone = state.detail.status === 'gone';
    const match = finiteOr(job.match, null);
    const posted = relativeTime(job.posted_at);
    const location = job.location_raw || (job.remote_type === 'remote' ? 'Remote' : '');
    const matched = asStrings(job.matched_skills).slice(0, MAX_MATCHED_CHIPS);
    const missing = asStrings(job.missing_skills).slice(0, MAX_MISSING_CHIPS);
    const applyUrl = safeHref(job.apply_url);
    const count = group.openings.length;
    const credits = ctx.getUser?.()?.credits;
    const unlimited = typeof credits === 'number' && !Number.isFinite(credits);   // Premium reports Infinity
    const explain = state.explain;
    const cost = explain.data ? 'ready' : unlimited ? 'free' : '1 credit';

    const detailBtn = button(state.detail.open ? 'Hide details' : 'View details', { kind: 'ghost', size: 'sm', icon: 'file',
      onClick: () => toggleDetail(group), attrs: { 'aria-expanded': String(state.detail.open), 'data-fid': 'detail' } });
    const explainBtn = button('Why this match?', { kind: 'ghost', size: 'sm', icon: 'spark', onClick: () => handleExplain(group),
      disabled: explain.loading || (explainBusy && !explain.data) || gone, attrs: { 'data-fid': 'explain' } });
    explainBtn.append(h('span.btn-cost', null, cost));
    if (explain.loading) setBusy(explainBtn, true, 'Reading…');

    return h('article.job.feed-job', { class: [state.detail.open || explain.open ? 'is-open' : '', gone ? 'is-gone' : ''].filter(Boolean).join(' '), 'data-group': group.key },
      h('div.job-top', null,
        h('div.job-id', null,
          h('h4.job-title', null, job.title || 'Untitled role'),
          h('p.job-meta', null,
            job.company_name && h('span', null, ico('building', 13), job.company_name),
            location && h('span', null, ico('pin', 13), location),
            posted && h('span', null, ico('clock', 13), posted))),
        match !== null && tag(`${Math.round(match)}%`, matchTone(match), { title: 'How well this job matches your profile', 'aria-label': `${Math.round(match)} percent match` })),
      h('div.chips', null,
        count > 1 && h('button.tag.tag-slate.tag-btn', { type: 'button', 'aria-expanded': String(state.openings), 'data-fid': 'openings',
          onclick: () => { state.openings = !state.openings; refreshCard(group.key); } }, `${count} openings`),
        job.remote_type === 'hybrid' && tag('Hybrid'),
        job.remote_type === 'remote' && job.location_raw && tag('Remote', 'ink'),
        job.location_unknown && tag('Location not stated', 'amber', { title: 'The posting does not say where the job is.' }),
        gone && tag('No longer listed', 'clay')),
      matched.length > 0 && h('div.job-signals', null,
        h('p.f-k', null, 'Matched skills'),
        h('div.chips', null, matched.map((id) => tag(labelOfSkill(id), 'olive')))),
      missing.length > 0 && h('p.job-gap', null, `Also asks for: ${missing.map(labelOfSkill).join(', ')}`),
      count > 1 && state.openings && h('ul.openings', { 'aria-label': `${count} openings` },
        group.openings.map((opening, index) => {
          const href = safeHref(opening.apply_url);
          const when = relativeTime(opening.posted_at);
          return h('li', null, href
            ? h('a.link-btn', { href, target: '_blank', rel: 'noopener noreferrer' }, `Opening ${index + 1}${when ? `, posted ${when}` : ''}`)
            : h('span', null, `Opening ${index + 1}${when ? `, posted ${when}` : ''}`));
        })),
      h('div.job-acts', null,
        applyUrl && !gone && h('a.btn.btn-solid.btn-sm', { href: applyUrl, target: '_blank', rel: 'noopener noreferrer' }, ico('external', 14), h('span.btn-label', null, 'Apply on company site')),
        detailBtn,
        explainBtn),
      state.detail.open && detailBody(group, state),
      explain.open && explainBlock(group, state));
  }

  // ---------- job detail ----------
  function detailBody(group, state) {
    const { status, html, error } = state.detail;
    let content;
    if (status === 'loading' || status === 'idle') {
      content = h('div', null, h('p.busy-row', { role: 'status' }, h('span.spin', { 'aria-hidden': 'true' }), 'Loading the posting…'), skeleton(3, ['100%', '100%', '66%']));
    } else if (status === 'gone') {
      content = h('p.muted', { role: 'status' }, 'This job is no longer listed.');
    } else if (status === 'error') {
      content = note('clay', h('p', null, error), h('button.link-btn', { type: 'button', onclick: () => loadDetail(group) }, 'Try again'));
    } else {
      const doc = h('div.job-detail');
      doc.append(safeHtml(html));
      content = doc;
    }
    return h('div.job-detail-wrap', null, content);
  }

  function toggleDetail(group) {
    const state = stateOf(group.key);
    state.detail.open = !state.detail.open;
    if (state.detail.open && state.detail.status !== 'ready' && state.detail.status !== 'gone') {
      loadDetail(group);
      return;
    }
    refreshCard(group.key);
  }

  async function loadDetail(group) {
    const state = stateOf(group.key);
    state.detail = { ...state.detail, open: true, status: 'loading', error: '' };
    refreshCard(group.key);
    try {
      const result = await fetchJobDetail(group.best.job_id);
      if (!alive) return;
      state.detail = { open: state.detail.open, status: 'ready', html: typeof result?.html === 'string' ? result.html : '', error: '' };
    } catch (error) {
      if (!alive) return;
      log.warn('job detail failed', { status: error?.status });
      state.detail = error?.status === 410
        ? { open: true, status: 'gone', html: '', error: '' }
        : { open: true, status: 'error', html: '', error: error?.message || 'Could not load this posting.' };
    }
    refreshCard(group.key);
  }

  // ---------- why this match? ----------
  function explainBlock(group, state) {
    const { loading, error, data } = state.explain;
    let content;
    if (loading) {
      content = h('div', null, h('p.busy-row', { role: 'status' }, h('span.spin', { 'aria-hidden': 'true' }), 'Reading the full posting against your resume…'), skeleton(3, ['100%', '100%', '66%']));
    } else if (error) {
      content = note('clay', h('p', null, error), h('button.link-btn', { type: 'button', onclick: () => handleExplain(group, { retry: true }) }, 'Try again'));
    } else if (data) {
      content = explanationBody(data, false);
    }
    return h('div.explain.explain-inline', null,
      h('div.explain-head', null, button('Close', { kind: 'ghost', size: 'sm', icon: 'x', onClick: () => { state.explain.open = false; refreshCard(group.key); }, attrs: { 'data-fid': 'explain-close' } })),
      content);
  }

  async function handleExplain(group, { retry = false } = {}) {
    const state = stateOf(group.key);
    if (state.explain.data && !retry) {
      state.explain.open = !state.explain.open;
      refreshCard(group.key);
      return;
    }
    if (explainBusy) return;
    const job = group.best;
    explainBusy = true;
    state.explain = { open: true, loading: true, error: '', data: null };
    refreshAllCards();
    try {
      const analysis = await explainJob({
        job: {
          feedJobId: job.job_id,
          title: job.title,
          company: job.company_name,
          location: job.location_raw || '',
          isRemote: job.remote_type === 'remote',
        },
        corpus: asArray(resume?.corpus),
        resumeProfile: parsedProfileOf(resume),
      });
      if (!alive) return;
      state.explain = { open: true, loading: false, error: '', data: analysis };
      refreshCreditsQuietly();
    } catch (error) {
      log.warn('job explain failed', { status: error?.status });
      if (!alive) return;
      const message = error?.message || 'Could not analyse this job.';
      state.explain = { open: true, loading: false, error: message, data: null };
      ctx.toast(message, 'error');
    } finally {
      explainBusy = false;
    }
    refreshAllCards();
  }

  // Every card's button hangs on explainBusy, so they all redraw around one.
  function refreshAllCards() {
    for (const g of groupJobs(feed.jobs)) refreshCard(g.key);
  }

  /** The server charged a credit: the settings pill should say so. */
  async function refreshCreditsQuietly() {
    try {
      const credits = await ctx.getCredits();
      if (credits !== null && alive) ctx.setCredits(credits);
    } catch {
      /* the pill catches up on the next read */
    }
  }

  // ---------- all of it ----------
  function renderAll() {
    renderResume();
    renderProfile();
    renderFilters();
    renderMatches();
  }

  // ---------- boot ----------
  renderResume();
  getActiveResume()
    .then((record) => {
      if (!alive || !resumeLoading) return;   // the switcher answered first
      resume = record;
      resumeLoading = false;
      onResumeChanged();
    })
    .catch((error) => {
      log.warn('active resume read failed', error?.message || error);
      if (!alive || !resumeLoading) return;
      resume = null;
      resumeLoading = false;
      onResumeChanged();
    });
  loadVocabulary();

  return {
    unmount() {
      alive = false;
      clearTimeout(feedTimer);
      drop?.destroy();
      switcher.destroy();
    },
  };
}
