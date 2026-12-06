// The collector's database: a thin wrapper over a supabase-js client that
// exposes exactly the interface the rest of collector/ is written against
// (see docs/plans/active/job-feed.md, "collector/db.js"). Tests use
// test/collector/fakeDb.js, which implements the same interface in memory.
//
// It takes the client as an argument and imports nothing from server/, so
// loading this file reads no environment and builds no client: run.js checks
// the env first, then wires `supabaseAdmin` in.
//
// Every method throws Error(`method: message (code)`) on a PostgREST error;
// callers decide what a failure means.

const PAGE = 1000; // Supabase caps one response at 1000 rows by default.
const UPSERT_CHUNK = 500;
const SEED_CHUNK = 500;
const EMBEDDING_CHUNK = 50; // 50 x 384 numbers is ~200 KB of JSON a call
const DEACTIVATE_CHUNK = 100; // ids travel in the URL of an `in.(...)` filter

function check(method, error) {
  if (error) {
    throw new Error(`${method}: ${error.message ?? 'unknown error'} (${error.code ?? 'no code'})`);
  }
}

function chunks(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export function createDb(client) {
  // Reads every row of a query, a page at a time, until a short page. `build`
  // must return a fresh, ordered query each call.
  async function readAll(method, build) {
    const rows = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await build().range(from, from + PAGE - 1);
      check(method, error);
      rows.push(...data);
      if (data.length < PAGE) return rows;
    }
  }

  function firstRow(data) {
    return Array.isArray(data) ? data[0] : data;
  }

  return {
    async startRun() {
      const { data, error } = await client.from('collector_runs').insert({}).select('id').single();
      check('startRun', error);
      return data.id;
    },

    async finishRun(id, fields) {
      const { error } = await client
        .from('collector_runs')
        .update({ finished_at: new Date().toISOString(), ...fields })
        .eq('id', id);
      check('finishRun', error);
    },

    async seedCompanies(rows) {
      let inserted = 0;
      for (const part of chunks(rows, SEED_CHUNK)) {
        const { data, error } = await client
          .from('companies')
          .upsert(
            part.map((r) => ({ ats: r.ats, slug: r.slug, name: r.name ?? null, source: 'seed' })),
            { onConflict: 'ats,slug', ignoreDuplicates: true },
          )
          .select('id');
        check('seedCompanies', error);
        inserted += data.length;
      }
      return inserted;
    },

    async listCompanies({ ats }) {
      return readAll('listCompanies', () => client
        .from('companies')
        .select('id, ats, slug, name, consecutive_failures, last_checked_at')
        .eq('is_active', true)
        .in('ats', ats)
        .order('last_checked_at', { ascending: true, nullsFirst: true })
        .order('id', { ascending: true }));
    },

    async listCompanyJobs(companyId) {
      return readAll('listCompanyJobs', () => client
        .from('jobs')
        .select('external_id, content_hash, is_active, embedding_key, title, location_raw, posted_at, apply_url, skills, role_families, seniority')
        .eq('company_id', companyId)
        .order('id', { ascending: true }));
    },

    async upsertJobs(rows) {
      for (const part of chunks(rows, UPSERT_CHUNK)) {
        const { error } = await client.from('jobs').upsert(part, { onConflict: 'company_id,external_id' });
        check('upsertJobs', error);
      }
    },

    // rows: [{ external_id, embedding: number[384], key }] -> rows updated.
    async setEmbeddings(companyId, rows) {
      let count = 0;
      for (const part of chunks(rows, EMBEDDING_CHUNK)) {
        const { data, error } = await client.rpc('collector_set_embeddings', {
          p_company_id: companyId,
          p_rows: part,
        });
        check('setEmbeddings', error);
        count += Number(data) || 0;
      }
      return count;
    },

    // posted_at of the maxActive-th newest active job, or null.
    async capCutoff(maxActive) {
      const { data, error } = await client.rpc('collector_cap_cutoff', { p_max_active: maxActive });
      check('capCutoff', error);
      const at = firstRow(data);
      if (at == null) return null;
      const ms = Date.parse(at);
      return Number.isNaN(ms) ? null : new Date(ms).toISOString();
    },

    async deactivateJobs(companyId, ids) {
      let count = 0;
      for (const part of chunks(ids, DEACTIVATE_CHUNK)) {
        const { data, error } = await client
          .from('jobs')
          .update({ is_active: false })
          .eq('company_id', companyId)
          .eq('is_active', true)
          .in('external_id', part)
          .select('id');
        check('deactivateJobs', error);
        count += data.length;
      }
      return count;
    },

    async markCompanySuccess(id, { checkedAt, jobCount, name }) {
      const fields = { consecutive_failures: 0, last_checked_at: checkedAt, last_job_count: jobCount };
      if (name) fields.name = name;
      const { error } = await client.from('companies').update(fields).eq('id', id);
      check('markCompanySuccess', error);
    },

    async markCompanyFailure(id, { checkedAt, failures, deactivate }) {
      const fields = { consecutive_failures: failures, last_checked_at: checkedAt };
      if (deactivate) fields.is_active = false;
      const { error } = await client.from('companies').update(fields).eq('id', id);
      check('markCompanyFailure', error);
    },

    // add-companies: an existing board is reactivated and keeps its source.
    async upsertCompany({ ats, slug, name, source }) {
      const found = await client
        .from('companies')
        .select('id')
        .eq('ats', ats)
        .eq('slug', slug)
        .maybeSingle();
      check('upsertCompany', found.error);
      if (found.data) {
        const fields = { is_active: true, consecutive_failures: 0 };
        if (name) fields.name = name;
        const { error } = await client.from('companies').update(fields).eq('id', found.data.id);
        check('upsertCompany', error);
        return { id: found.data.id, created: false };
      }
      const { data, error } = await client
        .from('companies')
        .insert({ ats, slug, name: name ?? null, source })
        .select('id')
        .single();
      check('upsertCompany', error);
      return { id: data.id, created: true };
    },

    async cleanup({ inactiveDays, maxActive }) {
      const { data, error } = await client.rpc('collector_cleanup', {
        p_inactive_days: inactiveDays,
        p_max_active: maxActive,
      });
      check('cleanup', error);
      const row = firstRow(data) ?? {};
      return {
        deletedInactive: Number(row.deleted_inactive ?? 0),
        deletedOverCap: Number(row.deleted_over_cap ?? 0),
      };
    },

    async databaseSizeBytes() {
      const { data, error } = await client.rpc('collector_db_size_bytes');
      check('databaseSizeBytes', error);
      return Number(data);
    },
  };
}
