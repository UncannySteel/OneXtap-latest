import { h, fill, uid } from '../ui/dom.js';
import { storage } from '../util.js';
import * as matchedForYou from './matched-for-you.js';
import * as jobMatches from './job-matches.js';

// The Job Matches workspace: two ways to read the same pool, as tabs.
//
//   feed  "Matched for you": the daily feed, matched on a profile built from
//         your resume, in roles you choose (matched-for-you.js). The default.
//   rank  "AI ranking": the resume ranked by a model on demand (job-matches.js).
//
// One view is mounted at a time; the other is unmounted, so a tab you are not
// reading holds no timers and no requests. The choice is kept in the
// dashboard's UI storage.

const TAB_KEY = 'dashboard.jobs.tab';
const TABS = [
  { id: 'feed', label: 'Matched for you', view: matchedForYou },
  { id: 'rank', label: 'AI ranking', view: jobMatches },
];

export function mount(body, ctx) {
  const saved = storage.get(TAB_KEY, 'feed');
  let activeId = TABS.some((t) => t.id === saved) ? saved : 'feed';
  let mounted = null;
  let alive = true;

  const base = uid('jobtab');
  const tabEls = new Map();
  const panel = h('div.job-panel', { role: 'tabpanel', tabindex: '-1' });

  const list = h('div.job-tabs', { role: 'tablist', 'aria-label': 'Ways to find jobs' },
    TABS.map((tab) => {
      const el = h('button.job-tab', {
        type: 'button',
        role: 'tab',
        id: `${base}-${tab.id}`,
        'aria-controls': `${base}-panel`,
        onclick: () => select(tab.id),
        onkeydown: (e) => onKey(e, tab.id),
      }, tab.label);
      tabEls.set(tab.id, el);
      return el;
    }));
  panel.id = `${base}-panel`;
  fill(body, list, panel);

  // A sub-view's context: the shell's own, with live getters kept (a spread
  // would freeze `applicationType` and `hasExtension`), plus the tab switch.
  const subContext = Object.defineProperties({}, {
    ...Object.getOwnPropertyDescriptors(ctx),
    switchJobTab: { value: (id) => select(id), enumerable: true },
  });

  function onKey(event, id) {
    const index = TABS.findIndex((t) => t.id === id);
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TABS.length - 1;
    if (next < 0) return;
    event.preventDefault();
    select(TABS[next].id, { focus: true });
  }

  function select(id, { focus = false } = {}) {
    if (!alive || !TABS.some((t) => t.id === id)) return;
    const changed = id !== activeId || !mounted;
    activeId = id;
    storage.set(TAB_KEY, id);
    for (const [tabId, el] of tabEls) {
      const on = tabId === id;
      el.setAttribute('aria-selected', String(on));
      el.tabIndex = on ? 0 : -1;
    }
    panel.setAttribute('aria-labelledby', `${base}-${id}`);
    if (focus) tabEls.get(id)?.focus();
    if (!changed) return;
    mounted?.unmount?.();
    mounted = null;
    panel.replaceChildren();
    mounted = TABS.find((t) => t.id === id).view.mount(panel, subContext) ?? null;
  }

  select(activeId);

  return {
    unmount() {
      alive = false;
      mounted?.unmount?.();
      mounted = null;
    },
  };
}
