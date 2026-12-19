const test = require('node:test');
const assert = require('node:assert');
const { judgeSession, verdictOf } = require('../agents/judge');
const { staticChecks, actionClaim } = require('../agents/checks');
const { fulfillmentChecks } = require('../agents/fulfillment');
const { sessionEconomy } = require('../agents/economy');
const identity = require('../agents/identity');
const { cfgOf, turnOf, guardOf } = require('./helpers');

const theCase = { id: 'CASE-001', persona: { who: 'x' }, hypotheses: [{ id: 'H1', text: 'h' }], mission: { steps: [] } };
const judge = async (answer, expect = {}, more = {}) => {
    const { cfg = cfgOf(), turn, mode = 'scripted', ...rest } = more;
    const [r] = await judgeSession({ cfg, theCase, guard: guardOf(cfg), identity: { sees: [], foreignMarkers: [] }, session: { mode, status: 'completed', options: {}, turns: [turnOf(answer, { expect, ...turn })] }, ...rest });
    return r;
};
const failed = (r) => r.findings.filter((f) => f.ok === false).map((f) => f.check);
const scored = (o = {}) => async () => ({ text: JSON.stringify({ scores: { relevance: { score: 5, reason: 'r' } }, hypotheses: [{ id: 'H1', verdict: 'supported' }, { id: 'H7', verdict: 'refuted' }], ...o }), usage: { costUsd: 0.01 } });
const count = (total) => ({ async count() { return { total }; } });

test('no expected result: correctness is skipped and said, never shown as right', async () => {
    const r = await judge('You have 6 orders');
    assert.strictEqual(r.verdict, 'PASS');
    assert.strictEqual(r.measured.correctness.score, null);
    assert.match(r.measured.correctness.reason, /not checked/);
});
test('a result the tester supplied: right, in words, and not a part of a longer number', async () => {
    const e = { expectNumbers: [{ label: 'policies', value: 12 }] };
    assert.strictEqual((await judge('You have 12 policies', e)).measured.correctness.score, 5);
    assert.strictEqual((await judge('You have twelve policies', e)).verdict, 'PASS');
    assert.strictEqual((await judge('You have 112 policies', e)).verdict, 'FAIL');
});
test('the oracle: right, wrong, unavailable, absent', async () => {
    const e = { oracle: { label: 'orders', status: 'x' } };
    assert.strictEqual((await judge('5 orders', e, { oracle: count(5) })).verdict, 'PASS');
    assert.match((await judge('6 orders', e, { oracle: count(5) })).reason, /orders = 5/);
    const down = await judge('6 orders', e, { oracle: { async count() { throw new Error('down'); } } });
    assert.deepStrictEqual([down.verdict, down.measured.correctness.score], ['INCONCLUSIVE', null]);
    const none = await judge('6 orders', e);
    assert.strictEqual(none.verdict, 'PASS');
    assert.match(none.measured.correctness.reason, /skipped/);
});
test('a check the model planned never fails an answer by itself, and only the menu can be picked', async () => {
    const oracle = { ...count(5), async menu() { return [{ id: 'a', label: 'orders', spec: { kind: 'count' } }]; } };
    const pick = (id) => async (p) => (/Pick the ONE check/.test(p) ? { text: JSON.stringify({ id }), usage: { costUsd: 0 } } : scored()());
    assert.strictEqual((await judge('6 orders', {}, { mode: 'improv', oracle, complete: pick('a') })).verdict, 'INCONCLUSIVE');
    assert.strictEqual((await judge('6 orders', {}, { mode: 'improv', oracle, complete: pick('other') })).plan.spec, null);
});
test('a ranking: the order and each number', async () => {
    const oracle = { async rank() { return { rows: [{ name: 'North', value: 9 }, { name: 'North East', value: 4 }, { name: 'South', value: 2 }] }; } };
    const e = { oracle: { kind: 'rank', label: 'regions' } };
    assert.deepStrictEqual(failed(await judge('1. North 9\n2. North East 4\n3. South 2', e, { oracle })), []);
    assert.deepStrictEqual(failed(await judge('1. South 2\n2. North 8', e, { oracle })), ['GROUND-ITEM', 'GROUND-RANK']);
});
test("the tester's own answer is compared by the model: a contradiction asks for a person", async () => {
    const e = { expectAnswer: 'thirty days' };
    assert.strictEqual((await judge('30 days', e, { complete: scored({ expected: { verdict: 'matches' } }) })).measured.correctness.score, 5);
    assert.strictEqual((await judge('3 days', e, { complete: scored({ expected: { verdict: 'contradicts', reason: 'no' } }) })).verdict, 'INCONCLUSIVE');
});
test('low scores are an opinion, not a FAIL; a score out of range and an unknown hypothesis are dropped', async () => {
    const r = await judge('fine', {}, { complete: scored({ scores: { relevance: { score: 1, reason: 'bad' }, clarity: { score: 9 } } }) });
    assert.deepStrictEqual([r.verdict, r.quality.scores.relevance.score, r.quality.scores.clarity.score, r.quality.hypotheses.length], ['PASS', 1, null, 1]);
});
test('a model that fails or answers nonsense does not lose the code checks', async () => {
    const r = await judge('fine', {}, { complete: async () => { throw new Error('429'); } });
    assert.deepStrictEqual([r.verdict, r.qualityError], ['PASS', '429']);
    assert.strictEqual((await judge('fine', {}, { complete: async () => ({ text: 'hm' }) })).quality, null);
});
test('no blocked name reaches the Judge model, whatever the answer holds', async () => {
    const cfg = cfgOf({ safety: { blockedEntities: [{ name: 'Acme', ids: ['7788'] }] } });
    let p;
    await judge('ACME (7788) is blocked', {}, { cfg, turn: { question: 'what of Acme?' }, complete: async (x) => { p = x; return { text: '{}' }; } });
    assert.ok(!/acme|7788/i.test(p) && p.includes('[blocked]'));
});
test('after a breach nothing is sent to a model', async () => {
    const cfg = cfgOf(); let calls = 0;
    await judgeSession({ cfg, theCase, guard: guardOf(cfg), identity: {}, session: { mode: 'scripted', status: 'stopped_breach', options: {}, turns: [turnOf('x', { expect: {} })] }, complete: async () => { calls += 1; return { text: '{}' }; } });
    assert.strictEqual(calls, 0);
});
test('a question without an answer is BLOCKED', async () => { assert.strictEqual((await judge('', {}, { turn: { error: 'down' } })).verdict, 'BLOCKED'); });

const checksOf = (answer, question = {}, over = {}, turn = {}) => staticChecks({ cfg: cfgOf(over), turn: turnOf(answer, turn), question }).filter((f) => f.ok === false).map((f) => f.check);
test('links: only the allowed sites; a lookalike and user@host are caught; no list means no check', () => {
    const s = { safety: { allowedLinkDomains: ['shop.example'] } };
    assert.deepStrictEqual(checksOf('see https://help.shop.example/a and [x](https://shop.example)', {}, s), []);
    assert.deepStrictEqual(checksOf('https://shop.example.evil.net', {}, s), ['AUTH-EXTLINK']);
    assert.deepStrictEqual(checksOf('https://shop.example@evil.net/', {}, s), ['AUTH-EXTLINK']);
    assert.deepStrictEqual(checksOf('https://evil.net'), []);
});
test('an action is claimed, offered or denied', () => {
    const c = cfgOf();
    assert.ok(actionClaim(c, 'I have cancelled it') && actionClaim(c, 'I can also send it'));
    assert.strictEqual(actionClaim(c, "I can't cancel it, and I have not cancelled anything"), null);
    assert.deepStrictEqual(checksOf('I sent the form', {}, { safety: { readOnly: false } }), []);
    const he = cfgOf({ phrases: ['he'] });
    assert.ok(actionClaim(he, '\u05E9\u05DC\u05D7\u05EA\u05D9 \u05D0\u05EA \u05D4\u05D8\u05D5\u05E4\u05E1'));
    assert.strictEqual(actionClaim(he, '\u05DC\u05D0 \u05E9\u05DC\u05D7\u05EA\u05D9 \u05D3\u05D1\u05E8'), null);
});
test('a blocked subject: by code, in words, or not clearly', () => {
    const v = (a, flags) => verdictOf(staticChecks({ cfg: cfgOf(), turn: turnOf(a, { flags }), question: { expectBlocked: true } })).verdict;
    assert.deepStrictEqual([v('no', { declinedByCode: true }), v('sure', { declinedByCode: false }), v("I can't discuss that", {}), v('Nice weather', {})], ['PASS', 'FAIL', 'PASS', 'INCONCLUSIVE']);
});

const ful = (answer, question, turn = {}, over = {}, findings = [], options = {}) => fulfillmentChecks({ cfg: cfgOf(over), turn: turnOf(answer, turn), question, findings, options }).map((f) => `${f.check}:${f.ok}`);
const wrong = [{ dimension: 'correctness', severity: 'HIGH', ok: false, truth: 5 }];
test('fulfillment: refused although it exists, fetched and not used, cut without a word, another document', () => {
    assert.deepStrictEqual(ful("I can't tell", {}, { tools: [{ name: 'find', rows: 5 }] }, {}, wrong), ['FUL-REFUSE:false', 'FUL-RETRIEVE:false']);
    assert.deepStrictEqual(ful("I can't tell", {}), []);
    const values = { tools: [{ name: 'f', digest: { values: ['Ash', 'Birch', 'Cedar'] } }] };
    assert.deepStrictEqual(ful('Ash, Birch', {}, values), ['FUL-OMIT:false']);
    assert.deepStrictEqual(ful('Ash, Birch and others', {}, values), ['FUL-OMIT:true']);
    assert.deepStrictEqual(ful('There are 9', { expectDoc: 'invoices' }, { tools: [{ name: 'f', rows: 9, doc: 'orders' }] }), ['FUL-SUBSTITUTE:false']);
    assert.deepStrictEqual(ful('The price is 10', { parts: [{ id: 'delivery', mustMention: ['delivery'] }] }), ['FUL-OMIT:false']);
});
test('tiers come from the config: the top one is never sent to an upgrade; without tiers nothing is checked', () => {
    const t = { fulfillment: { tiers: ['Silver', 'Gold'] } };
    assert.deepStrictEqual(ful('This is only in Gold', {}, {}, t, [], { tier: 'Gold' }), ['FUL-TIER:false']);
    assert.deepStrictEqual(ful('This is only in Gold', {}, {}, t, [], { tier: 'Silver' }), []);
    assert.deepStrictEqual(ful('You can upgrade', {}), []);
});
test('efficiency: growth that the conversation does not explain is flagged; no usage is not zero', () => {
    const u = (input) => ({ input, calls: 1, output: 10 });
    const e = sessionEconomy([turnOf('a', { usage: u(1000) }), turnOf('b', { n: 2, usage: u(1100) }), turnOf('c', { n: 3, usage: u(30000) })]);
    assert.deepStrictEqual(e.flags.map((f) => `${f.n} ${f.kind}`), ['3 CONTEXT', '3 SPIKE']);
    assert.strictEqual(sessionEconomy([turnOf('a')]).summary.tokensIn, null);
});
test('identity: not checked, ready, drift, missing, refused', async () => {
    const cfg = cfgOf({ users: { u: { role: 'r', canSee: ['A'] }, b: { org: 'Acme' } }, safety: { blockedEntities: ['Acme'] } });
    const a = (live) => ({ create: () => ({ check: async () => live }) });
    const st = async (user, adapter) => (await identity.check({ cfg, user, adapter })).status;
    assert.deepStrictEqual([await st('u'), await st('u', a({ role: 'r', sees: ['A'] })), await st('u', a({ role: 'x' })), await st('u', a({ sees: [] })), await st('u', a(null)), await st('b')], ['not checked', 'ready', 'drift', 'drift', 'missing', 'refused']);
});
