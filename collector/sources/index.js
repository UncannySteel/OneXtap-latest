/**
 * Registry of ATS sources the collector can read. Each source is
 * { ats, hosts, fetchBoard(http, slug), normalize(posting, { slug }) }.
 * Phase 4 adds smartrecruiters.
 */

import ashby from './ashby.js';
import greenhouse from './greenhouse.js';
import lever from './lever.js';

export const SOURCES = { greenhouse, lever, ashby };

/** The source for an ATS id, or null. Own-property check: 'constructor' is not a source. */
export function getSource(ats) {
  return typeof ats === 'string' && Object.hasOwn(SOURCES, ats) ? SOURCES[ats] : null;
}
