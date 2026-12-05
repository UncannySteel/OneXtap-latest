// htmlToText: Greenhouse-style escaped markup, plain HTML, and garbage. No I/O.

import test from 'node:test';
import assert from 'node:assert/strict';
import { htmlToText } from '../../collector/html.js';

test('escaped input is decoded before tags are stripped', () => {
  const input =
    '&lt;p&gt;We&amp;nbsp;build&amp;nbsp;tools &amp;amp; more.&lt;/p&gt;' +
    '&lt;h2&gt;About&lt;/h2&gt;&lt;ul&gt;&lt;li&gt;Ship &amp;quot;fast&amp;quot;&lt;/li&gt;&lt;/ul&gt;';
  const text = htmlToText(input, { escaped: true });
  assert.equal(text, 'We build tools & more.\n\nAbout\n\n• Ship "fast"');
  assert.doesNotMatch(text, /<|>|&lt;|&gt;|&amp;nbsp;|&nbsp;/);
});

test('without `escaped`, escaped markup stays literal text', () => {
  assert.equal(htmlToText('&lt;p&gt;hi&lt;/p&gt;'), '<p>hi</p>');
});

test('list items become bullets, tight within a list', () => {
  assert.equal(
    htmlToText('<p>Needs:</p><ul><li>Go</li><li><p>SQL</p></li><li>Rust</li></ul><p>Thanks</p>'),
    'Needs:\n\n• Go\n• SQL\n• Rust\n\nThanks',
  );
});

test('script and style are dropped with their contents', () => {
  const html = '<style>p { color: red }</style><p>Hello</p><script type="x">alert("&lt;")</script><p>World</p>';
  assert.equal(htmlToText(html), 'Hello\n\nWorld');
});

test('named, decimal and hex entities decode; unknown ones stay', () => {
  assert.equal(
    htmlToText('a&ndash;b &mdash; c&hellip; &lsquo;x&rsquo; &ldquo;y&rdquo; &bull; &#65;&#x42;&#X43; &apos;q&apos;'),
    'a–b — c… ‘x’ “y” • ABC \'q\'',
  );
  assert.equal(htmlToText('R&D &unknownthing; &#0; &#xD800; &#99999999;'), 'R&D &unknownthing; &#0; &#xD800; &#99999999;');
});

test('block tags make line breaks; NBSP and runs of whitespace collapse', () => {
  assert.equal(htmlToText('<div>one<br>two<br/>three</div>\u00a0\u00a0<p>  a \t\t b  </p>'), 'one\ntwo\nthree\n\na b');
  assert.equal(htmlToText('<table><tr><td>x</td></tr></table>'), 'x');
});

test('at most one blank line in a row, result trimmed', () => {
  assert.equal(htmlToText('\n\n<p>a</p>\n\n\n<p></p><p></p><p>b</p>\n\n'), 'a\n\nb');
  assert.equal(htmlToText('a\n\n\n\n\nb'), 'a\n\nb');
});

test('inline tags are stripped without adding breaks; bare "<" survives', () => {
  assert.equal(htmlToText('<p>Use <b>Go</b> &amp; <a href="https://x.y">Rust</a>, 2 < 3</p>'), 'Use Go & Rust, 2 < 3');
});

test('non-strings and garbage give a string, never a throw', () => {
  for (const v of [undefined, null, 42, {}, [], true, Symbol('x')]) assert.equal(htmlToText(v), '');
  assert.equal(htmlToText(''), '');
  for (const junk of ['<', '<<<>>>', '<p', '&', '&;', '<script>', '\u0001<li>x']) {
    assert.equal(typeof htmlToText(junk), 'string');
    assert.equal(typeof htmlToText(junk, { escaped: true }), 'string');
  }
});

test('double and triple encoded entities decode; text "<b>" is not re-stripped', () => {
  assert.equal(htmlToText('<p>Scan &amp;amp; Pay, it&amp;#39;s easy</p>'), "Scan & Pay, it's easy");
  assert.equal(htmlToText('<p>A &amp;amp;amp; B &amp;amp;#39;</p>'), "A & B '");
  // Only two extra passes: a fourth level stays encoded.
  assert.equal(htmlToText('&amp;amp;amp;amp;'), '&amp;');
  assert.equal(htmlToText('&amp;lt;b&amp;gt;x'), '<b>x');
  assert.equal(htmlToText('&lt;p&gt;a &amp;amp;nbsp; b&lt;/p&gt;', { escaped: true }), 'a b');
  assert.equal(htmlToText('R&D &unknownthing;'), 'R&D &unknownthing;');
});
