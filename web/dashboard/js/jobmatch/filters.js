import { h, fill, ico, uid } from '../ui/dom.js';
import { field, select, checkbox } from '../ui/controls.js';

const POSTED_OPTIONS = [
  { value: '', label: 'Any time' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
];

/** The Filters card. filters = { minScore, countries, remoteOnly, remoteOk, postedWithinDays } (C6 prefs names; the defaults are the view's job).
 *  onChange(next) gets a new whole filters object after every change (the slider on release, not while dragging).
 *  → { el, setCountryOptions(codes) }: setCountryOptions gives the ISO codes offered in "Add a country…" (codes already chosen are left out). */
export function filtersPanel({ filters, onChange }) {
  let current = { ...filters, countries: [...filters.countries] };
  let codes = [];
  const emit = (patch) => {
    current = { ...current, ...patch };
    onChange({ ...current, countries: [...current.countries] });
  };

  let names = null;
  try { names = new Intl.DisplayNames([navigator.language || 'en'], { type: 'region' }); } catch { /* falls back to the code */ }
  const countryName = (code) => {
    try { return names?.of(code) || code; } catch { return code; }
  };

  const minOut = h('output.range-out', { 'aria-hidden': 'true' }, `${current.minScore}%`);
  const range = h('input.range', {
    type: 'range', min: '50', max: '100', step: '1', value: String(current.minScore),
    'aria-valuetext': `${current.minScore} percent`,
    oninput: (e) => {
      minOut.textContent = `${e.target.value}%`;
      e.target.setAttribute('aria-valuetext', `${e.target.value} percent`);
    },
    onchange: (e) => emit({ minScore: Math.min(100, Math.max(50, Math.round(Number(e.target.value)) || 50)) }),
  });
  const rangeId = uid('minscore');
  range.id = rangeId;

  const labelId = uid('countries-label');
  const countriesEl = h('div.country-chips');

  // Re-renders only the countries area and puts focus back on the control that had it.
  function renderCountries() {
    const active = document.activeElement;
    const fid = active && countriesEl.contains(active) ? active.dataset?.fid : null;
    const options = codes.filter((code) => /^[A-Z]{2}$/.test(code) && !current.countries.includes(code))
      .map((code) => ({ value: code, label: countryName(code) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const add = select([{ value: '', label: 'Add a country…' }, ...options], {
      value: '',
      'aria-labelledby': labelId,
      onchange: (e) => {
        const code = e.target.value;
        if (code) { emit({ countries: [...current.countries, code] }); renderCountries(); }
      },
    });
    add.dataset.fid = 'country-add';
    fill(countriesEl,
      current.countries.length
        ? h('div.chips', { role: 'list', 'aria-label': 'Chosen countries' }, current.countries.map((code) => h('span.chip', { role: 'listitem' }, countryName(code),
          h('button.chip-x', { type: 'button', 'aria-label': `Remove ${countryName(code)}`, 'data-fid': `country-x-${code}`,
            onclick: () => { emit({ countries: current.countries.filter((c) => c !== code) }); renderCountries(); } }, ico('x', 11)))))
        : h('p.muted', null, 'Anywhere. Add a country to list only jobs there.'),
      options.length > 0 && add,
      current.countries.length > 0 && h('p.f-hint', null, 'Only jobs that name a chosen country are listed. Remote jobs from elsewhere have their own switch below.'));
    if (fid) countriesEl.querySelector(`[data-fid="${fid}"]`)?.focus();
  }
  renderCountries();

  const postedSel = select(POSTED_OPTIONS, {
    value: current.postedWithinDays == null ? '' : String(current.postedWithinDays),
    onchange: (e) => emit({ postedWithinDays: e.target.value ? Number(e.target.value) : null }),
  });

  const el = h('div.card', null,
    h('div.f.span-6', null,
      h('label.f-k', { for: rangeId }, 'Minimum match'),
      h('div.range-row', null, range, minOut),
      h('p.f-hint', null, 'Only jobs scoring at least this are listed.')),
    h('div.f.span-6', null,
      h('label.f-k', { id: labelId }, 'Countries'),
      countriesEl),
    h('div.fgrid', null,
      field({ label: 'Posted within', span: 2, control: postedSel }),
      h('div.f.span-4.f-check', null, h('div.check-row', null,
        checkbox({ label: 'Remote only', checked: current.remoteOnly, onChange: (on) => emit({ remoteOnly: on }) }),
        checkbox({ label: 'Show remote jobs from other countries', checked: current.remoteOk, onChange: (on) => emit({ remoteOk: on }) })))));

  return {
    el,
    setCountryOptions(next) {
      codes = next;
      renderCountries();
    },
  };
}
