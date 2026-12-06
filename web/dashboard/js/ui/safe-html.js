// Renders HTML that came over the network, without ever letting the browser
// parse it into the live page.
//
// The text is parsed by DOMParser into an INERT document (no scripts run, no
// images load, no handlers fire), and only an allowlist of tags is rebuilt
// with document.createElement / createTextNode in the real one. Nothing here
// assigns network text to innerHTML or outerHTML or uses insertAdjacentHTML
// (CLAUDE.md rule 11 on logging aside, this is the dashboard's one rule for
// third-party markup: the job feed's descriptions come from other companies).
//
//   - allowed tags are rebuilt bare: no attributes, except `a`;
//   - `a` keeps an href only when it parses as http or https, and always gets
//     rel="noopener noreferrer nofollow" and target="_blank";
//   - any other element is unwrapped: its text stays, its tag goes;
//   - script, style, iframe, object, embed, svg, math, template and noscript
//     are dropped with everything inside them.

const ALLOWED = new Set(['p', 'br', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'h2', 'h3', 'h4', 'blockquote', 'code', 'pre', 'a']);
const DROPPED = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'noscript']);
const VOID = new Set(['br']);
// Deeper than any real posting; past it the text is kept and the markup is not.
const MAX_DEPTH = 40;

/** The href as a string when it is an absolute http(s) URL, else null. */
export function safeHref(value) {
  try {
    const url = new URL(String(value || '').trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function rebuild(source, target, depth) {
  for (const node of source.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      target.append(document.createTextNode(node.data));
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;   // comments, processing instructions
    const name = node.localName;
    if (DROPPED.has(name)) continue;
    if (depth >= MAX_DEPTH) {
      target.append(document.createTextNode(node.textContent || ''));
      continue;
    }
    if (!ALLOWED.has(name)) {
      rebuild(node, target, depth + 1);   // unwrapped
      continue;
    }
    const el = document.createElement(name);
    if (name === 'a') {
      const href = safeHref(node.getAttribute('href'));
      if (href) el.setAttribute('href', href);
      el.setAttribute('rel', 'noopener noreferrer nofollow');
      el.setAttribute('target', '_blank');
    }
    if (!VOID.has(name)) rebuild(node, el, depth + 1);
    target.append(el);
  }
}

/**
 * @param {unknown} html Untrusted markup (anything else renders as nothing).
 * @returns {DocumentFragment} Safe nodes of the live document, ready to append.
 */
export function safeHtml(html) {
  const fragment = document.createDocumentFragment();
  if (typeof html !== 'string' || !html) return fragment;
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  if (parsed.body) rebuild(parsed.body, fragment, 0);
  return fragment;
}
