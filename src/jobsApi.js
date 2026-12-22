/**
 * Client for Job Matches' two AI actions (server/routes/jobMatch.js). Matching
 * itself runs in the browser (src/jobmatch/) and calls nothing here.
 *
 * authFetch is a copy of the one in src/creditManager.js, on purpose: that file
 * decides whether a balance changed, and exporting from it for this would widen
 * its API for an unrelated feature.
 */
import { API_URL } from './config';
import { getAccessToken } from './auth';
import { log as baseLog } from './logger';
import { fetchOrExplain, requestError } from './requestError';

const log = baseLog.child('jobs');

/**
 * Authenticated fetch with the backend's error shape unwrapped.
 *
 * See the file header for why this is a copy.
 *
 * @param {string} path Path beginning with '/'.
 * @param {RequestInit} [options]
 * @returns {Promise<any>} The parsed JSON body.
 * @throws {Error} With the server's own message where there is one.
 */
/**
 * A request id minted client-side.
 *
 * The server honours an inbound `X-Request-Id` and falls back to generating one
 * (see requestLogger in server/logger.js), so sending ours costs nothing and
 * buys the one correlation the failure paths could not have: when a request
 * times out or is killed by the platform there is no response, therefore no
 * response header, therefore — until now — no id tying the user's report to
 * the log line. Minting it before the request means the id exists whether or
 * not the request ever comes back.
 *
 * `crypto.randomUUID` needs a secure context. The dashboard is https and the
 * extension popup is a chrome-extension: origin, so both qualify — but a plain
 * http://localhost:3001 preview does not, and this file must not throw there.
 *
 * @returns {string}
 */
function newRequestId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fall through — an id that is merely unique enough to grep for beats none.
  }
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function authFetch(path, options = {}) {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('Not authenticated');
  }
  const requestId = newRequestId();
  const res = await fetchOrExplain(`${API_URL}${path}`, {
    ...options,
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      'X-Request-Id': requestId,
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const said = body?.error || body?.message;
    log.warn('request failed', { path, status: res.status, requestId, said });
    throw requestError(res.status, said);
  }
  return res.json();
}

const post = (path, body) => authFetch(path, { method: 'POST', body: JSON.stringify(body) });

/** "Explain my fit": 1 credit, free on Premium. @returns {Promise<{requirements: object[], verdict: string, refunded?: true}>} */
export const explainJobFit = ({ job, candidate }) => post('/api/job-match/explain', { job, candidate });

/** "Customise CV": 1 credit, free on Premium. @returns {Promise<{summary: string, experience: object[], skills: string[], removed: object[], refunded?: true}>} */
export const customiseCv = ({ job, resume }) => post('/api/job-match/tailor', { job, resume });
