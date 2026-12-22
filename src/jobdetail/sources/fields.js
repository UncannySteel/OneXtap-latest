// Helpers the three ATS sources share. Runs in the browser too: no node: imports.

/** Whitespace collapsed, trimmed, cut to `max`; '' for non-strings. */
export function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

/** The trimmed string when it is an absolute http(s) URL, else null. */
export function httpUrl(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  try {
    const { protocol } = new URL(text);
    return protocol === 'http:' || protocol === 'https:' ? text : null;
  } catch {
    return null;
  }
}

/** An ISO string or epoch milliseconds as 'YYYY-MM-DD' (UTC); null when unusable. */
export function isoDay(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}
