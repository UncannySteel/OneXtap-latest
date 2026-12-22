import { SOURCES } from './sources/index.js';
import { htmlToText } from './html.js';
import { SLUG_RE } from './detect.js';

const ID_RE = /^[A-Za-z0-9-]{1,100}$/;
const boards = new Map(); // Ashby: slug -> promise of the board's jobs, for the page's life

// Plain GET with no custom headers: they would trigger a CORS preflight. 404 -> null, other failures throw.
async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`job detail request failed: ${res.status}`);
  return res.json();
}

function ashbyBoard(slug) {
  if (!boards.has(slug)) {
    const board = getJson(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
    board.catch(() => boards.delete(slug));
    boards.set(slug, board);
  }
  return boards.get(slug);
}

async function fetchPosting(ats, slug, id) {
  if (ats === 'greenhouse') return getJson(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs/${id}`);
  if (ats === 'lever') {
    return (await getJson(`https://api.lever.co/v0/postings/${slug}/${id}`))
      ?? getJson(`https://api.eu.lever.co/v0/postings/${slug}/${id}`);
  }
  return (await ashbyBoard(slug))?.jobs?.find((job) => job?.id === id) ?? null;
}

// `html` is a third party's raw markup: pass it through web/dashboard/js/ui/safe-html.js before it touches the page.
// `gone` means the posting was taken down; any other failure throws.
export async function fetchJobDetail({ ats, slug, externalId }) {
  if (!Object.hasOwn(SOURCES, ats) || !SLUG_RE.test(slug) || !ID_RE.test(externalId)) {
    throw new Error('invalid job reference');
  }
  const job = SOURCES[ats].normalize(await fetchPosting(ats, slug, externalId));
  if (!job) return { gone: true };
  return { title: job.title, url: job.url, html: job.html, text: htmlToText(job.html), gone: false };
}
