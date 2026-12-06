// In-memory stand-in for collector/db.js (same interface), for the collector
// tests. Rows get the same defaults the SQL gives them, `calls` logs every
// method name, and `fail` makes a method throw: createFakeDb({ fail: {
// upsertJobs: true } }) or { fail: { cleanup: new Error('boom') } }.
// Not a test file.

export function createFakeDb({
  companies = [],
  jobs = [],
  fail = {},
  sizeBytes = 10 * 1024 * 1024,
  cleanupResult = { deletedInactive: 0, deletedOverCap: 0 },
} = {}) {
  const db = {
    calls: [],
    runs: [],
    companies: [],
    jobs: [],
    upserts: [], // every batch handed to upsertJobs, as received
    embeddingCalls: [], // { companyId, rows } for every setEmbeddings call
    capCutoffCalls: [], // the maxActive of every capCutoff call
    sizeBytes,
    cleanupResult,
    fail,
  };
  let companySeq = 0;
  let jobSeq = 0;

  const addCompany = (c) => {
    const row = {
      id: ++companySeq,
      name: null,
      is_active: true,
      consecutive_failures: 0,
      last_checked_at: null,
      last_job_count: null,
      source: 'seed',
      ...c,
    };
    db.companies.push(row);
    return row;
  };
  const addJob = (j) => {
    const row = {
      id: `job-${++jobSeq}`,
      is_active: true,
      first_seen_at: 'default-first-seen',
      role_families: [],
      seniority: null,
      skills: [],
      embedding: null,
      embedding_key: null,
      ...j,
    };
    db.jobs.push(row);
    return row;
  };
  companies.forEach(addCompany);
  jobs.forEach(addJob);

  const enter = (method) => {
    db.calls.push(method);
    const f = db.fail[method];
    if (f) throw f instanceof Error ? f : new Error(`${method}: injected failure`);
  };

  return Object.assign(db, {
    addCompany,
    addJob,

    async startRun() {
      enter('startRun');
      db.runs.push({ id: db.runs.length + 1, started_at: 'now', finished_at: null });
      return db.runs.length;
    },
    async finishRun(id, fields) {
      enter('finishRun');
      Object.assign(db.runs.find((r) => r.id === id), { finished_at: 'later', ...fields });
    },
    async seedCompanies(rows) {
      enter('seedCompanies');
      let inserted = 0;
      for (const r of rows) {
        if (db.companies.some((c) => c.ats === r.ats && c.slug === r.slug)) continue;
        addCompany({ ats: r.ats, slug: r.slug, name: r.name ?? null, source: 'seed' });
        inserted += 1;
      }
      return inserted;
    },
    async listCompanies({ ats }) {
      enter('listCompanies');
      return db.companies
        .filter((c) => c.is_active && ats.includes(c.ats))
        .sort((a, b) => {
          const ak = a.last_checked_at ?? '';
          const bk = b.last_checked_at ?? '';
          return ak < bk ? -1 : ak > bk ? 1 : a.id - b.id;
        })
        .map(({ id, ats: a, slug, name, consecutive_failures, last_checked_at }) => (
          { id, ats: a, slug, name, consecutive_failures, last_checked_at }));
    },
    async listCompanyJobs(companyId) {
      enter('listCompanyJobs');
      return db.jobs
        .filter((j) => j.company_id === companyId)
        .map(({
          external_id, content_hash, is_active, embedding_key, title, location_raw, posted_at, apply_url,
          skills, role_families, seniority,
        }) => ({
          external_id, content_hash, is_active, embedding_key: embedding_key ?? null,
          title, location_raw, posted_at, apply_url, skills, role_families, seniority,
        }));
    },
    async upsertJobs(rows) {
      enter('upsertJobs');
      db.upserts.push(rows);
      const seen = new Set();
      for (const r of rows) {
        const key = `${r.company_id}:${r.external_id}`;
        // Postgres: "ON CONFLICT DO UPDATE command cannot affect row a second time".
        if (seen.has(key)) throw new Error('upsertJobs: duplicate key in one batch');
        seen.add(key);
        const at = db.jobs.find((j) => j.company_id === r.company_id && j.external_id === r.external_id);
        if (at) Object.assign(at, r);
        else addJob({ ...r });
      }
    },
    async setEmbeddings(companyId, rows) {
      enter('setEmbeddings');
      db.embeddingCalls.push({ companyId, rows });
      let n = 0;
      for (const r of rows) {
        const at = db.jobs.find((j) => j.company_id === companyId && j.external_id === r.external_id);
        if (!at) continue;
        at.embedding = r.embedding;
        at.embedding_key = r.key;
        n += 1;
      }
      return n;
    },
    // posted_at of the maxActive-th newest active job (nulls last), else null.
    async capCutoff(maxActive) {
      enter('capCutoff');
      db.capCutoffCalls.push(maxActive);
      const active = db.jobs.filter((j) => j.is_active).sort((a, b) => {
        if (!a.posted_at || !b.posted_at) return (a.posted_at ? 0 : 1) - (b.posted_at ? 0 : 1);
        return a.posted_at < b.posted_at ? 1 : a.posted_at > b.posted_at ? -1 : 0;
      });
      return active.length < maxActive ? null : (active[maxActive - 1].posted_at ?? null);
    },
    async deactivateJobs(companyId, ids) {
      enter('deactivateJobs');
      let n = 0;
      for (const j of db.jobs) {
        if (j.company_id === companyId && j.is_active && ids.includes(j.external_id)) {
          j.is_active = false;
          n += 1;
        }
      }
      return n;
    },
    async markCompanySuccess(id, { checkedAt, jobCount, name }) {
      enter('markCompanySuccess');
      const c = db.companies.find((x) => x.id === id);
      Object.assign(c, { consecutive_failures: 0, last_checked_at: checkedAt, last_job_count: jobCount });
      if (name) c.name = name;
    },
    async markCompanyFailure(id, { checkedAt, failures, deactivate }) {
      enter('markCompanyFailure');
      const c = db.companies.find((x) => x.id === id);
      Object.assign(c, { consecutive_failures: failures, last_checked_at: checkedAt });
      if (deactivate) c.is_active = false;
    },
    async upsertCompany({ ats, slug, name, source }) {
      enter('upsertCompany');
      const at = db.companies.find((c) => c.ats === ats && c.slug === slug);
      if (at) {
        Object.assign(at, { is_active: true, consecutive_failures: 0 });
        if (name) at.name = name;
        return { id: at.id, created: false };
      }
      return { id: addCompany({ ats, slug, name: name ?? null, source }).id, created: true };
    },
    async cleanup() {
      enter('cleanup');
      return db.cleanupResult;
    },
    async databaseSizeBytes() {
      enter('databaseSizeBytes');
      return db.sizeBytes;
    },
  });
}

/** A log that records instead of printing. */
export function createFakeLog() {
  const entries = [];
  const make = (level) => (msg, fields) => entries.push({ level, msg, fields });
  return {
    entries,
    error: make('error'),
    warn: make('warn'),
    info: make('info'),
    debug: make('debug'),
    child() {
      return this;
    },
  };
}
