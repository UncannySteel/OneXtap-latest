/* global TextEncoder, TextDecoder, Response */
// Request handling for the `embed` Edge Function: method, auth, validation,
// the embedding loop. Kept free of Deno and Node APIs (web Request/Response
// and TextEncoder only, no node: imports) so the same file runs in the Supabase
// runtime and under `node --test`.
//
//   POST { texts: string[] }  1..maxTexts strings, each cut to maxChars
//     -> 200 { embeddings: number[][] }       one plain array per text
//   405 not POST; 401 key missing or not one of `keys`; 400 bad body;
//   413 body over 1 MB; 500 { error: 'embedding failed' } when embedOne throws.
//
// Auth: `Authorization: Bearer <k>` or `apikey: <k>`, compared in constant
// time against every key (no early exit on the first match or on length).
// Texts are never echoed in a response and never logged; `log` receives
// counts only. Resume-derived text passes through here transiently (CLAUDE.md
// rule 8): nothing is kept.

const MAX_BODY_BYTES = 1024 * 1024;
const encoder = new TextEncoder();

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

// Constant-time over the longer of the two inputs; the length difference is
// folded into the result instead of returning early.
function safeEqual(a, b) {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  const n = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < n; i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function presentedKeys(request) {
  const out = [];
  const auth = request.headers.get('authorization');
  if (typeof auth === 'string') {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (m) out.push(m[1].trim());
  }
  const apikey = request.headers.get('apikey');
  if (typeof apikey === 'string' && apikey.trim()) out.push(apikey.trim());
  return out;
}

function authorized(request, keys) {
  let ok = false;
  for (const given of presentedKeys(request)) {
    for (const key of keys) if (safeEqual(given, key)) ok = true;
  }
  return ok;
}

// Reads the body without trusting content-length alone. Returns the text, or
// null when it is over the limit.
async function readBody(request) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      try { await reader.cancel(); } catch { /* best effort */ }
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}

export function createEmbedHandler({ embedOne, keys, maxTexts = 32, maxChars = 8000, log } = {}) {
  const validKeys = (Array.isArray(keys) ? keys : []).filter((k) => typeof k === 'string' && k.length > 0);
  const note = (msg, fields) => {
    try { log?.(msg, fields); } catch { /* logging never breaks a request */ }
  };

  return async function handle(request) {
    if (request.method !== 'POST') return json(405, { error: 'method not allowed' });
    if (!authorized(request, validKeys)) {
      note('embed rejected', { status: 401 });
      return json(401, { error: 'unauthorized' });
    }

    let raw;
    try {
      raw = await readBody(request);
    } catch {
      return json(400, { error: 'invalid body' });
    }
    if (raw === null) {
      note('embed rejected', { status: 413 });
      return json(413, { error: 'body too large' });
    }

    let texts;
    try {
      texts = JSON.parse(raw)?.texts;
    } catch {
      return json(400, { error: 'invalid body' });
    }
    if (!Array.isArray(texts) || texts.length < 1 || texts.length > maxTexts
      || !texts.every((t) => typeof t === 'string')) {
      note('embed rejected', { status: 400 });
      return json(400, { error: `texts must be 1 to ${maxTexts} strings` });
    }

    const started = Date.now();
    const embeddings = [];
    try {
      for (const text of texts) {
        const v = await embedOne(text.length > maxChars ? text.slice(0, maxChars) : text);
        embeddings.push(Array.from(v));
      }
    } catch {
      note('embed failed', { status: 500, texts: texts.length, done: embeddings.length });
      return json(500, { error: 'embedding failed' });
    }
    note('embed ok', { status: 200, texts: texts.length, ms: Date.now() - started });
    return json(200, { embeddings });
  };
}
