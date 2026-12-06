import { h } from '../ui/dom.js';
import { note, tag } from '../ui/controls.js';

// The fit explanation, as the server's /api/jobs/explain returns it: strengths,
// gaps and tailoring directions. Shared by Job Matches (AI ranking) and
// Matched for you, so both read one analysis the same way.

const asArray = (value) => (Array.isArray(value) ? value : []);

export const severityTone = (severity) => (severity === 'blocking' ? 'clay' : severity === 'significant' ? 'amber' : 'olive');

export function explanationBody(data, snippet) {
  const strengths = asArray(data.strengths);
  const gaps = asArray(data.gaps);
  const suggestions = asArray(data.tailoringSuggestions);
  return h('div.explain-body', null,
    data.fitAnalysis && h('div.explain-analysis', null,
      String(data.fitAnalysis).split(/\n{2,}/).filter(Boolean).map((p) => h('p', null, p))),
    strengths.length > 0 && h('div.explain-block', null,
      h('p.label', null, 'Strengths'),
      h('ul.explain-list', null, strengths.map((item) => h('li.is-strength', null,
        h('p.explain-req', null, item?.requirement || 'Strength'),
        item?.evidence && h('p.explain-ev', null, item.evidence))))),
    gaps.length > 0 && h('div.explain-block', null,
      h('p.label', null, 'Gaps'),
      h('ul.explain-list', null, gaps.map((item) => h('li', null,
        h('div.explain-req-row', null,
          h('p.explain-req', null, item?.requirement || 'Gap'),
          item?.severity && tag(item.severity, severityTone(item.severity))),
        item?.evidence && h('p.explain-ev', null, item.evidence))))),
    suggestions.length > 0 && h('div.explain-block', null,
      h('p.label', null, 'How to tailor your application'),
      // Advice, not replacement text: nothing here is rewritten prose.
      h('p.meta-note', null, 'These are directions to take, not rewritten text. The wording stays yours.'),
      h('ul.explain-list', null, suggestions.map((item) => (typeof item === 'string'
        ? h('li', null, h('p', null, item))
        : h('li', null,
          item?.corpusRef && tag(item.corpusRef),
          item?.currentText && h('div.explain-quote', null, h('p.f-k', null, 'Your current wording'), h('blockquote', null, item.currentText)),
          item?.suggestedAngle && h('div', null, h('p.f-k', null, 'Angle to take'), h('p', null, item.suggestedAngle)),
          item?.reason && h('div', null, h('p.f-k', null, 'Why'), h('p.explain-ev', null, item.reason))))))),
    snippet && note('amber', h('p', null, 'Only a short excerpt of this posting was available, so this analysis reads a partial description. Open the posting for the full requirements.')));
}
