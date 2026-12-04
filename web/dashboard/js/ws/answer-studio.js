import { h, ico, fill } from '../ui/dom.js';
import { section, field, input, select, textarea, button, iconButton, setBusy, note, tag, emptyState } from '../ui/controls.js';
import { fabricationNotice } from '../ui/fabrication.js';
import { profileSwitcher } from '../ui/switchers.js';
import {
  AI_TIMEOUT_SEC, ANSWER_STYLE_INSTRUCTIONS, ANSWER_STYLE_OPTIONS, withTimeout,
} from '@app/answerStudio.js';
import { DEFAULT_APPLICATION_TYPE, getApplicationTypeConfig } from '@app/applicationTypes.js';
import { getAccessToken } from '@app/auth.js';
import { ANSWER_STUDIO_MODEL, API_URL } from '@app/config.js';
import { answerTaskHint } from '../application-type.js';
import { creditManager } from '@app/creditManager.js';
import { DEFAULT_PROFILE } from '@app/profileDefaults.js';
import { getActiveLegacyProfile, loadProfileStore, saveLegacyUserProfile } from '@app/profileStore.js';
import { loadFabricationCorpus } from '@app/fabricationCorpus.js';
import { log as baseLog } from '@app/logger.js';
import { fetchOrExplain, requestError } from '@app/requestError.js';

const log = baseLog.child('ui');

// Answer Studio — save reusable application answers and improve them with AI,
// as the backend's VaultPage had it. Generation is POST
// /api/answer-vault/generate (Groq), with the same prompt, tone presets and
// fabrication check (the active resume's corpus goes along when there is one).
//
// Credit rule: one credit buys the FIRST generation for an answer and two
// follow-up improvements to it (three until 2026-10-20, the owner's call),
// which are free for 30 days. Premium
// never pays. The server charges, inside the generate call (kind 'answer'):
// it grants the improvements as an allowance, whose id this page sends back
// on the next call, and answers with `charge` — the balance and the
// improvements left. A failed generation is given back by the server, so it
// costs nothing. The saved answer keeps the allowance id (`aiAllowanceId`) and
// `aiImprovementsLeft`, which only mirrors the server's count for display.
//
// Job context: the pasted description (and company). The popup additionally
// reads the job page it is opened on; the dashboard does not try to, because
// from here "the active tab" is the dashboard itself — its own text is not a
// job description, and sending it as one would tailor the answer to nothing.
//
// The application type (ctx.applicationType) names this workspace (main.js)
// and words the task hint: a College or Scholarship answer is an essay for
// its committee (js/application-type.js). Generating sends its id as
// `applicationType`.

const allowanceOf = (item) => (typeof item?.aiAllowanceId === 'string' && item.aiAllowanceId ? item.aiAllowanceId : null);

// An answer saved before the server kept count has a number and no allowance:
// the server never granted those improvements, so they show as none.
const normalizeVault = (items = []) => (Array.isArray(items) ? items : []).map((item) => ({
  ...item,
  aiAllowanceId: allowanceOf(item),
  aiImprovementsLeft: allowanceOf(item) && Number.isFinite(Number(item?.aiImprovementsLeft)) ? Math.max(0, Number(item.aiImprovementsLeft)) : 0,
}));

/** A credit count from the server: a number, or null for anything else (CLAUDE.md rule 3). */
const finiteOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export function mount(body, ctx) {
  // The application type this browser picked: what the AI is asked to write.
  const appType = ctx.applicationType ?? getApplicationTypeConfig(DEFAULT_APPLICATION_TYPE);
  let alive = true;
  let profile = { ...DEFAULT_PROFILE, vault: normalizeVault(DEFAULT_PROFILE.vault) };
  let activeId = null;
  let generatedOnce = false;
  let improvementsLeft = 0;  // mirrors the server's count for allowanceId
  let allowanceId = null;    // the improvements the server granted this answer
  let generating = false;
  let credits = null;       // number, Infinity (premium), or null (not read)
  let creditsError = '';
  let premium = false;
  let flags = [];

  // An unsaved answer and the improvements its credit bought, kept for this
  // tab (sessionStorage, on the device: CLAUDE.md rule 8) so a reload does
  // not lose what was paid for. A saved answer keeps its own allowance
  // (aiAllowanceId); starting another answer drops this one.
  const DRAFT_KEY = 'onextap_answer_draft';
  const readDraft = () => {
    try {
      const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null');
      return d && typeof d === 'object' && typeof d.allowanceId === 'string' && d.allowanceId ? d : null;
    } catch {
      return null;
    }
  };
  const writeDraft = (draft) => {
    try {
      if (draft) sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
      else sessionStorage.removeItem(DRAFT_KEY);
    } catch { /* storage unavailable: nothing is kept */ }
  };
  let restoreDraft = true;  // the first load() only

  // ---------- the editor ----------
  const question = input({ placeholder: 'e.g. Why do you want to work here?' });
  const company = input({ placeholder: 'Optional — the company you are applying to' });
  const jd = textarea({ rows: 5, placeholder: 'Optional — paste the job description to tailor the answer to the role' });
  const tone = select(ANSWER_STYLE_OPTIONS.map((o) => ({ value: o.value, label: o.label })), { value: 'balanced' });
  const answer = textarea({ rows: 8, placeholder: 'Optional — your own draft. Generate writes one; Improve rewrites what is here.' });

  const saveBtn = button('Save answer', { kind: 'solid', icon: 'save', onClick: saveToVault });
  const aiBtn = button('Generate answer', { kind: 'citrine', icon: 'spark', onClick: improve });
  const cancelEdit = button('New answer', { kind: 'ghost', size: 'sm', icon: 'plus', onClick: () => resetEditor() });
  const meta = h('div.editor-meta');
  const messages = h('div.editor-messages');
  const editingLabel = h('p.label.editor-editing');

  const editor = h('div.card.editor', null,
    editingLabel,
    h('div.fgrid', null,
      field({ label: 'Question', span: 6, control: question }),
      field({ label: 'Company', span: 3, control: company }),
      field({ label: 'Tone', span: 3, control: tone }),
      field({ label: 'Job description', span: 6, control: jd }),
      field({ label: 'Your answer', span: 6, control: answer })),
    h('div.editor-actions', null, saveBtn, aiBtn, cancelEdit, meta),
    messages);

  const savedSec = h('div');

  const switcher = profileSwitcher({ onChange: () => load() });

  fill(body,
    h('div.ws-toolbar', null, switcher.el,
      h('p.ws-toolbar-note', null, 'Saved answers belong to the selected profile, and the extension fills from them.')),
    section({ label: 'Write', title: 'Answer a question', desc: 'Type the question, paste the job description if you have it, and let the AI draft or sharpen your answer.' }, editor),
    savedSec);

  // Typing a new question starts a new answer, unless one is being edited.
  question.addEventListener('input', () => {
    clearError();
    if (!activeId) {
      generatedOnce = false;
      improvementsLeft = 0;
      allowanceId = null;
      writeDraft(null);
    }
    refreshControls();
  });
  answer.addEventListener('input', refreshControls);
  [company, jd, tone].forEach((el) => el.addEventListener('input', clearError));

  let errorText = '';
  function clearError() {
    if (!errorText) return;
    errorText = '';
    renderMessages();
  }

  // ---------- rendering ----------
  function refreshControls() {
    const q = question.value.trim();
    const a = answer.value.trim();
    saveBtn.disabled = !q || !a;
    if (!generating) {
      aiBtn.disabled = !q;
      aiBtn.querySelector('.btn-label').textContent = !a ? 'Generate answer' : generatedOnce ? 'Improve answer' : 'Generate answer';
    }
    cancelEdit.hidden = !activeId && !q && !a;
    editingLabel.textContent = activeId ? 'Editing a saved answer' : 'New answer';
    // Premium is Infinity (CLAUDE.md rule 3): only a finite count is printed.
    const count = Number.isFinite(credits) ? credits : null;
    fill(meta,
      premium
        ? tag('Premium · unlimited', 'ink')
        : count === null
          ? null
          : h('span.credit-pill', { class: count === 0 ? 'is-empty' : '' }, ico('coins', 13), `${count} credit${count === 1 ? '' : 's'} left`),
      !premium && count !== null && h('span.meta-note', null, `Free improvements on this answer: ${improvementsLeft}`));
  }

  function renderMessages() {
    fill(messages,
      !premium && h('p.editor-rule', null,
        '1 credit writes an answer and includes 2 free improvements to it, for 30 days. Improvements left are kept with each saved answer.'),
      creditsError && note('amber',
        h('p', null, `Couldn’t load your credits: ${creditsError}`),
        h('button.link-btn', { type: 'button', onclick: loadCredits }, 'Try again')),
      errorText && note('clay',
        h('p', null, errorText),
        /no credits/i.test(errorText) && h('button.link-btn', { type: 'button', onclick: () => ctx.openSubscription() }, 'See Premium')),
      !generating && fabricationNotice(flags));
  }

  function renderSaved() {
    const vault = profile.vault || [];
    fill(savedSec, section({ label: 'Saved', title: `Saved answers${vault.length ? ` (${vault.length})` : ''}` },
      vault.length
        ? h('div.saved', null, vault.map((item) => h('article.saved-item', { class: item.id === activeId ? 'is-active' : '' },
          h('h4.saved-q', null, item.question),
          h('p.saved-a', null, item.answer),
          h('div.saved-foot', null,
            !premium && h('span.meta-note', null, `Free improvements left: ${Math.max(0, Number(item.aiImprovementsLeft || 0))}`),
            h('div.saved-acts', null,
              button('Use in editor', { kind: 'ghost', size: 'sm', icon: 'edit', onClick: () => loadIntoEditor(item) }),
              iconButton('trash', { label: 'Delete this answer', danger: true, onClick: () => removeItem(item.id) }))))))
        : emptyState({ iconName: 'pen', title: 'No saved answers yet', body: 'Write or generate an answer above, then save it. The extension fills application questions from these.' })));
  }

  function resetEditor() {
    writeDraft(null);
    activeId = null;
    question.value = '';
    answer.value = '';
    generatedOnce = false;
    improvementsLeft = 0;
    allowanceId = null;
    flags = [];
    errorText = '';
    refreshControls();
    renderMessages();
    renderSaved();
    // Generate and Save wait for a question: show where it goes.
    question.focus();
  }

  function loadIntoEditor(item) {
    writeDraft(null);
    activeId = item.id;
    question.value = String(item.question || '');
    answer.value = String(item.answer || '');
    allowanceId = premium ? null : allowanceOf(item);
    improvementsLeft = allowanceId ? Math.max(0, Number(item.aiImprovementsLeft || 0)) : 0;
    generatedOnce = true;
    errorText = '';
    flags = [];
    refreshControls();
    renderMessages();
    renderSaved();
    question.focus();
    editor.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---------- data ----------
  async function loadCredits() {
    creditsError = '';
    const res = await creditManager.getCreditsWithStatus();
    if (!alive) return;
    premium = res.isPremium;
    if (res.error) {
      creditsError = res.error;
      credits = null;
    } else {
      credits = premium ? Infinity : (finiteOrNull(res.credits) ?? 0);
      ctx.setCredits(credits);
    }
    refreshControls();
    renderMessages();
    renderSaved();
  }

  /**
   * The `charge` a generation came back with: the balance, and the allowance
   * this answer now holds. The server's count, never one worked out here.
   */
  function applyCharge(charge) {
    if (!charge || typeof charge !== 'object') {
      // A server that did not say: assume nothing was granted, re-read the balance.
      allowanceId = null;
      improvementsLeft = 0;
      loadCredits();
      return;
    }
    if (charge.premium === true) {
      premium = true;
      credits = Infinity;
      ctx.setCredits(credits);
      allowanceId = null;
      improvementsLeft = 0;
      return;
    }
    const balance = finiteOrNull(charge.credits);
    if (balance !== null) {
      credits = balance;
      ctx.setCredits(credits);
    }
    allowanceId = typeof charge.allowanceId === 'string' && charge.allowanceId ? charge.allowanceId : null;
    improvementsLeft = allowanceId ? Math.max(0, finiteOrNull(charge.followUpsLeft) ?? 0) : 0;
  }

  async function load() {
    const draft = restoreDraft ? readDraft() : null;
    restoreDraft = false;
    await loadProfileStore();
    const saved = await getActiveLegacyProfile();
    if (!alive) return;
    profile = saved
      ? { ...DEFAULT_PROFILE, ...saved, vault: normalizeVault(saved.vault ?? DEFAULT_PROFILE.vault) }
      : { ...DEFAULT_PROFILE, vault: normalizeVault(DEFAULT_PROFILE.vault) };
    resetEditor();
    if (draft) {
      // The page was reloaded on an unsaved answer: it and its allowance come back.
      question.value = String(draft.question || '');
      answer.value = String(draft.answer || '');
      allowanceId = draft.allowanceId;
      improvementsLeft = Math.max(0, Number(draft.improvementsLeft) || 0);
      generatedOnce = true;
      writeDraft(draft);
      refreshControls();
    }
  }

  async function persist(nextProfile) {
    profile = nextProfile;
    await saveLegacyUserProfile(profile);
    await ctx.syncToExtension(profile);
  }

  async function saveToVault() {
    const q = question.value.trim();
    const a = answer.value.trim();
    if (!q || !a) return;
    const vault = profile.vault || [];
    const allowance = premium ? { aiAllowanceId: null, aiImprovementsLeft: 0 } : { aiAllowanceId: allowanceId, aiImprovementsLeft: improvementsLeft };
    if (activeId) {
      const next = vault.map((item) => (item.id === activeId
        ? { ...item, question: q, answer: a, ...allowance }
        : item));
      await persist({ ...profile, vault: normalizeVault(next) });
      ctx.toast('Changes saved.');
    } else {
      const duplicate = vault.some((item) => (item.question || '').trim().toLowerCase() === q.toLowerCase()
        || (item.answer || '').trim().toLowerCase() === a.toLowerCase());
      if (duplicate) {
        ctx.toast('That answer is already saved.', 'error');
        return;
      }
      await persist({ ...profile, vault: normalizeVault([...vault, { id: Date.now(), question: q, answer: a, ...allowance }]) });
      ctx.toast('Answer saved.');
    }
    resetEditor();
  }

  async function removeItem(id) {
    await persist({ ...profile, vault: normalizeVault((profile.vault || []).filter((i) => i.id !== id)) });
    if (activeId === id) resetEditor();
    else renderSaved();
    ctx.toast('Answer deleted.');
  }

  /** The answer and its allowance (the server's, mirrored), written back to the saved answer being edited. */
  async function persistActive(nextAnswer) {
    if (!activeId) return;
    const next = (profile.vault || []).map((item) => (item.id === activeId
      ? {
        ...item,
        answer: nextAnswer,
        aiAllowanceId: premium ? null : allowanceId,
        aiImprovementsLeft: premium ? 0 : Math.max(0, Number(improvementsLeft || 0)),
      }
      : item));
    await persist({ ...profile, vault: normalizeVault(next) });
    renderSaved();
  }

  function profileContext() {
    const skills = (profile.skills || []).map((s) => String(s || '').trim()).filter(Boolean).slice(0, 8).join(', ');
    const role = [profile.currentJob?.title, profile.currentJob?.company].map((v) => String(v || '').trim()).filter(Boolean).join(' at ');
    const recent = (profile.experience || [])
      .filter((ex) => ex?.title || ex?.company)
      .slice(0, 2)
      .map((ex) => [String(ex?.title || '').trim(), String(ex?.company || '').trim()].filter(Boolean).join(' at '))
      .filter(Boolean)
      .join(' | ');
    return [
      role ? `Current role: ${role}` : '',
      skills ? `Core skills: ${skills}` : '',
      recent ? `Recent experience: ${recent}` : '',
    ].filter(Boolean).join('\n');
  }

  async function improve() {
    if (generating) return;
    const q = question.value.trim();
    if (!q) {
      errorText = 'Enter a question first.';
      renderMessages();
      return;
    }

    // Taken before the balance read below: a second press during it must not start a second paid run.
    generating = true;
    let latest = credits;
    if (!premium && latest === null) {
      const res = await creditManager.getCreditsWithStatus();
      if (!res.error && Number.isFinite(res.credits)) {
        latest = res.credits;
        credits = res.credits;
      }
    }
    // A hint, to spare a round trip: the server decides what this costs. With
    // the balance unknown, it is the server's call too.
    const consumesCredit = !premium && !(allowanceId && improvementsLeft > 0);
    if (consumesCredit && Number.isFinite(latest) && latest <= 0) {
      generating = false;
      errorText = 'No credits remaining. Premium makes answers unlimited.';
      renderMessages();
      ctx.toast('No credits remaining. Upgrade to continue.', 'error');
      return;
    }

    errorText = '';
    flags = [];
    const draft = answer.value.trim();
    setBusy(aiBtn, true, draft ? 'Improving…' : 'Writing…');
    renderMessages();
    ctx.toast('The AI is writing…', 'loading');

    try {
      const pasted = jd.value.trim();
      const hasJobContext = !!pasted;
      const jdSnippet = hasJobContext ? pasted.substring(0, 6000) : '';
      const companyName = (company.value.trim() || 'Not specified').trim();
      const taskHint = answerTaskHint(appType, { hasDraft: draft.length > 0, hasJobContext });

      const token = await getAccessToken();
      if (!token) throw new Error('Please sign in first.');
      const corpus = await loadFabricationCorpus();
      const context = profileContext();

      const requestBody = {
        question: q,
        draft,
        jobContext: hasJobContext ? `${companyName ? `Company: ${companyName}\n\n` : ''}${jdSnippet}` : 'Not provided',
        vaultAnswers: (profile.vault || []).map((item) => ({ question: String(item.question || ''), answer: String(item.answer || '') })),
        ...(context ? { profileContext: context } : {}),
        taskHint,
        styleHint: ANSWER_STYLE_INSTRUCTIONS[tone.value] || ANSWER_STYLE_INSTRUCTIONS.balanced,
        model: ANSWER_STUDIO_MODEL,
        ...(corpus.length ? { corpus } : {}),
        // Which kind of application it is for: the server words its prompt by it.
        applicationType: appType.id,
        // What it costs: the server charges, or spends this allowance.
        kind: 'answer',
        ...(allowanceId && !premium ? { allowanceId } : {}),
      };

      const result = await withTimeout(
        fetchOrExplain(`${API_URL}/api/answer-vault/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(requestBody),
        }).then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            log.warn('generate failed', { status: res.status, said: data?.error });
            throw requestError(res.status, data?.error);
          }
          return data;
        }),
        AI_TIMEOUT_SEC * 1000,
        'The AI is taking too long. Check your connection and try again.',
      );
      if (!alive) return;
      const improved = String(result?.text || '').trim();
      if (!improved) throw new Error('The model returned an empty answer. Try again.');

      answer.value = improved;
      generatedOnce = true;
      // Advisory only: the answer stands, and nothing is regenerated.
      flags = Array.isArray(result?.fabricationFlags) ? result.fabricationFlags : [];

      // The server already charged (or spent the allowance); take its word.
      applyCharge(result?.charge);
      if (!activeId) writeDraft(allowanceId && !premium ? { question: q, answer: improved, allowanceId, improvementsLeft } : null);
      if (!premium) {
        try {
          await persistActive(improved);
        } catch (persistErr) {
          log.warn('Could not persist the improvement balance:', persistErr);
        }
      }

      ctx.toast(hasJobContext
        ? 'Answer written for this job description.'
        : 'Answer written. Paste a job description and improve it to tailor it to the role.');
    } catch (e) {
      if (!alive) return;
      errorText = e?.message || 'Something went wrong.';
      // The server refused for want of a credit: its balance is zero, whatever this page thought.
      if (!premium && /no credits/i.test(errorText)) {
        credits = 0;
        ctx.setCredits(0);
      }
      ctx.toast(errorText, 'error');
    } finally {
      generating = false;
      if (alive) {
        setBusy(aiBtn, false);
        refreshControls();
        renderMessages();
      }
    }
  }

  refreshControls();
  renderMessages();
  renderSaved();
  load().then(loadCredits);

  return {
    unmount() {
      alive = false;
      switcher.destroy();
    },
  };
}
