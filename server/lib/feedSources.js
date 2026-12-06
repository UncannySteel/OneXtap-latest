/**
 * The ATS sources the live job-detail read knows: one { fetchPosting,
 * postingHtml } per ATS, shared by the feed's job-detail route and explain.
 */
import { fetchPosting as greenhouseFetch, postingHtml as greenhouseHtml } from '../../collector/sources/greenhouse.js';
import { fetchPosting as leverFetch, postingHtml as leverHtml } from '../../collector/sources/lever.js';
import { fetchPosting as ashbyFetch, postingHtml as ashbyHtml } from '../../collector/sources/ashby.js';
import { fetchPosting as smartrecruitersFetch, postingHtml as smartrecruitersHtml } from '../../collector/sources/smartrecruiters.js';

export const FEED_SOURCES = Object.freeze({
  greenhouse: { fetchPosting: greenhouseFetch, postingHtml: greenhouseHtml },
  lever: { fetchPosting: leverFetch, postingHtml: leverHtml },
  ashby: { fetchPosting: ashbyFetch, postingHtml: ashbyHtml },
  smartrecruiters: { fetchPosting: smartrecruitersFetch, postingHtml: smartrecruitersHtml },
});

export default FEED_SOURCES;
