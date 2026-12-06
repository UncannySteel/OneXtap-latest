/**
 * sanitizeJobHtml(html, { maxChars }) -> safe HTML for a job description.
 *
 * A RE-EMITTER, not a filter. The input is tokenized here into tags and text;
 * the output is written from scratch out of what survives, so nothing the
 * input contained is ever passed through verbatim and no browser parsing
 * quirk can matter: the browser only ever sees our own well-formed markup.
 *
 *   - Tags: only p br ul ol li strong b em i h2 h3 h4 blockquote code pre a
 *     are written, with NO attributes. `a` keeps `href` alone, and only when
 *     the entity-decoded, trimmed value starts with http:// or https:// and
 *     parses as a URL; it is written as `new URL(value).href` with
 *     rel="noopener noreferrer nofollow" target="_blank". An `a` without a
 *     usable href writes its text only.
 *   - h1 -> h2, h5 and h6 -> h4. div and section are paragraph breaks (they
 *     close an open <p>, or become one <br> between runs of loose text).
 *     Every other tag (span, img, table ...) is dropped and its text kept.
 *   - script style iframe object embed svg math template noscript textarea
 *     select lose their CONTENT as well as the tag. Comments, doctype, CDATA
 *     and processing instructions are dropped.
 *   - Text and attribute values are entity-decoded once, then escaped
 *     (& < > " '). NUL and other control characters are removed.
 *   - Unbalanced input is repaired: stray closers are ignored, open elements
 *     are closed at the end and when a block or <li> implies it, so the
 *     output is always well formed. Depth is capped.
 *   - The output never exceeds maxChars, cut at a tag boundary (text may be
 *     cut at a word), with open elements closed inside that budget.
 *
 * Pure; never throws; a non-string gives ''.
 */

const ALLOWED = new Set(['p', 'br', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'h2', 'h3', 'h4', 'blockquote', 'code', 'pre', 'a']);
const RENAME = { h1: 'h2', h5: 'h4', h6: 'h4' };
const INLINE = new Set(['strong', 'b', 'em', 'i', 'code', 'a']);
const BLOCK = new Set(['p', 'ul', 'ol', 'h2', 'h3', 'h4', 'blockquote', 'pre']);
const BREAKS = new Set(['div', 'section']);

// Dropped with their content. RAW elements end at the first `</name`; the
// others nest, so a counter pairs the closers. `embed` is void.
const DROP_RAW = new Set(['script', 'style', 'textarea', 'iframe', 'noscript']);
const DROP_NESTED = new Set(['object', 'svg', 'math', 'template', 'select']);
const DROP_VOID = new Set(['embed']);

const MAX_DEPTH = 40;
const MAX_HREF = 2000;

const NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', bull: '•', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
const ENTITY_RE = /&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\ufeff]/g;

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

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeText = (s) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);

/** Entity-decoded, control characters removed, then escaped. */
function cleanText(raw) {
  return escapeText(decodeEntities(raw).replace(CONTROL_RE, ''));
}

/** The href to write for a raw attribute value, or null. */
function safeHref(raw) {
  const decoded = decodeEntities(raw).replace(CONTROL_RE, (c) => (c === '\t' || c === '\n' || c === '\r' ? c : ''));
  const value = decoded.trim();
  if (!value || value.length > MAX_HREF || !/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname) return null;
    return url.href;
  } catch {
    return null;
  }
}

const isLetter = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

/**
 * Reads the tag that starts at html[start] === '<' followed by a letter.
 * Returns { name, attrs: Map, end, selfClosing } with `end` just past the
 * closing '>', or null when the tag never closes.
 */
function readOpenTag(html, start) {
  let i = start + 1;
  let name = '';
  while (i < html.length && !isSpace(html[i]) && html[i] !== '/' && html[i] !== '>') name += html[i++];
  const attrs = new Map();
  let selfClosing = false;
  for (;;) {
    while (i < html.length && (isSpace(html[i]) || html[i] === '/')) {
      selfClosing = html[i] === '/';
      i += 1;
    }
    if (i >= html.length) return null;
    if (html[i] === '>') return { name: name.toLowerCase(), attrs, end: i + 1, selfClosing };
    selfClosing = false;
    let key = '';
    while (i < html.length && !isSpace(html[i]) && html[i] !== '=' && html[i] !== '>' && html[i] !== '/') key += html[i++];
    if (key === '') {
      i += 1; // a stray '=' or similar: step over it
      continue;
    }
    while (i < html.length && isSpace(html[i])) i += 1;
    let value = '';
    if (html[i] === '=') {
      i += 1;
      while (i < html.length && isSpace(html[i])) i += 1;
      const q = html[i];
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, i + 1);
        if (close === -1) return null;
        value = html.slice(i + 1, close);
        i = close + 1;
      } else {
        while (i < html.length && !isSpace(html[i]) && html[i] !== '>') value += html[i++];
      }
    }
    const k = key.toLowerCase();
    if (!attrs.has(k)) attrs.set(k, value);
  }
}

/** Index just past the end of a dropped element whose open tag ended at `from`, or html.length. */
function skipElement(html, name, from, nested) {
  if (!nested) {
    const re = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
    re.lastIndex = from;
    const m = re.exec(html);
    if (!m) return html.length;
    const gt = html.indexOf('>', m.index);
    return gt === -1 ? html.length : gt + 1;
  }
  const re = new RegExp(`<(/?)${name}(?=[\\s/>])`, 'gi');
  re.lastIndex = from;
  let depth = 1;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const gt = html.indexOf('>', m.index);
    if (gt === -1) return html.length;
    if (m[1]) {
      depth -= 1;
      if (depth === 0) return gt + 1;
    } else if (html[gt - 1] !== '/') {
      depth += 1;
    }
    re.lastIndex = gt + 1;
  }
  return html.length;
}

/**
 * @param {unknown} html
 * @param {{ maxChars?: number }} [options]
 * @returns {string}
 */
export function sanitizeJobHtml(html, { maxChars = 100_000 } = {}) {
  if (typeof html !== 'string' || html === '') return '';
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 100_000;
  const src = html.replace(/\0/g, '');

  const out = [];
  let used = 0;
  const stack = []; // emitted element names
  let closeLen = 0; // length of the closing tags for `stack`
  let inlineOpen = false; // loose inline content since the last block boundary
  let pendingBreak = false;
  let full = false;

  const closer = (name) => `</${name}>`.length;

  // Appends a chunk when it, plus the closers still owed, fits.
  function emit(chunk, extraClose = 0) {
    if (used + chunk.length + closeLen + extraClose > limit) {
      full = true;
      return false;
    }
    out.push(chunk);
    used += chunk.length;
    return true;
  }

  function pushEl(name, openTag) {
    if (stack.length >= MAX_DEPTH) return false;
    if (!emit(openTag, closer(name))) return false;
    stack.push(name);
    closeLen += closer(name);
    return true;
  }

  function popEl() {
    const name = stack.pop();
    closeLen -= closer(name);
    out.push(`</${name}>`);
    used += closer(name);
  }

  // Close elements down to and including the nearest `name`; false if none.
  function closeTo(name) {
    const at = stack.lastIndexOf(name);
    if (at === -1) return false;
    while (stack.length > at) popEl();
    return true;
  }

  // Close an open <p> when only inline elements sit above it.
  function closeParagraph() {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (stack[i] === 'p') {
        while (stack.length > i) popEl();
        return true;
      }
      if (!INLINE.has(stack[i])) return false;
    }
    return false;
  }

  function startBlock() {
    closeParagraph();
    inlineOpen = false;
    pendingBreak = false;
  }

  function flushBreak() {
    if (!pendingBreak) return;
    pendingBreak = false;
    const top = stack[stack.length - 1];
    if (top === 'ul' || top === 'ol') return;
    emit('<br>');
  }

  function text(raw) {
    let t = cleanText(raw);
    if (t === '') return;
    const top = stack[stack.length - 1];
    const blank = /^\s*$/.test(t);
    if (blank && (top === 'ul' || top === 'ol')) return;
    if (!blank) flushBreak();
    else if (!inlineOpen && out.length === 0) return;
    if (used + t.length + closeLen > limit) {
      // Cut at the last space that fits, never inside an entity.
      let room = limit - used - closeLen;
      if (room > 0) {
        let cut = t.slice(0, room);
        const amp = cut.lastIndexOf('&');
        if (amp !== -1 && cut.indexOf(';', amp) === -1) cut = cut.slice(0, amp);
        const space = cut.search(/\s\S*$/);
        if (space > 0) cut = cut.slice(0, space);
        t = cut;
        if (t) {
          out.push(t);
          used += t.length;
          if (!blank) inlineOpen = true;
        }
      }
      full = true;
      return;
    }
    out.push(t);
    used += t.length;
    if (!blank) inlineOpen = true;
  }

  function openTag(tag) {
    let name = tag.name;
    if (Object.hasOwn(RENAME, name)) name = RENAME[name];

    if (BREAKS.has(name)) {
      if (!closeParagraph() && inlineOpen) pendingBreak = true;
      else if (!inlineOpen) pendingBreak = false;
      return;
    }
    if (!ALLOWED.has(name)) return;

    if (name === 'br') {
      flushBreak();
      emit('<br>');
      inlineOpen = false;
      return;
    }
    if (name === 'a') {
      const href = safeHref(tag.attrs.get('href') ?? '');
      if (!href) return;
      flushBreak();
      closeTo('a');
      if (pushEl('a', `<a href="${escapeText(href)}" rel="noopener noreferrer nofollow" target="_blank">`)) inlineOpen = true;
      return;
    }
    if (name === 'li') {
      startBlock();
      // Close the previous item (and what it holds), up to the list.
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i] === 'ul' || stack[i] === 'ol') break;
        if (stack[i] === 'li') {
          while (stack.length > i) popEl();
          break;
        }
      }
      const top = stack[stack.length - 1];
      if (top !== 'ul' && top !== 'ol') {
        if (!pushEl('ul', '<ul>')) return;
      }
      pushEl('li', '<li>');
      return;
    }
    if (BLOCK.has(name)) {
      startBlock();
      pushEl(name, `<${name}>`);
      return;
    }
    // Inline: strong b em i code
    flushBreak();
    if (pushEl(name, `<${name}>`)) inlineOpen = true;
  }

  function closeTag(rawName) {
    let name = rawName;
    if (Object.hasOwn(RENAME, name)) name = RENAME[name];
    if (BREAKS.has(name)) {
      if (!closeParagraph() && inlineOpen) pendingBreak = true;
      return;
    }
    if (!ALLOWED.has(name) || name === 'br') return;
    if (closeTo(name) && !INLINE.has(name)) {
      inlineOpen = false;
      pendingBreak = false;
    }
  }

  let i = 0;
  while (i < src.length && !full) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      text(src.slice(i));
      break;
    }
    if (lt > i) text(src.slice(i, lt));
    if (full) break;
    const next = src[lt + 1];

    if (next === '!' || next === '?') {
      if (src.startsWith('<!--', lt)) {
        const m = /--!?>/.exec(src.slice(lt + 4));
        i = m ? lt + 4 + m.index + m[0].length : src.length;
      } else if (src.startsWith('<![CDATA[', lt)) {
        const end = src.indexOf(']]>', lt + 9);
        i = end === -1 ? src.length : end + 3;
      } else {
        const end = src.indexOf('>', lt + 2);
        i = end === -1 ? src.length : end + 1;
      }
      continue;
    }

    if (next === '/') {
      if (!isLetter(src[lt + 2] ?? '')) {
        // "</" not followed by a letter: a bogus comment up to '>'.
        const end = src.indexOf('>', lt + 2);
        i = end === -1 ? src.length : end + 1;
        continue;
      }
      let j = lt + 2;
      let name = '';
      while (j < src.length && !isSpace(src[j]) && src[j] !== '/' && src[j] !== '>') name += src[j++];
      const end = src.indexOf('>', j);
      i = end === -1 ? src.length : end + 1;
      closeTag(name.toLowerCase());
      continue;
    }

    if (isLetter(next ?? '')) {
      const tag = readOpenTag(src, lt);
      if (!tag) break; // never closes: drop the rest
      i = tag.end;
      if (DROP_VOID.has(tag.name)) continue;
      if (DROP_RAW.has(tag.name) || DROP_NESTED.has(tag.name)) {
        // Foreign content (svg, math) can close itself; for everything else
        // HTML ignores the slash, so the element runs to its closer.
        const selfClosed = tag.selfClosing && (tag.name === 'svg' || tag.name === 'math');
        if (!selfClosed) i = skipElement(src, tag.name, i, DROP_NESTED.has(tag.name));
        continue;
      }
      openTag(tag);
      continue;
    }

    // A '<' that starts no tag is text.
    text('<');
    i = lt + 1;
  }

  while (stack.length) popEl();
  return out.join('');
}

export default sanitizeJobHtml;
