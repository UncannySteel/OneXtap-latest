// The server-side pieces calibrate-matching and feed-acceptance share: load
// the env, build a profile from a fixture resume the way the
// update-match-profile route does, and call match_jobs the way match-jobs does
// (server/routes/feed.js). Imported only by the two scripts, after they have
// parsed their arguments, so `--help` needs no env and no network.
//
// Resume text passes through here only to be embedded (transiently, per
// request, like the route). Nothing here prints it.

import { readFileSync } from 'node:fs';
import '../../server/load-env.js';
import { supabaseAdmin } from '../../server/supabase.js';
import { createExtractor, loadMatchingConfig } from '../../matching/index.js';
import { compileScoring, rpcParams } from '../../matching/scoring.js';
import { createEmbedClient, resolveEmbedConfig } from '../../server/lib/embedClient.js';
import { createFeedProfileService } from '../../server/lib/feedProfile.js';

/** A parsed-resume fixture (test/fixtures/resumes/*.json). */
export function loadResumeFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function createMatchRuntime() {
  const embedConfig = resolveEmbedConfig(process.env);
  if (!embedConfig) {
    throw new Error('The embed function is not configured: set SUPABASE_URL (or EMBED_URL) and SUPABASE_SERVICE_ROLE_KEY in server/.env');
  }
  const client = createEmbedClient(embedConfig);
  const config = loadMatchingConfig();
  const extractor = createExtractor(config);
  const levels = config.seniority.levels;
  const scoring = compileScoring(config.scoring, { levels, skillIds: [...extractor.labels.keys()] });
  const params = rpcParams(scoring);
  const profiles = createFeedProfileService({
    extractor,
    embed: (texts) => client.embed(texts),
    scoring,
    levels,
    families: extractor.families, // with target titles, as the route passes them
  });

  /** Resume -> validated profile (the shape match_jobs takes), embedding included. */
  async function buildProfile(resume, { countries = [], remote_ok = true } = {}) {
    const built = await profiles.buildProfile({ resume, edits: { countries, remote_ok } });
    const checked = profiles.validateProfile(built);
    if (!checked.ok) throw new Error(`profile did not validate: ${checked.errors.join('; ')}`);
    return checked.profile;
  }

  /** match_jobs rows for a profile. Throws on an RPC error (the message is the database's, never the profile). */
  async function matchJobs(profile, { minScore = scoring.min_score, limit = 50, offset = 0, filters = {} } = {}) {
    const { data, error } = await supabaseAdmin.rpc('match_jobs', {
      p_embedding: profile.embedding,
      p_role_families: profile.role_families,
      p_seniority: profile.seniority,
      p_skills: profile.skills,
      p_countries: profile.countries,
      p_remote_ok: profile.remote_ok,
      p_params: params,
      p_filters: filters,
      p_min_score: minScore,
      p_limit: limit,
      p_offset: offset,
    });
    if (error) throw new Error(`match_jobs failed: ${error.code ?? ''} ${error.message ?? ''}`.trim());
    return Array.isArray(data) ? data : [];
  }

  return { config, scoring, params, buildProfile, matchJobs, stats: () => client.stats() };
}
