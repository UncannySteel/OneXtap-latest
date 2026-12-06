/**
 * The one live job-detail service, built lazily and shared by
 * GET /api/feed/job-detail/:id and POST /api/jobs/explain, so both read
 * through one cache. Importing this reads nothing and opens no connection.
 */
import { supabaseAdmin } from '../supabase.js';
import { createHttpClient } from '../../collector/http.js';
import { createJobDetailService, createJobDetailDb } from './jobDetail.js';
import { FEED_SOURCES } from './feedSources.js';

/** A job id is a UUID; shared by the job-detail route and explain. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let service = null;

export function feedJobDetails() {
  if (!service) {
    service = createJobDetailService({ db: createJobDetailDb(supabaseAdmin), sources: FEED_SOURCES, http: createHttpClient() });
  }
  return service;
}

/** Test seam: replace the shared service; null restores the lazily built one. */
export function setFeedJobDetailsForTest(next) {
  service = next ?? null;
}
