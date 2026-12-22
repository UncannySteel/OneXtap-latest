import { h, ico, uid } from '../ui/dom.js';
import { button } from '../ui/controls.js';

const TIERS = [['secondary', 'Good fit'], ['adjacent', 'Stretch']];

/** The Roles filter. primary/related: RoleRef[] (C5). on: Set of switched-on role ids. counts: Map(roleId → number) for the related
 *  chips, or null while they load (then no count is shown). removable: Set of primary role ids the user added (they get an × instead of a toggle).
 *  catalogue: ROLES (C1), offered in the search list. onToggle(id), onAdd(text) (the trimmed typed text; the view decides catalogue vs custom),
 *  onRemove(id). → HTMLElement */
export function rolesPanel({ primary, related, on, counts, removable, catalogue, onToggle, onAdd, onRemove }) {
  const toggle = (r, ...extra) => h('button.chip', {
    type: 'button',
    'aria-pressed': String(on.has(r.id)),
    'data-fid': `role-${r.id}`,
    onclick: () => onToggle(r.id),
  }, r.label, ...extra);

  const group = (title, chips) => h('div.jm-role-group', null,
    h('p.f-k', null, title),
    h('div.chips', { role: 'group', 'aria-label': title }, chips));

  const inputId = uid('role-add');
  const listId = uid('role-list');
  const text = h('input.f-in', {
    id: inputId,
    type: 'text',
    list: listId,
    placeholder: 'Search roles or type a job title',
    maxlength: 80,
    autocomplete: 'off',
    'data-fid': 'role-add',
  });

  const yours = group('Your roles', primary.map((r) => (removable.has(r.id)
    ? h('span.chip.is-on', null, r.label,
      h('button.chip-x', { type: 'button', 'aria-label': `Remove ${r.label}`, 'data-fid': `x-${r.id}`, onclick: () => onRemove(r.id) }, ico('x', 11)))
    : toggle(r))));
  if (!primary.length) yours.append(h('p.muted', null, 'No role found in your CV yet. Add one below.'));

  return h('div.jm-roles', null,
    yours,
    TIERS.map(([tier, title]) => {
      const roles = related.filter((r) => r.tier === tier);
      return roles.length && group(title, roles.map((r) => toggle(r, counts && h('span.chip-count', null, `(${counts.get(r.id) ?? 0})`))));
    }),
    h('form.skill-add', {
      onsubmit: (e) => {
        e.preventDefault();
        const value = text.value.trim();
        if (!value) return;
        text.value = '';
        onAdd(value);
      },
    },
    h('label.f-k', { for: inputId }, 'Add a role'),
    text,
    h('datalist', { id: listId }, [...catalogue].sort((a, b) => a.label.localeCompare(b.label)).map((r) => h('option', { value: r.label }))),
    button('Add', { size: 'sm', type: 'submit', icon: 'plus' })),
    h('p.f-hint', null, 'Pick a role from the list, or type any job title to match on it.'));
}
