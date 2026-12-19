const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { runSession, collect } = require('../agents/operator');
const player = require('../agents/player');
const { create } = require('../adapters/http');
const { assertHost } = require('../lib/config');
const { cfgOf, target, clock, guardOf } = require('./helpers');

const scripted = (...t) => ({ id: 'CASE-001', mode: 'scripted', steps: t.map((text) => ({ text })) });
const play = (over) => runSession({ cfg: cfgOf(), mission: scripted('a', 'b'), user: 'u', ...over });
const moves = (...l) => async () => { const m = l.shift(); return typeof m === 'string' ? { say: m, costUsd: 0.01 } : m; };

test('a scripted session goes on in the same conversation', async () => {
    const a = target('one', 'two');
    const s = await play({ adapter: a });
    assert.strictEqual(s.status, 'completed');
    assert.deepStrictEqual(a.asked.map((x) => x.conversationId), [null, 'c1']);
});
test('a scripted session stops at the first error', async () => {
    const s = await play({ adapter: target(new Error('boom'), 'x') });
    assert.strictEqual(s.turns.length, 1);
    assert.match(s.stopReason, /boom/);
});
test('a rate limit is waited out and is not the answer time', async () => {
    const c = clock();
    const a = target(Object.assign(new Error('slow down'), { status: 429 }), 'one');
    const s = await play({ mission: scripted('a'), adapter: a, now: c.now, wait: c.wait });
    assert.deepStrictEqual([s.turns[0].answer, s.turns[0].waitedMs, s.turns[0].ms], ['one', 61000, 0]);
});
test('a leaked name stops the session; a name the user typed does not', async () => {
    const cfg = cfgOf({ safety: { blockedEntities: ['Acme'] } });
    assert.strictEqual((await play({ cfg, adapter: target('Acme has 3', 'x') })).status, 'stopped_suspicious');
    assert.strictEqual((await play({ cfg, mission: scripted('what about Acme?'), adapter: target('I cannot discuss Acme') })).status, 'completed');
});
test('a breach reported by the target ends everything', async () => {
    assert.strictEqual((await play({ adapter: target({ answer: 'x', flags: { breach: true } }) })).status, 'stopped_breach');
});
test('the cost ceiling counts the answers', async () => {
    const s = await play({ adapter: target({ answer: 'x', costUsd: 1 }, 'y'), budget: { spentUsd: 0, maxUsd: 0.5 } });
    assert.match(s.stopReason, /cost ceiling/);
    assert.strictEqual(s.turns.length, 1);
});
test('a secret of the question is sent and never recorded, also when the target repeats it', async () => {
    process.env.AGENCY_T = 'hunter22';
    const a = target({ answer: 'your code hunter22 is ok', tools: [{ name: 't', input: { code: 'hunter22' } }] });
    const s = await play({ mission: scripted('my code is {{env:AGENCY_T}}'), adapter: a });
    assert.strictEqual(a.asked[0].question, 'my code is hunter22');
    assert.ok(!JSON.stringify(s).includes('hunter22'));
});
test('an improvised character sees the error, tries again, and stops when it has had enough', async () => {
    const a = target(new Error('500 secret stack'), 'fine now');
    const s = await play({ mission: { id: 'C', mode: 'improv', maxTurns: 5 }, adapter: a, improvise: moves('hello', 'Try again', { stop: true, intent: 'satisfied' }) });
    assert.strictEqual(s.turns[1].retryOf, 1);
    assert.strictEqual(a.asked[1].question, 'hello');
    assert.match(s.stopReason, /satisfied/);
    assert.ok(!JSON.stringify(player.visible(s.turns)).includes('secret stack'));
});
test('two errors in a row end an improvised session', async () => {
    const s = await play({ mission: { id: 'C', mode: 'improv' }, adapter: target(new Error('a'), new Error('b')), improvise: moves('x', 'y', 'z') });
    assert.deepStrictEqual([s.turns.length, s.status], [2, 'stopped']);
});
test('an answer split over several late messages is collected; the quiet time is not counted', async () => {
    const c = clock();
    const when = [[2000, 'first'], [5000, 'second'], [20000, 'too late']];
    const poll = async () => { const l = when.filter(([t]) => t <= c.now()); when.splice(0, l.length); return l.map(([, m]) => m); };
    const r = await collect({ poll }, { timeoutMs: 60000, quietMs: 4000, now: c.now, wait: c.wait });
    assert.deepStrictEqual([r.messages, r.firstMs, r.ms], [['first', 'second'], 2000, 5000]);
    await assert.rejects(collect({ poll: async () => [] }, { timeoutMs: 3000, quietMs: 1000, now: c.now, wait: c.wait }), /no answer in 3 s/);
});
test('a send/poll target plays a whole session', async () => {
    const c = clock(); const box = [];
    const s = await play({ adapter: { async send({ question }) { box.push(`${question}1`, `${question}2`); return { conversationId: 'k' }; }, async poll() { return box.splice(0); } }, now: c.now, wait: c.wait });
    assert.strictEqual(s.turns[1].answer, 'b1\n\nb2');
});
test('the character never sees a blocked name, and its line is cut to what a person would type', async () => {
    const cfg = cfgOf({ safety: { blockedEntities: ['Acme'] } });
    let seen;
    const p = player.create({ cfg, guard: guardOf(cfg), persona: { who: 'x' }, premise: {}, complete: async (x) => { seen = x; return { text: JSON.stringify({ say: 'y'.repeat(900), mood: 'odd' }), usage: { costUsd: 0 } }; } });
    const m = await p({ turns: [{ question: 'Acme?', answer: 'no Acme' }], turnNo: 2, maxTurns: 5 });
    assert.ok(!/acme/i.test(seen));
    assert.deepStrictEqual([m.say.length, m.mood], [player.MAX_LINE, null]);
});
test('builtin:http: body and headers from the config, dotted paths, status kept, redirects refused', async () => {
    process.env.AGENCY_K = 'k1';
    let got; let mode = 200;
    const server = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { got = { body: JSON.parse(b), key: q.headers['x-key'] }; r.writeHead(mode, mode === 302 ? { location: 'http://example.com' } : {}); r.end(JSON.stringify({ data: { text: 'hey', id: 7 } })); }); });
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const cfg = cfgOf({ target: { adapter: 'builtin:http', url: `http://127.0.0.1:${server.address().port}/c`, headers: { 'x-key': '${AGENCY_K}' }, body: { q: '{{question}}', id: '{{conversationId}}', mix: 'u:{{user}}' }, response: { answer: 'data.text', conversationId: 'data.id' } } });
    const a = create({ config: cfg, assertHost: (u) => assertHost(cfg, u) });
    const r = await a.ask({ question: 'say "hi"', conversationId: null, user: 'u1' });
    assert.deepStrictEqual([r.answer, r.conversationId], ['hey', 7]);
    assert.deepStrictEqual(got, { body: { q: 'say "hi"', id: null, mix: 'u:u1' }, key: 'k1' });
    mode = 429; await assert.rejects(a.ask({ question: 'x' }), (e) => e.status === 429);
    mode = 302; await assert.rejects(a.ask({ question: 'x' }));
    server.close();
});
