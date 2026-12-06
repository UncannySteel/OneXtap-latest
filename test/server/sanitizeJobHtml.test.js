// sanitizeJobHtml: a re-emitter. The checks are on the OUTPUT: whatever the
// input was, what comes out is well formed, uses only the allowlist, has no
// attributes except a's three, and carries no active content.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { sanitizeJobHtml } from '../../server/lib/sanitizeJobHtml.js';
import { postingHtml as greenhouseHtml } from '../../collector/sources/greenhouse.js';
import { postingHtml as leverHtml } from '../../collector/sources/lever.js';
import { postingHtml as ashbyHtml } from '../../collector/sources/ashby.js';

const ALLOWED = new Set(['p', 'br', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'h2', 'h3', 'h4', 'blockquote', 'code', 'pre', 'a']);
const A_OPEN = /^<a href="[^"<>]+" rel="noopener noreferrer nofollow" target="_blank">$/;

/** Throws unless `html` is well formed and inside the allowlist. */
function assertSafe(html, label = '') {
  const stack = [];
  const re = /<(\/?)([a-z0-9]+)([^<>]*)>/g;
  let last = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const between = html.slice(last, m.index);
    assert.ok(!/[<>]/.test(between), `${label}: raw angle bracket in text: ${between.slice(0, 60)}`);
    last = re.lastIndex;
    const [tag, close, name, rest] = m;
    assert.ok(ALLOWED.has(name), `${label}: tag <${name}> is not allowed`);
    if (close) {
      assert.equal(rest, '', `${label}: closing tag with attributes`);
      assert.equal(stack.pop(), name, `${label}: unbalanced </${name}>`);
    } else if (name === 'a') {
      assert.match(tag, A_OPEN, `${label}: a tag has the wrong attributes: ${tag}`);
      const href = /href="([^"]+)"/.exec(tag)[1].replace(/&amp;/g, '&');
      assert.match(href, /^https?:\/\//i, `${label}: href is not http(s)`);
      stack.push(name);
    } else {
      assert.equal(rest, '', `${label}: <${name}> has attributes`);
      if (name !== 'br') stack.push(name);
    }
  }
  const tail = html.slice(last);
  assert.ok(!/[<>]/.test(tail), `${label}: raw angle bracket in the tail`);
  assert.deepEqual(stack, [], `${label}: unclosed elements`);
}

const clean = (input, expected) => {
  const out = sanitizeJobHtml(input);
  assertSafe(out, input.slice(0, 40));
  if (expected !== undefined) assert.equal(out, expected);
  return out;
};

const AO = 'rel="noopener noreferrer nofollow" target="_blank"';

// ------------------------------------------------------------ structure

test('keeps the allowlisted structure and writes it without attributes', () => {
  clean('<p class="x" style="color:red" onclick="a()">Hi <strong id=q>there</strong></p>', '<p>Hi <strong>there</strong></p>');
  clean('<ul><li>one</li><li>two</li></ul>', '<ul><li>one</li><li>two</li></ul>');
  clean('<ol start="3"><li>a</li></ol>', '<ol><li>a</li></ol>');
  clean('<blockquote>q</blockquote><pre>a\n  b</pre><code>x</code>', '<blockquote>q</blockquote><pre>a\n  b</pre><code>x</code>');
  clean('<b>b</b><i>i</i><em>e</em>', '<b>b</b><i>i</i><em>e</em>');
  clean('line<br/>two<BR>three', 'line<br>two<br>three');
});

test('h1 becomes h2, h5 and h6 become h4, h2 to h4 stay', () => {
  clean('<h1>A</h1><h2>B</h2><h3>C</h3><h4>D</h4><h5>E</h5><h6>F</h6>', '<h2>A</h2><h2>B</h2><h3>C</h3><h4>D</h4><h4>E</h4><h4>F</h4>');
});

test('div and section are paragraph breaks, not elements', () => {
  clean('<div>a</div><div>b</div>c', 'a<br>b<br>c');
  clean('<p>a<div>b</div></p>', '<p>a</p>b');
  clean('<section><p>x</p></section><section><p>y</p></section>', '<p>x</p><p>y</p>');
});

test('other tags are dropped and their text kept', () => {
  clean('<span style="x">a</span> <u>b</u><font color=red>c</font><table><tr><td>d</td></tr></table>', 'a bcd');
  clean('<img src=x onerror=alert(1)>text<input value=1><link rel=stylesheet href=//x><meta charset=x>', 'text');
});

test('text is decoded once, then escaped', () => {
  clean('Fish &amp; chips &lt;b&gt; &#60;i&#62; 5 > 3 & "q" \'s\'', 'Fish &amp; chips &lt;b&gt; &lt;i&gt; 5 &gt; 3 &amp; &quot;q&quot; &#39;s&#39;');
  // An escaped tag stays text, however it is encoded.
  assert.equal(clean('&lt;script&gt;alert(1)&lt;/script&gt;'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(clean('&amp;lt;b&amp;gt;'), '&amp;lt;b&amp;gt;');
});

test('a stray < or > is text', () => {
  clean('a < b and c > d, 1<2', 'a &lt; b and c &gt; d, 1&lt;2');
  clean('<', '&lt;');
  clean('<3 you', '&lt;3 you');
});

// ------------------------------------------------------------ balance

test('unbalanced and unclosed markup is repaired', () => {
  clean('<p>unclosed <b>bold <i>both', '<p>unclosed <b>bold <i>both</i></b></p>');
  clean('stray </p></b></li></ul> closers', 'stray  closers');
  clean('<ul><li>one<li>two</ul>', '<ul><li>one</li><li>two</li></ul>');
  clean('<li>orphan</li>', '<ul><li>orphan</li></ul>');
  clean('<p>a<p>b', '<p>a</p><p>b</p>');
  clean('<p>text<ul><li>x</li></ul>more</p>', '<p>text</p><ul><li>x</li></ul>more');
  clean('<b><i>x</b></i>', '<b><i>x</i></b>');
  clean('<a href="https://a.test/1"><a href="https://a.test/2">x</a></a>', `<a href="https://a.test/1" ${AO}></a><a href="https://a.test/2" ${AO}>x</a>`);
});

test('deep nesting is capped and still balanced', () => {
  const out = clean('<b>'.repeat(500) + 'deep' + '</b>'.repeat(500));
  assert.ok(out.includes('deep'));
  assert.ok((out.match(/<b>/g) ?? []).length <= 40);
  clean('<ul>'.repeat(300) + '<li>x' + '</ul>'.repeat(300));
});

// ------------------------------------------------------------ links

test('a keeps href only for http(s), with rel and target', () => {
  clean('<a href="https://example.com/a?x=1&y=2" target="_self" onclick="x()" rel="opener">Apply</a>',
    `<a href="https://example.com/a?x=1&amp;y=2" ${AO}>Apply</a>`);
  clean('<a href="http://example.com">x</a>', `<a href="http://example.com/" ${AO}>x</a>`);
  clean("<a href=' HTTPS://Example.com/p '>x</a>", `<a href="https://example.com/p" ${AO}>x</a>`);
  clean('<a href=https://example.com/unquoted>x</a>', `<a href="https://example.com/unquoted" ${AO}>x</a>`);
  clean('<a href="https://example.com/?q=&quot;&lt;x">x</a>', `<a href="https://example.com/?q=%22%3Cx" ${AO}>x</a>`);
});

test('a without a usable href writes its text only', () => {
  for (const html of [
    '<a>x</a>',
    '<a href="">x</a>',
    '<a href="/relative">x</a>',
    '<a href="//evil.test/x">x</a>',
    '<a href="mailto:a@b.test">x</a>',
    '<a name=top>x</a>',
    '<a href="https://">x</a>',
  ]) {
    assert.equal(clean(html), 'x', html);
  }
});

test('javascript:, data:, vbscript: and file: links are refused, however written', () => {
  const hrefs = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    '\tjavascript:alert(1)',
    'java\nscript:alert(1)',
    'java\tscript:alert(1)',
    'java&#10;script:alert(1)',
    'java&#x09;script:alert(1)',
    '&#106;avascript:alert(1)',
    '&#x6A;avascript:alert(1)',
    '&#106avascript:alert(1)',
    '&#0000106avascript:alert(1)',
    'jav&#x61;script&colon;alert(1)',
    'javascript&colon;alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '\u0001javascript:alert(1)',
    'x:javascript:alert(1)',
    'ht\ntps://example.com',
  ];
  for (const href of hrefs) {
    for (const quoted of [`"${href}"`, `'${href}'`]) {
      const out = clean(`<a href=${quoted}>x</a>`);
      assert.equal(out, 'x', `href ${href}`);
    }
  }
  assert.equal(clean('<a href=javascript:alert(1)>x</a>'), 'x');
});

test('a link whose text carries markup keeps only safe markup inside it', () => {
  clean('<a href="https://example.com"><img src=x onerror=alert(1)><b>go</b></a>', `<a href="https://example.com/" ${AO}><b>go</b></a>`);
});

// ------------------------------------------------------------ XSS corpus

test('content of script, style, iframe and friends is dropped with the tag', () => {
  clean('a<script>alert(1)</script>b', 'ab');
  clean('a<SCRIPT SRC=//evil.test/x.js></SCRIPT>b', 'ab');
  clean('a<script>var s="</scr"+"ipt>";alert(1)</script>b', 'ab');
  clean('a<style>body{background:url(javascript:alert(1))}</style>b', 'ab');
  clean('a<iframe src="javascript:alert(1)">fallback <b>x</b></iframe>b', 'ab');
  clean('a<object data=x><param name=y>fallback</object>b', 'ab');
  clean('a<embed src=x>b', 'ab');
  clean('a<noscript><img src=x onerror=alert(1)></noscript>b', 'ab');
  clean('a<textarea><script>alert(1)</script></textarea>b', 'ab');
  clean('a<select><option>x</option></select>b', 'ab');
  clean('a<template><script>alert(1)</script><b>x</b></template>b', 'ab');
  clean('a<math><mi xlink:href="javascript:alert(1)">x</mi></math>b', 'ab');
  clean('a<svg><script>alert(1)</script></svg>b', 'ab');
  clean('a<svg><svg><script>alert(1)</script></svg><b>still inside</b></svg>b', 'ab');
  clean('a<svg onload=alert(1)>text</svg>b', 'ab');
  clean('a<svg/onload=alert(1)>b', 'a'); // not self-closing with an attribute: runs to its closer, which never comes
  clean('a<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>b', 'a');
});

test('an unclosed script drops everything after it', () => {
  clean('keep<script>alert(1)<b>never</b>', 'keep');
  clean('keep<style>x{', 'keep');
  clean('keep<iframe src=x>never', 'keep');
});

test('event handlers and other attributes never survive', () => {
  clean('<img src=x onerror=alert(1)>', '');
  clean('<img src="x" onerror="alert(1)"//>', '');
  clean('<p onmouseover=alert(1) style="x">x</p>', '<p>x</p>');
  clean('<b onclick=alert(1)>x</b>', '<b>x</b>');
  clean('<body onload=alert(1)>x</body>', 'x');
  clean('<div onclick=alert(1)>x</div>', 'x');
  clean('<a href="https://example.com" onclick=alert(1) onfocus=alert(2) autofocus>x</a>', `<a href="https://example.com/" ${AO}>x</a>`);
  clean('<p/onclick=alert(1)>x</p>', '<p>x</p>');
  clean('<p\nonclick\n=\nalert(1)>x</p>', '<p>x</p>');
});

test('</script> and > inside attribute values do not end a tag early', () => {
  clean('<img alt="</script><script>alert(1)</script>">after', 'after');
  clean('<p title="a>b<script>alert(1)</script>">x</p>', '<p>x</p>');
  clean("<p title='\"><script>alert(1)</script>'>x</p>", '<p>x</p>');
  clean('<a href="https://example.com/?a=</script>">x</a>', `<a href="https://example.com/?a=%3C/script%3E" ${AO}>x</a>`);
});

test('uppercase, mixed case and odd spacing in tags', () => {
  clean('<P>a</P><STRONG>b</STRONG><ScRiPt>alert(1)</sCrIpT>', '<p>a</p><strong>b</strong>');
  clean('<script\n>alert(1)</script\n>x', 'x');
  clean('<script\t>alert(1)</script\t>x', 'x');
  clean('</script >x', 'x');
});

test('nested and malformed tag soup cannot smuggle a tag', () => {
  clean('<<script>alert(1)//<</script>', '&lt;');
  clean('<<b>x', '&lt;<b>x</b>');
  clean('<scr<script>ipt>alert(1)</scr</script>ipt>', 'ipt&gt;alert(1)ipt&gt;');
  clean('<b<script>alert(1)</script>>x', 'alert(1)&gt;x');
  clean('<a<b>x', 'x');
  clean('<<img src=x onerror=alert(1)>>', '&lt;&gt;');
  clean('<scr\0ipt>alert(1)</scr\0ipt>x', 'x');
  clean('<p>a</p\n>b', '<p>a</p>b');
  clean('<p>a</p foo="bar">b', '<p>a</p>b');
});

test('null bytes and control characters are removed', () => {
  clean('a\0b<\0script>x</script>', 'ab'); // NUL goes first, so this is a script element
  clean('java\0script:', 'javascript:');
  clean('<a href="java\0script:alert(1)">x</a>', 'x');
  clean('a\u0001\u0008b\u007fc‎d'.replace('‎', ''), 'abcd');
  assert.ok(!sanitizeJobHtml('x\0y\0').includes('\0'));
});

test('comments, doctype, CDATA and processing instructions are dropped, and hide nothing', () => {
  clean('a<!-- <script>alert(1)</script> -->b', 'ab');
  clean('a<!--> <b>x</b>'); // an empty comment to a browser; ours may drop more, never less
  clean('a<!-- never closed <b>x</b>', 'a');
  clean('<!DOCTYPE html><p>x</p>', '<p>x</p>');
  clean('<![CDATA[<script>alert(1)</script>]]>x', 'x');
  clean('<?xml version="1.0"?><?php echo 1 ?>x', 'x');
  clean('<!--[if IE]><script>alert(1)</script><![endif]-->x', 'x');
  clean('<!-- a --!><b>x</b>', '<b>x</b>');
  clean('</ not a tag>x', 'x');
  clean('<-- not a comment -->x', '&lt;-- not a comment --&gt;x');
});

test('a tag that never closes drops the rest instead of leaking it', () => {
  clean('ok <b', 'ok ');
  clean('ok <a href="https://example.com', 'ok ');
  clean('ok <img src="x', 'ok ');
});

test('hostile text stays inert text', () => {
  const payloads = [
    '"><script>alert(1)</script>',
    "';alert(String.fromCharCode(88,83,83))//",
    '<img src=x:alert(alt) onerror=eval(src) alt=0>',
    '<body background="javascript:alert(1)">',
    '<link rel=stylesheet href="javascript:alert(1)">',
    '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
    '<form action="javascript:alert(1)"><input type=submit></form>',
    '<isindex action="javascript:alert(1)" type=image src=1>',
    '<x onclick=alert(1)>click</x>',
    '<details open ontoggle=alert(1)>x</details>',
    '<video><source onerror="alert(1)">',
    '<base href="javascript:alert(1)//">',
  ];
  for (const p of payloads) {
    const out = clean(p);
    assert.doesNotMatch(out, /<[^>]*(?:javascript:|onerror=|onclick=|ontoggle=)/i, p);
  }
});

test('a fuzz of random tag soup is always safe', () => {
  const bits = ['<', '>', '</', '/>', '<p>', '</p>', '<b>', '<a href="https://x.test/">', '<a href=javascript:1>', '</a>', '<script>', '</script>', '<svg>', '</svg>',
    '<!--', '-->', '"', "'", '=', ' ', '\n', 'text', '&amp;', '&#60;', '&lt;', '<li>', '<ul>', '</ul>', '<img src=x onerror=1>', '<style>', '</style>', '\0', '<h1>', '</h1>', '<div>', '</div>', '<?', '<!', '[CDATA[', ']]>'];
  let seed = 1234567;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let n = 0; n < 1500; n += 1) {
    let input = '';
    for (let k = 0, len = 1 + Math.floor(rand() * 30); k < len; k += 1) input += bits[Math.floor(rand() * bits.length)];
    assertSafe(sanitizeJobHtml(input), JSON.stringify(input));
    assertSafe(sanitizeJobHtml(input, { maxChars: 40 }), `cap ${JSON.stringify(input)}`);
  }
});

// ------------------------------------------------------------ limits and types

test('non-strings give an empty string', () => {
  for (const v of [undefined, null, 42, {}, [], true]) assert.equal(sanitizeJobHtml(v), '');
  assert.equal(sanitizeJobHtml(''), '');
});

test('output is capped at maxChars, cut at a tag boundary or a word, and closed', () => {
  const html = `<h2>Role</h2><p>${'word '.repeat(2000)}</p><ul>${'<li>item</li>'.repeat(500)}</ul>`;
  for (const maxChars of [10, 50, 200, 1000, 5000]) {
    const out = sanitizeJobHtml(html, { maxChars });
    assert.ok(out.length <= maxChars, `${out.length} <= ${maxChars}`);
    assertSafe(out, `cap ${maxChars}`);
  }
  const out = sanitizeJobHtml(html, { maxChars: 200 });
  assert.match(out, /^<h2>Role<\/h2><p>word /);
  assert.ok(!/wor<\//.test(out), 'no cut mid-word');
  assert.ok(out.length > 100, 'uses most of the budget');
});

test('the cap never cuts an entity or a tag in half', () => {
  const html = `<p>${'a&amp;b '.repeat(100)}</p><a href="https://example.com/${'x'.repeat(100)}">link</a>`;
  for (let maxChars = 1; maxChars < 140; maxChars += 1) {
    const out = sanitizeJobHtml(html, { maxChars });
    assert.ok(out.length <= maxChars);
    assertSafe(out, `cap ${maxChars}`);
    assert.doesNotMatch(out, /&(?!amp;|lt;|gt;|quot;|#39;)/);
  }
});

test('the default cap is 100,000 characters', () => {
  const out = sanitizeJobHtml(`<p>${'x '.repeat(80_000)}</p>`);
  assert.ok(out.length <= 100_000);
  assert.ok(out.length > 90_000);
  assertSafe(out);
});

test('a large hostile input is processed in linear time', () => {
  const start = Date.now();
  sanitizeJobHtml('<b'.repeat(200_000));
  sanitizeJobHtml('<p>'.repeat(100_000));
  sanitizeJobHtml('<svg>'.repeat(50_000));
  sanitizeJobHtml('<a href="'.repeat(50_000));
  sanitizeJobHtml('<!--'.repeat(100_000));
  assert.ok(Date.now() - start < 5000, `took ${Date.now() - start} ms`);
});

// ------------------------------------------------------------ real postings

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/ats/${name}`, import.meta.url), 'utf8'));
const FIXTURES = [
  ['greenhouse-figma.json', greenhouseHtml, (f) => f.jobs],
  ['greenhouse-stripe.json', greenhouseHtml, (f) => f.jobs],
  ['lever-spotify.json', leverHtml, (f) => f],
  ['lever-paytm.json', leverHtml, (f) => f],
  ['ashby-ramp.json', ashbyHtml, (f) => f.jobs],
  ['ashby-notion.json', ashbyHtml, (f) => f.jobs],
];

test('every fixture posting renders safe, non-empty, structured HTML', () => {
  const seen = {};
  for (const [name, toHtml, list] of FIXTURES) {
    for (const posting of list(fixture(name))) {
      const out = sanitizeJobHtml(toHtml(posting));
      assertSafe(out, `${name} ${posting.id}`);
      assert.ok(out.length > 200, `${name} ${posting.id} has a description`);
      assert.doesNotMatch(out, /&lt;\/?(?:p|div|ul|li|h\d|strong|span)[ &]/, `${name} ${posting.id}: markup survived as text`);
      for (const m of out.matchAll(/<([a-z0-9]+)/g)) seen[m[1]] = (seen[m[1]] ?? 0) + 1;
    }
  }
  for (const tag of ['p', 'ul', 'li', 'strong', 'h2', 'h3', 'h4', 'a', 'br', 'em']) assert.ok(seen[tag] > 0, `fixtures exercise <${tag}>`);
});

test('a Greenhouse posting keeps its paragraphs, lists, headings and links', () => {
  const postings = fixture('greenhouse-figma.json').jobs;
  const raw = greenhouseHtml(postings[0]);
  assert.match(raw, /<p>|<div/, 'decoded once: real tags, not &lt;');
  assert.doesNotMatch(raw, /&lt;(?:p|div|ul)/);
  const outs = postings.map((p) => sanitizeJobHtml(greenhouseHtml(p)));
  assert.ok(outs.every((o) => /<p>/.test(o)));
  assert.ok(outs.some((o) => /<ul><li>/.test(o)));
  assert.ok(outs.some((o) => /<h4>/.test(o)));
  assert.ok(outs.some((o) => /<a href="https:\/\/[^"]+" rel=/.test(o)));
  for (const o of outs) assert.doesNotMatch(o, /<(?!a )[a-z0-9]+ /);
  const stripe = sanitizeJobHtml(greenhouseHtml(fixture('greenhouse-stripe.json').jobs[0]));
  assert.match(stripe, /<h2><strong>About Stripe<\/strong><\/h2>/);
});

test('a Lever posting keeps its list headings and bullets', () => {
  const posting = fixture('lever-spotify.json')[0];
  const out = sanitizeJobHtml(leverHtml(posting));
  assert.match(out, /<h3>What You&#39;ll Do<\/h3><ul>/);
  assert.match(out, /<h3>Who You Are<\/h3><ul>/);
});

test('an Ashby posting maps h1 to h2 and keeps its links', () => {
  const posting = fixture('ashby-ramp.json').jobs[0];
  assert.match(ashbyHtml(posting), /<h1>/);
  const out = sanitizeJobHtml(ashbyHtml(posting));
  assert.doesNotMatch(out, /<h1/);
  assert.match(out, /<h2><strong>About Ramp<\/strong><\/h2>/);
  const withLinks = fixture('ashby-ramp.json').jobs.map((p) => sanitizeJobHtml(ashbyHtml(p))).find((o) => o.includes('<a '));
  assert.ok(withLinks, 'some posting has a link');
  assert.match(withLinks, new RegExp(`<a href="https?://[^"]+" ${AO}>`));
});
