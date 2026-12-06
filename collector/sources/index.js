/**
 * Registry of ATS sources the collector can read. Each source is
 * { ats, hosts, fetchBoard(http, slug), normalize(posting, { slug }) }.
 * A source with `wantsKnownJobs` (smartrecruiters) is also handed the stored
 * jobs of the board (see runner.js); one with `probeBoard` has a cheaper
 * check for add-companies.
 */

import ashby from './ashby.js';
import greenhouse from './greenhouse.js';
import lever from './lever.js';
import smartrecruiters from './smartrecruiters.js';

export const SOURCES = { greenhouse, lever, ashby, smartrecruiters };

/** The source for an ATS id, or null. Own-property check: 'constructor' is not a source. */
export function getSource(ats) {
  return typeof ats === 'string' && Object.hasOwn(SOURCES, ats) ? SOURCES[ats] : null;
}
