const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { numbersIn, parseJson, redactor, sumKnown } = require('../lib/util');
const config = require('../lib/config');
const cases = require('../lib/cases');
const { parseWhatsApp, readChat, toTurns } = require('../lib/importChat');
const { cfgOf } = require('./helpers');

test('numbers: thousands, decimals and words; not dates, not codes, not part of a longer number', () => {
    assert.deepStrictEqual(numbersIn('You have 1,457 items, 12.5% more, since 1.12.2026 (PL-5)'), [1457, 12.5]);
    assert.ok(!numbersIn('there are 112 orders').includes(12));
    assert.ok(numbersIn('you have Two left', { two: 2 }).includes(2));
    assert.deepStrictEqual(numbersIn('\u05DB-30 \u05D9\u05DE\u05D9\u05DD'), [30]); // a Hebrew prefix is not a code
});
test('JSON from a model: in fences, in prose, and with an unescaped Hebrew abbreviation', () => {
    assert.strictEqual(parseJson('```json\n{"a":1}\n```').a, 1);
    assert.strictEqual(parseJson('Here: {"a":2} done').a, 2);
    assert.ok(parseJson('{"a":"\u05DE\u05E2"\u05DE ok"}').a.includes('ok'));
    assert.strictEqual(parseJson('no'), null);
});
test('blocked names: aliases and ids, any case or spacing, also inside a sentence', () => {
    const r = redactor([{ name: 'Acme Corp', aliases: ['ACM'], ids: ['77123'] }], '[x]');
    assert.strictEqual(r.redact('about acme  corp (77123) and acm.'), 'about [x] ([x]) and [x].');
    assert.ok(r.mentions('ACME CORP') && !r.mentions('nothing'));
    assert.strictEqual(redactor([]).mentions('x'), false);
});
test('an unknown cost is not zero', () => { assert.strictEqual(sumKnown([null, undefined]), null); assert.strictEqual(sumKnown([1, null]), 1); });

test('config: defaults, a wrong criterion, a key in the file, a host that was not allowed', () => {
    const c = cfgOf({ tone: 'warm', extraCriteria: [['empathy', 'shows care']] });
    assert.strictEqual(c.criteriaList.length, 9);
    assert.match(c.criteriaList.find(([k]) => k === 'tone')[1], /^warm, in the language/);
    assert.throws(() => cfgOf({ extraCriteria: ['x'] }), /criteria/);
    assert.throws(() => cfgOf({ models: { judge: { provider: 'anthropic', apiKey: 'x' } } }), /never put a key/);
    assert.throws(() => config.assertHost(c, 'https://example.com/x'), /not in limits.allowedHosts/);
    assert.throws(() => config.assertHost(c, 'file:///x'), /not http/);
    const w = cfgOf({ limits: { allowedHosts: ['*.test.example'] } });
    assert.ok(config.assertHost(w, 'https://a.test.example/'));
    assert.throws(() => config.assertHost(w, 'https://eviltest.example/'));
});
test('both language packs compile', () => { const c = cfgOf({ phrases: ['en', 'he'] }); assert.ok(c.P.refusal.test("I can't") && c.P.refusal.test('\u05DC\u05D0 \u05E0\u05D9\u05EA\u05DF')); });

const CASE = { id: 'CASE-001', title: 't', question: 'q', user: null, persona: { who: 'w', style: 's' }, hypotheses: [{ id: 'H1', text: 'h' }], mission: { mode: 'scripted', steps: [{ text: 'hello', hypotheses: ['H1'] }] } };
test('a case: what is wrong is said; unknown expectations are refused, not ignored', () => {
    const c = cfgOf();
    assert.deepStrictEqual(cases.problemsOf(c, CASE), []);
    const bad = cases.problemsOf(c, { ...CASE, user: 'x', mission: { mode: 'scripted', steps: [{ text: 'a', hypotheses: ['H9'], expect: { expectNumber: 3, oracle: {} } }] } });
    assert.strictEqual(bad.length, 4);
    const b = cfgOf({ safety: { blockedEntities: ['Acme'] } });
    assert.ok(cases.problemsOf(b, { ...CASE, mission: { mode: 'improv' }, premise: { situation: 'works at Acme', objectives: ['x'] } }).some((x) => /blocked entity/.test(x)));
});
test('approval: needed, and undone by a change to the case but not by notes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-'));
    const c = { ...cfgOf(), dir };
    fs.mkdirSync(path.join(dir, 'cases'));
    fs.writeFileSync(cases.fileOf(c, 'CASE-001'), JSON.stringify(CASE));
    assert.throws(() => cases.assertApproved(cases.loadCase(c, 'CASE-001')), /not approved/);
    cases.approve(c, 'CASE-001');
    const ok = cases.loadCase(c, 'CASE-001');
    cases.assertApproved({ ...ok, labNotes: [{ finding: 'x' }] });
    assert.throws(() => cases.assertApproved({ ...ok, title: 'other' }), /changed after/);
    fs.rmSync(dir, { recursive: true });
});

const IOS = '\u200E[19/12/2026, 20:31:05] Bot: hi, how can I help?\n[19/12/2026, 20:31:10] Dana: my pension\n[19/12/2026, 20:31:12] Dana: how much?\n[19/12/2026, 20:31:20] Bot: Let me check\n[19/12/2026, 20:31:31] Bot: You have 4 policies\nand one is paused\n[19/12/2026, 20:32:00] Dana: ok';
test('a WhatsApp export with seconds: messages joined, greeting skipped, times measured, no answer said', () => {
    const f = path.join(os.tmpdir(), `chat-${process.pid}.txt`);
    fs.writeFileSync(f, IOS);
    assert.throws(() => readChat(f, {}), /Names in this chat: Bot, Dana/);
    const t = toTurns(readChat(f, { bot: 'Bot' }));
    assert.strictEqual(t.length, 2);
    assert.strictEqual(t[0].question, 'my pension\nhow much?');
    assert.strictEqual(t[0].answer, 'Let me check\n\nYou have 4 policies\nand one is paused');
    assert.deepStrictEqual([t[0].firstMs, t[0].ms], [8000, 19000]);
    assert.match(t[1].error, /no answer/);
    fs.unlinkSync(f);
});
test('an Android export has minutes only: the time is not recorded; 12-hour clocks and month-first dates are read', () => {
    const m = parseWhatsApp('12/19/26, 8:31\u202FPM - Messages are end-to-end encrypted\n12/19/26, 8:31\u202FPM - Dana: hi\n12/19/26, 8:33\u202FPM - Bot: hello', true);
    assert.strictEqual(m.length, 2);
    assert.strictEqual(new Date(m[0].at).toISOString(), '2026-12-19T20:31:00.000Z');
    assert.strictEqual(toTurns([{ ...m[0], from: 'user' }, { ...m[1], from: 'bot' }])[0].ms, null);
});
