// Pure helpers for scripts/calibrate-matching.mjs: CSV in and out, seeded
// sampling, and the parameter search. Imports nothing from server/ and reads
// no files, so test/scripts/calibration.test.js drives it directly.
//
// The match arithmetic is the one in matching/scoring.js computeMatch (and the
// SQL it mirrors), restated here over the columns the CSV carries so the grid
// search can run 10^7 evaluations without building skill arrays:
//
//   semantic = clamp((cosine - sim_low) / (sim_high - sim_low), 0, 1)
//   skill    = skill_score_raw, or `semantic` when it is null (the job named
//              fewer than min_job_skills scored skills: the few-skills fallback)
//   match    = floor(100 * (w_skill*skill + w_semantic*semantic + w_title*title) + 0.5)
//
// test/scripts/calibration.test.js checks it against computeMatch.

/** Match scores at or above this are "worth applying". */
export const LINE = 50;

// ---------------------------------------------------------------- CSV

/** RFC 4180 text -> array of objects keyed by the header row. */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const records = [];
  let field = '';
  let record = [];
  let quoted = false;
  let i = 0;
  const endField = () => {
    record.push(field);
    field = '';
  };
  const endRecord = () => {
    endField();
    // A blank line is one empty field: skip it.
    if (!(record.length === 1 && record[0] === '')) records.push(record);
    record = [];
  };
  while (i < src.length) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          quoted = false;
          i += 1;
        }
      } else {
        field += c;
        i += 1;
      }
    } else if (c === '"' && field === '') {
      quoted = true;
      i += 1;
    } else if (c === ',') {
      endField();
      i += 1;
    } else if (c === '\r') {
      endRecord();
      i += src[i + 1] === '\n' ? 2 : 1;
    } else if (c === '\n') {
      endRecord();
      i += 1;
    } else {
      field += c;
      i += 1;
    }
  }
  if (quoted) throw new Error('CSV: unterminated quoted field');
  if (field !== '' || record.length) endRecord();
  if (records.length === 0) return [];
  const [header, ...body] = records;
  return body.map((r) => {
    const row = {};
    header.forEach((name, k) => {
      row[name] = r[k] ?? '';
    });
    return row;
  });
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const s = typeof value === 'string' ? value : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Array of objects -> CSV text with a header row of `columns`, "\n" line ends. */
export function toCsv(rows, columns) {
  const lines = [columns.map(csvCell).join(',')];
  for (const row of rows) lines.push(columns.map((c) => csvCell(row?.[c])).join(','));
  return `${lines.join('\n')}\n`;
}

// ------------------------------------------------------------ sampling

/** Small seeded PRNG (mulberry32): a function returning floats in [0, 1). */
export function seededRandom(seed) {
  let a = Number(seed) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `n` distinct rows chosen by a seeded partial Fisher-Yates; all of them when fewer. Input untouched. */
export function sampleRows(rows, n, seed = 1) {
  const pool = [...rows];
  const take = Math.max(0, Math.min(Math.floor(n), pool.length));
  const random = seededRandom(seed);
  for (let i = 0; i < take; i += 1) {
    const j = i + Math.floor(random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, take);
}

/** A stable small integer from a string, to give each resume its own sample. */
export function hashSeed(text, seed = 1) {
  let h = (2166136261 ^ Number(seed)) >>> 0;
  for (const ch of String(text)) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  return h;
}

// -------------------------------------------------------------- scoring

/**
 * The skill score before the few-skills fallback, from match_jobs' matched and
 * missing lists: matched / (matched + missing), or null when the job had fewer
 * than `minJobSkills` scored skills (match_jobs then used the semantic score).
 */
export function rawSkillScore(matchedCount, missingCount, minJobSkills) {
  const scored = matchedCount + missingCount;
  if (scored === 0 || scored < minJobSkills) return null;
  return matchedCount / scored;
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** One row's match under `params` ({ sim_low, sim_high, weights }). Same arithmetic as computeMatch. */
export function matchFor(row, params) {
  const semantic = clamp01((row.cosine - params.sim_low) / (params.sim_high - params.sim_low));
  const skill = row.skill_score_raw === null || row.skill_score_raw === undefined ? semantic : row.skill_score_raw;
  const w = params.weights;
  return Math.floor(100 * (w.skill * skill + w.semantic * semantic + w.title * row.title_score) + 0.5);
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Exported CSV rows (strings) -> numeric rows for suggestParams. Rows with a
 * blank or out-of-range human_label are dropped; `dropped` counts them.
 */
export function readLabeledRows(csvRows) {
  const rows = [];
  let dropped = 0;
  for (const r of csvRows) {
    const label = String(r.human_label ?? '').trim() === '' ? NaN : Number(r.human_label);
    const raw = String(r.skill_score_raw ?? '').trim();
    const row = {
      resume: r.resume,
      job_id: r.job_id,
      cosine: Number(r.cosine),
      skill_score_raw: raw === '' ? null : Number(raw),
      title_score: Number(r.title_score),
      match: r.match === undefined || r.match === '' ? null : Number(r.match),
      human_label: label,
    };
    const ok = isNum(row.cosine) && isNum(row.title_score) && isNum(label) && label >= 0 && label <= 100
      && (row.skill_score_raw === null || isNum(row.skill_score_raw));
    if (ok) rows.push(row);
    else dropped += 1;
  }
  return { rows, dropped };
}

function score(rows, params) {
  let right = 0;
  let abs = 0;
  for (const row of rows) {
    const m = matchFor(row, params);
    if ((m >= LINE) === (row.human_label >= LINE)) right += 1;
    abs += Math.abs(m - row.human_label);
  }
  return { accuracy: right / rows.length, mae: abs / rows.length, right };
}

const w20 = (k) => k / 20;
const EPS = 1e-9;

/**
 * Grid search for sim_low, sim_high and the three weights that best separate
 * human_label >= 50 from < 50 by `match >= 50`.
 *
 *   sim_low   0.70 .. 0.85 step 0.01
 *   sim_high  sim_low + 0.05 .. 0.97 step 0.01
 *   weights   skill / semantic / title on a 0.05 grid summing to 1, title <= 0.30
 *
 * Best = highest accuracy; ties go to the lower mean absolute error between
 * match and human_label, then to the smaller distance from `current`. Rows:
 * { cosine, skill_score_raw (number | null), title_score, human_label }.
 * About 4e4 parameter sets, each one pass over the rows: 500 rows run in well
 * under a second.
 */
export function suggestParams(labeledRows, current) {
  const rows = labeledRows.filter(
    (r) => isNum(r.cosine) && isNum(r.title_score) && isNum(r.human_label)
      && (r.skill_score_raw === null || r.skill_score_raw === undefined || isNum(r.skill_score_raw)),
  );
  const n = rows.length;
  if (n === 0) throw new Error('suggestParams: no labeled rows');
  const cur = {
    sim_low: current.sim_low,
    sim_high: current.sim_high,
    weights: { ...current.weights },
  };
  const base = score(rows, cur);
  const target = rows.map((r) => r.human_label >= LINE);
  const skillRaw = rows.map((r) => (r.skill_score_raw === null || r.skill_score_raw === undefined ? null : r.skill_score_raw));
  const title = rows.map((r) => r.title_score);
  const label = rows.map((r) => r.human_label);
  const cos = rows.map((r) => r.cosine);

  const dist = (low, high, ws, wm, wt) => Math.abs(low - cur.sim_low) + Math.abs(high - cur.sim_high)
    + Math.abs(ws - cur.weights.skill) + Math.abs(wm - cur.weights.semantic) + Math.abs(wt - cur.weights.title);

  const semantic = new Float64Array(n);
  let best = null;
  for (let lowCent = 70; lowCent <= 85; lowCent += 1) {
    for (let highCent = lowCent + 5; highCent <= 97; highCent += 1) {
      const low = lowCent / 100;
      const high = highCent / 100;
      const span = high - low;
      for (let i = 0; i < n; i += 1) semantic[i] = clamp01((cos[i] - low) / span);
      for (let t = 0; t <= 6; t += 1) {
        for (let s = 0; s <= 20 - t; s += 1) {
          const ws = w20(s);
          const wt = w20(t);
          const wm = w20(20 - s - t);
          let right = 0;
          let abs = 0;
          for (let i = 0; i < n; i += 1) {
            const sk = skillRaw[i] === null ? semantic[i] : skillRaw[i];
            const m = Math.floor(100 * (ws * sk + wm * semantic[i] + wt * title[i]) + 0.5);
            if ((m >= LINE) === target[i]) right += 1;
            abs += Math.abs(m - label[i]);
          }
          if (best && right < best.right) continue;
          const mae = abs / n;
          const d = dist(low, high, ws, wm, wt);
          const better = !best
            || right > best.right
            || (mae < best.mae - EPS)
            || (Math.abs(mae - best.mae) <= EPS && d < best.d - EPS);
          if (better) best = { right, mae, d, low, high, ws, wm, wt };
        }
      }
    }
  }

  const params = {
    sim_low: best.low,
    sim_high: best.high,
    weights: { skill: best.ws, semantic: best.wm, title: best.wt },
  };
  // The search space does not contain every `current` (its weights may be off
  // the grid): never report something worse than what is configured now.
  if (base.right > best.right || (base.right === best.right && base.mae < best.mae - EPS)) {
    return {
      params: cur,
      accuracy: base.accuracy,
      mae: base.mae,
      n,
      baseline: { accuracy: base.accuracy, mae: base.mae },
    };
  }
  return {
    params,
    accuracy: best.right / n,
    mae: best.mae,
    n,
    baseline: { accuracy: base.accuracy, mae: base.mae },
  };
}

/** The JSON to paste into matching/config/scoring.json (the keys this tool tunes). */
export function scoringFragment(params) {
  const round = (x) => Math.round(x * 100) / 100;
  return JSON.stringify(
    {
      sim_low: round(params.sim_low),
      sim_high: round(params.sim_high),
      weights: {
        skill: round(params.weights.skill),
        semantic: round(params.weights.semantic),
        title: round(params.weights.title),
      },
    },
    null,
    2,
  );
}
