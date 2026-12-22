/**
 * Job Matches' paid actions, through the real app: POST /api/job-match/explain
 * and /tailor with fake Supabase and Groq on loopback (./fakeServices.js).
 * Validate, spend, then the model; the credit goes back once if anything after
 * the spend fails or the answer has nothing in it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { startHarness } from './harness.js';
import { fakeSupabase, fakeGroq, fakeGemini } from './fakeServices.js';
import { memorySpendStore, MIGRATION_FILE } from '../../server/lib/generationSpend.js';
import { CV_TEXT, PARSED, CANDIDATE, JOB } from '../job-actions/fixtures.js';

const store = memorySpendStore();
const users = {};
const supabase = fakeSupabase({ store, users });
const groq = fakeGroq();
const gemini = fakeGemini();
const geminiDown = () => ({ status: 400, message: 'secret provider text' });
gemini.state.reply = geminiDown;
const events = [];
const pathOf = (req) => new URL(req.url, 'http://fake').pathname;
const harness = await startHarness({
  fakes: {
    SUPABASE_URL: (req, res) => { events.push(`supabase ${pathOf(req)}`); return supabase.handler(req, res); },
    GROQ_BASE_URL: (req, res) => { events.push('groq'); return groq.handler(req, res); },
    GEMINI_BASE_URL: gemini.handler,
  },
});
test.after(() => harness.close());

const REQS = { requirements: [{ text: '5+ years of testing', importance: 'must' }, { text: 'Playwright', importance: 'must' }, { text: 'Kubernetes', importance: 'nice' }] };
const MATCHES = { matches: [
  { n: 1, status: 'met', evidence: 'QA automation engineer with 6 years of experience testing web and mobile apps.' },
  { n: '2', status: 'met', evidence: 'Built a  Playwright test suite' },
  { n: 3, status: 'partial', evidence: 'ran everything on Kubernetes clusters' },
], verdict: ' Strong on testing. ' };
const TAILORED = {
  summary: 'QA automation engineer with 6 years of experience testing web and mobile apps.',
  experience: [{ company: 'Larkspur Health', title: 'Senior QA Engineer', bullets: [
    'Built a Playwright test suite covering 420 end-to-end scenarios for the patient portal.',
    'Built a Playwright test suite covering 900 end-to-end scenarios for the patient portal.',
  ] }],
  skills: ['Playwright', 'Postman'],
};
const say = (obj) => ({ content: JSON.stringify(obj) });
const systemOf = (body) => body.messages[0].content;
const good = (body) => say(systemOf(body).includes('"matches"') ? MATCHES : systemOf(body).includes('"bullets"') ? TAILORED : REQS);

function account({ credits = 1, isPremium = false } = {}) {
  const id = randomUUID();
  const token = `token-${id}`;
  users[token] = { id, email: `${id.slice(0, 8)}@example.com` };
  store.setAccount(id, { credits, isPremium });
  return { id, token };
}
const txFor = (who) => store.transactions.filter((t) => t.userId === who.id);
const EXPLAIN = { job: JOB, candidate: CANDIDATE };
const TAILOR = { job: JOB, resume: { cvText: CV_TEXT, parsed: PARSED } };

async function call(action, who, body, reply = good) {
  groq.state.reply = reply;
  const headers = { 'content-type': 'application/json', ...(who && { authorization: `Bearer ${who.token}` }) };
  const res = await harness.request('POST', `/api/job-match/${action}`, { headers, body });
  return { status: res.status, body: res.body ? JSON.parse(res.body) : null };
}

test('explain: spends first, merges by number, keeps only word-for-word evidence', async () => {
  const who = account({ credits: 2 });
  const mark = events.length;
  const res = await call('explain', who, EXPLAIN);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.requirements.map((r) => [r.importance, r.status, r.evidence !== null]), [['must', 'met', true], ['must', 'met', true], ['nice', 'partial', false]]);
  assert.equal(res.body.verdict, 'Strong on testing.');
  const seen = events.slice(mark);
  assert.ok(seen.indexOf('supabase /rest/v1/rpc/spend_generation') < seen.indexOf('groq'), seen.join(', '));
  assert.equal(store.account(who.id).credits, 1);
  assert.deepEqual(txFor(who), [{ userId: who.id, amount: -1, type: 'usage', description: 'Job fit analysis' }]);
});

test('tailor: one credit, and the fact check takes out what the CV does not say', async () => {
  const who = account();
  const res = await call('tailor', who, TAILOR);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.experience[0].bullets.map((b) => b.includes('420')), [true]);
  assert.ok(res.body.removed.some((r) => r.text.includes('900')));
  assert.equal(store.account(who.id).credits, 0);
  assert.deepEqual(txFor(who).map((t) => t.description), ['Customised CV']);
});

test('tailor: CV lines put back in place of refused drafts are not charged for on their own', async () => {
  const [first, second] = PARSED.experience;
  const own = first.description.split('\n')[0];
  const refused = own.replace('Built', 'Designed and built');
  const kept = 'Tested REST APIs and reported defects in Jira.';
  const role = ({ company, title }, ...bullets) => ({ company, title, bullets });
  const cases = [
    [{ experience: [role(first, refused)] }, [[own]], 1],
    [{ experience: [role(first, refused), role(second)] }, [[own], []], 1],
    [{ experience: [role(first, refused), role(second, kept)] }, [[own], [kept]], 0],
    [{ experience: [role(first, refused)], skills: ['Playwright'] }, [[own]], 0],
  ];
  for (const [draft, bullets, credits] of cases) {
    const who = account();
    const res = await call('tailor', who, TAILOR, () => say(draft));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.experience.map((e) => e.bullets), bullets);
    assert.deepEqual(res.body.removed, [{ text: refused, reason: 'Claim not supported by your CV', restored: own }]);
    assert.equal(store.account(who.id).credits, credits);
    assert.equal(res.body.refunded, credits ? true : undefined);
    assert.deepEqual(txFor(who).map((t) => t.type), credits ? ['usage', 'refund'] : ['usage']);
  }
});

test('tailor: job headings with nothing the AI wrote under them are not charged for', async () => {
  const { company, title } = PARSED.experience[0];
  for (const bullets of [['Led a team of 12 testers.'], []]) {
    const who = account();
    const res = await call('tailor', who, TAILOR, () => say({ experience: [{ company, title, bullets }] }));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.experience, [{ company, title, bullets: [] }]);
    assert.equal(res.body.refunded, true);
    assert.equal(store.account(who.id).credits, 1);
    assert.deepEqual(txFor(who).map((t) => t.type), ['usage', 'refund']);
  }
});

test('a CV over the 100kb default body limit still gets through', async () => {
  const res = await call('tailor', account(), { job: JOB, resume: { cvText: `${CV_TEXT}\n${'é filler '.repeat(14_000)}`, parsed: PARSED } });
  assert.equal(res.status, 200);
});

for (const [action, body] of [['explain', EXPLAIN], ['tailor', TAILOR]]) {
  test(`${action}: no token is 401; an empty job or CV is 400; no credits is 403; none reach the model`, async () => {
    const before = groq.calls.length;
    const who = account();
    assert.equal((await call(action, null, body)).status, 401);
    assert.equal((await call(action, who, { ...body, job: { text: '  ' } })).status, 400);
    assert.equal((await call(action, who, { job: JOB })).status, 400);
    assert.deepEqual(txFor(who), []);
    assert.equal((await call(action, account({ credits: 0 }), body)).status, 403);
    assert.equal(groq.calls.length, before);
  });

  test(`${action}: Premium pays nothing`, async () => {
    const who = account({ credits: 0, isPremium: true });
    assert.equal((await call(action, who, body)).status, 200);
    assert.deepEqual(txFor(who), []);
  });

  test(`${action}: a failure gives the credit back once and says nothing internal`, async () => {
    for (const [reply, status] of [[() => ({ status: 500, message: 'secret provider text' }), 502], [() => ({ content: '{"requirements": [' }), 502]]) {
      const who = account();
      const res = await call(action, who, body, reply);
      assert.equal(res.status, status);
      assert.ok(!JSON.stringify(res.body).includes('secret'));
      assert.equal(store.account(who.id).credits, 1);
      assert.deepEqual(txFor(who).map((t) => t.type), ['usage', 'refund']);
    }
  });

  test(`${action}: an answer with nothing in it is not charged for`, async () => {
    const who = account();
    const nothing = () => say(action === 'explain' ? { requirements: [] } : { summary: 'Led 900 people at Quillfern as Chief Astronaut.' });
    const res = await call(action, who, body, nothing);
    assert.equal(res.status, 200);
    assert.equal(res.body.refunded, true);
    assert.equal(store.account(who.id).credits, 1);
  });
}

test('the second model answers when the first one is down, for one credit', async () => {
  const who = account();
  gemini.state.reply = (body) => JSON.stringify(JSON.stringify(body.systemInstruction).includes('matches') ? MATCHES : REQS);
  try {
    const res = await call('explain', who, EXPLAIN, () => ({ status: 500 }));
    assert.equal(res.status, 200);
    assert.equal(res.body.requirements.length, 3);
  } finally {
    gemini.state.reply = geminiDown;
  }
  assert.deepEqual(txFor(who).map((t) => t.type), ['usage']);
});

test('two requests holding one credit: one is answered, the other gets 403', async () => {
  const who = account();
  const results = await Promise.all([call('explain', who, EXPLAIN), call('explain', who, EXPLAIN)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 403]);
  assert.equal(store.account(who.id).credits, 0);
});

test('migration 007 missing: 503, the model is never called, the log names the migration', async () => {
  const who = account();
  const before = groq.calls.length;
  const logs = harness.logs.length;
  supabase.options.migrated = false;
  try {
    assert.equal((await call('explain', who, EXPLAIN)).status, 503);
  } finally {
    supabase.options.migrated = true;
  }
  assert.equal(groq.calls.length, before);
  assert.ok(harness.logs.slice(logs).some((r) => r.level === 'error' && String(r.msg).includes(MIGRATION_FILE)));
});

test('a server with no key refuses before the spend', async () => {
  const who = account();
  const key = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    assert.equal((await call('explain', who, EXPLAIN)).status, 502);
  } finally {
    process.env.GROQ_API_KEY = key;
  }
  assert.deepEqual(txFor(who), []);
});

test('no resume or job text in the logs, and nothing reached past loopback', () => {
  const logs = JSON.stringify(harness.logs);
  for (const text of ['Larkspur', 'Quillfern', 'Playwright']) assert.ok(!logs.includes(text), text);
  assert.deepEqual(harness.blocked, []);
});
