/**
 * HTML to plain text for the job collector.
 *
 * ATS descriptions arrive as HTML (Lever `lists[].content`) or as HTML that
 * has itself been entity-escaped (Greenhouse `content`: `&lt;p&gt;...`). The
 * matcher needs readable text with paragraph and bullet structure, not
 * markup. This is deliberately not a parser: it handles the markup ATS
 * editors produce and degrades to "leave it alone" on anything else.
 *
 * Order matters for escaped input: entities are decoded once BEFORE tags are
 * stripped (otherwise `&lt;p&gt;` would survive as literal text), and decoded
 * again afterwards for the entities inside the text itself.
 *
 * htmlToText never throws and returns '' for anything that is not a string.
 */

const NAMED = {
  nbsp: '\xa0',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  ndash: '–',
  mdash: '—',
  hellip: '…',
  bull: '•',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
};

const ENTITY_RE = /&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g;

// Sentinel for a list item, so the bullet can be glued to its text even when
// the item wraps its content in <p> ("<li><p>text</p></li>").
const BULLET = '\u0001';

function decodeEntities(text) {
  return text.replace(ENTITY_RE, (match, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      return valid ? String.fromCodePoint(code) : match;
    }
    return Object.hasOwn(NAMED, body) ? NAMED[body] : match;
  });
}

// Some authors store `&amp;amp;` or `&amp;#39;` in their HTML (their own
// pages show "Scan &amp; Pay"), so one decode still leaves entities in the
// text. Decode again while the text still holds an entity we know, at most
// twice more. Safe because this runs on TEXT, after tags are stripped (a
// decoded `&lt;b&gt;` stays visible "<b>" and is never re-stripped), and
// description_text is never rendered as HTML and never stored: it only feeds
// extraction and the content hash.
function decodeEntitiesAgain(text) {
  let out = text;
  for (let pass = 0; pass < 2; pass += 1) {
    const next = decodeEntities(out);
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Entity decoding for text that is already plain (no tags to strip). */
export function decodeText(text) {
  return typeof text === 'string' ? decodeEntitiesAgain(decodeEntities(text)) : '';
}

const BLOCK_TAGS = 'p|div|br|ul|ol|tr|table|section|article|blockquote|h[1-6]';

/**
 * @param {unknown} html
 * @param {{ escaped?: boolean }} [options] escaped: the markup itself is
 *   entity-escaped (Greenhouse).
 * @returns {string}
 */
export function htmlToText(html, { escaped = false } = {}) {
  if (typeof html !== 'string') return '';
  try {
    let text = html.replaceAll(BULLET, '');
    if (escaped) text = decodeEntities(text);
    text = text
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<li\b[^>]*>/gi, `\n${BULLET}`)
      .replace(/<\/li\s*>/gi, '\n')
      .replace(new RegExp(`</?(?:${BLOCK_TAGS})\\b[^>]*>`, 'gi'), '\n')
      // Only things shaped like tags: a bare "a < b" in the text survives.
      .replace(/<\/?[a-zA-Z][^>]*>/g, '');
    text = decodeEntitiesAgain(decodeEntities(text))
      .replace(/\xa0/g, ' ')
      .replace(/\r\n?/g, '\n')
      .replace(new RegExp(`${BULLET}\\s*`, 'g'), '• ')
      .replace(/[ \t\f\v]+/g, ' ');
    return text
      .split('\n')
      .map((line) => line.trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      // Consecutive bullets read as one list, not as separate paragraphs.
      .replace(/^(\u2022 [^\n]*)\n\n(?=\u2022 )/gm, '$1\n')
      .trim();
  } catch {
    return '';
  }
}
