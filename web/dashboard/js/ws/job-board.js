import { fill } from '../ui/dom.js';
import { note, spinner } from '../ui/controls.js';
import { log as baseLog } from '@app/logger.js';

const log = baseLog.child('job-board');

// The Job Matches workspace: a loader. The matcher's dictionaries are ~80 KB
// gzipped, so the view (job-match.js) is fetched only when this tab opens and
// stays out of the dashboard's first bundle.
export function mount(body, ctx) {
  let alive = true;
  let view = null;
  fill(body, spinner('Loading Job Matches…'));
  import('./job-match.js')
    .then((mod) => {
      if (!alive) return;
      fill(body);
      view = mod.mount(body, ctx) ?? null;
    })
    .catch((error) => {
      log.warn('job-match view failed to load', { errName: error?.name });
      if (alive) fill(body, note('clay', 'Job Matches could not load. Reload the page to try again.'));
    });

  return {
    unmount() {
      alive = false;
      view?.unmount?.();
      view = null;
    },
  };
}
