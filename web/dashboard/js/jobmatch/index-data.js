// Loads the static job index (manifest + gzip shards) with an IndexedDB cache.
// Runs unchanged in the browser and in Node 22 (tests), so it imports nothing app-specific.

const UNAVAILABLE = 'The job index is not available.';
const SHARD_FILE = /^jobs-[a-z]+\.json\.gz$/;
const shardMemo = new Map();

/** Base URL of the index, always ending in '/'.
 *  `?jobsIndex=<path>` in `search` wins only when it is a same-origin absolute path:
 *  starts with '/', not '//', contains no '\\' and no ':'; otherwise it is ignored.
 *  Else `envUrl` when it is a non-empty string (trimmed), else '/jobs-index/'. */
export function indexBaseUrl(search, envUrl) {
  const param = new URLSearchParams(search || '').get('jobsIndex');
  const sameOrigin = param && param.startsWith('/') && !param.startsWith('//')
    && !param.includes('\\') && !param.includes(':');
  const base = sameOrigin
    ? param
    : (typeof envUrl === 'string' && envUrl.trim()) || '/jobs-index/';
  return base.endsWith('/') ? base : `${base}/`;
}

/** Parses JSON from bytes (ArrayBuffer or Uint8Array). Gzip (first bytes 0x1f 0x8b) is
 *  inflated with DecompressionStream('gzip'); anything else is read as UTF-8 text,
 *  because a server may already have undone a Content-Encoding: gzip. */
export async function readGzipJson(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8[0] === 0x1f && u8[1] === 0x8b) {
    const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text());
  }
  return JSON.parse(new TextDecoder().decode(u8));
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('onextap-jobs-index', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('shards');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbRun(mode, run) {
  try {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('shards', mode);
        const req = run(tx.objectStore('shards'));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

/** IndexedDB cache: database 'onextap-jobs-index', object store 'shards' (out-of-line keys).
 *  get(key) resolves the stored value or undefined; put(key, value) resolves undefined.
 *  Neither ever rejects: any failure, or no `indexedDB` global, resolves undefined. */
export const idbCache = {
  get: (key) => idbRun('readonly', (store) => store.get(key)),
  async put(key, value) {
    await idbRun('readwrite', (store) => store.put(value, key));
  },
};

/** True when `job` is an object whose id, title and url are non-empty strings and whose
 *  countries, roles, groups, req and pref are arrays. (Trust boundary: the index is fetched
 *  from a static host; a malformed row must not reach the scorer or the page.) */
export function validJob(job) {
  if (!job || typeof job !== 'object') return false;
  for (const key of ['id', 'title', 'url']) {
    if (typeof job[key] !== 'string' || !job[key]) return false;
  }
  return ['countries', 'roles', 'groups', 'req', 'pref'].every((key) => Array.isArray(job[key]));
}

async function parseOrThrow(bytes) {
  try {
    return await readGzipJson(bytes);
  } catch {
    throw new Error(UNAVAILABLE);
  }
}

async function fetchShard(key, generatedAt, fetchImpl, cache) {
  const cached = await cache.get(key);
  const hit = cached && cached.generatedAt === generatedAt && cached.bytes;
  let bytes;
  if (hit) {
    bytes = cached.bytes;
  } else {
    const res = await fetchImpl(key);
    if (!res.ok) throw new Error(UNAVAILABLE);
    bytes = await res.arrayBuffer();
  }

  const shard = await parseOrThrow(bytes);
  if (!shard || shard.version !== 1 || !Array.isArray(shard.jobs)) throw new Error(UNAVAILABLE);
  // Cached only once it parses, so a corrupt download is not reused until the index changes.
  if (!hit) Promise.resolve(cache.put(key, { generatedAt, bytes })).catch(() => {});
  return shard;
}

// The promise is memoised, so quick role toggles share one download; a failure is forgotten.
function loadShard(base, file, generatedAt, fetchImpl, cache) {
  const key = `${base}${file}`;
  const memoKey = `${key}|${generatedAt}`;
  if (!shardMemo.has(memoKey)) {
    const pending = fetchShard(key, generatedAt, fetchImpl, cache);
    shardMemo.set(memoKey, pending);
    pending.catch(() => shardMemo.delete(memoKey));
  }
  return shardMemo.get(memoKey);
}

/** Loads the manifest and the shards for `groups`.
 *  Resolves { manifest, jobs, missing }; throws Error('The job index is not available.')
 *  when the manifest or a shard is unreachable or malformed. Jobs are de-duplicated by `id`
 *  (first wins) and only rows that pass `validJob` are kept, in shard order. */
export async function loadIndex(base, groups, { fetchImpl = (url) => fetch(url), cache = idbCache } = {}) {
  const res = await fetchImpl(`${base}manifest.json`);
  if (!res.ok) throw new Error(UNAVAILABLE);
  let manifest;
  try {
    manifest = JSON.parse(await res.text());
  } catch {
    throw new Error(UNAVAILABLE);
  }
  if (!manifest || manifest.version !== 1 || typeof manifest.generatedAt !== 'string'
    || !manifest.groups || typeof manifest.groups !== 'object' || Array.isArray(manifest.groups)) {
    throw new Error(UNAVAILABLE);
  }

  const missing = [];
  const files = [];
  for (const group of new Set(groups)) {
    const entry = Object.hasOwn(manifest.groups, group) ? manifest.groups[group] : null;
    if (entry && typeof entry.file === 'string' && SHARD_FILE.test(entry.file)) files.push(entry.file);
    else missing.push(group);
  }

  const shards = await Promise.all(
    files.map((file) => loadShard(base, file, manifest.generatedAt, fetchImpl, cache)),
  );

  const seen = new Set();
  const jobs = [];
  for (const shard of shards) {
    for (const job of shard.jobs) {
      if (!validJob(job) || seen.has(job.id)) continue;
      seen.add(job.id);
      jobs.push(job);
    }
  }
  return { manifest, jobs, missing };
}
