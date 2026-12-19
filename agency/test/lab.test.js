/** The whole way, without a real model: the example bot, a case, the Judge, the report, and what can be done with a run. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-lab-'));
process.env.AGENCY_OUT = path.join(tmp, 'out');
const config = require('../lib/config');
const cases = require('../lib/cases');
const lab = require('../lib/lab');
const bot = require('../targets/example-http/demo-bot');

// a "model" that is a small program: it shows that any command can be the Judge, and it costs nothing
const fake = path.join(tmp, 'fake.js');
fs.writeFileSync(fake, `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
 if(/You are an actor/.test(s)) return console.log(JSON.stringify(/turn 1 of/.test(s)?{say:'when book come?',mood:'bored',intent:'wants to know'}:{say:'',stop:true,intent:'gave up'}));
 if(/Pick the ONE check/.test(s)) return console.log('{"id":"in-transit"}');
 if(/You compare the runs/.test(s)) return console.log('{"headline":"compared","differences":["d"]}');
 if(/You are the Reporter/.test(s)) return console.log('{"headline":"<b>done</b>","tone":"mixed","worked":["w"]}');
 console.log(JSON.stringify({scores:{relevance:{score:4,reason:'ok'},businessValue:{score:4,reason:'ok'}},hypotheses:[{id:'H1',verdict:'refuted',reason:'x'}],expected:{verdict:'matches'},observations:['o']}));});`);

let server; let cfg;
test.before(async () => {
    server = await bot.start(0);
    fs.cpSync(path.join(config.ROOT, 'targets', 'example-http'), path.join(tmp, 'ex'), { recursive: true });
    const f = path.join(tmp, 'ex', 'config.json');
    const c = JSON.parse(fs.readFileSync(f, 'utf8'));
    c.target.url = `http://127.0.0.1:${server.address().port}/chat`;
    c.models.judge = { provider: 'command', command: [process.execPath, fake] };
    fs.writeFileSync(f, JSON.stringify(c));
    cfg = config.load(path.join(tmp, 'ex'));
});
test.after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const verdicts = (run) => run.judged.map((r) => r.verdict);
const ready = (id) => { cases.approve(cfg, id); return cases.loadCase(cfg, id); };

let first;
test('a scripted case end to end: the mistake of the bot is found, the page is whole and escaped', async () => {
    const { run, html } = first = await lab.runCase({ cfg, theCase: ready('CASE-001') });
    assert.deepStrictEqual(verdicts(run), ['PASS', 'FAIL', 'PASS', 'PASS']);
    const page = fs.readFileSync(html, 'utf8');
    for (const x of ['At a glance', 'What was not checked', 'Player · the character', 'Operator · the session', 'Judge · question by question', 'Reporter · summary', '&lt;b&gt;done&lt;/b&gt;', 'not reported']) assert.ok(page.includes(x), x);
    assert.ok(!/<b>done<\/b>|undefined|\[object Object\]|NaN/.test(page));
    assert.strictEqual(run.cost.lab, null); // this model does not report a price
});
test('the same run without the oracle: skipped and said, not failed', async () => {
    const { run } = await lab.runCase({ cfg, theCase: ready('CASE-001'), noOracle: true });
    assert.deepStrictEqual(verdicts(run), ['PASS', 'PASS', 'PASS', 'PASS']);
    assert.match(run.notChecked[0], /Q1, Q2, Q4: the run was started without the oracle/);
    assert.notStrictEqual(run.runId, first.run.runId);
    assert.match(fs.readFileSync(first.html, 'utf8'), /Run #2/); // the first page now links to the second run
});
test('judging again keeps the scores and asks no model', async () => {
    const before = first.run.judged[0].quality.reply;
    fs.renameSync(fake, `${fake}.off`);
    const { run } = await lab.rejudge({ cfg, caseId: 'CASE-001', runId: first.run.runId });
    fs.renameSync(`${fake}.off`, fake);
    assert.deepStrictEqual([run.judged[0].quality.reply, run.judged[1].verdict], [before, 'FAIL']);
    assert.match(run.rejudged.note, /the code checks are new/);
});
test('an improvised case: the character leads, the Judge picks its own check; frozen, it is a scripted case', async () => {
    const { run } = await lab.runCase({ cfg, theCase: ready('CASE-002') });
    assert.deepStrictEqual([run.session.turns.length, run.session.turns[0].player.mood, run.session.stopReason], [1, 'bored', 'the character stopped: gave up']);
    assert.strictEqual(run.judged[0].plan.spec.derived, true);
    cases.freeze(cfg, run, 'CASE-009');
    const frozen = cases.loadCase(cfg, 'CASE-009');
    assert.throws(() => cases.assertApproved(frozen), /not approved/);
    assert.deepStrictEqual([frozen.mission.mode, frozen.mission.steps[0].text, frozen.mission.steps[0].expect.oracle[0].derived], ['scripted', 'when book come?', true]);
    assert.throws(() => cases.freeze(cfg, run, 'CASE-009'), /already exists/);
});
test("a recorded chat is judged like a played one; a question of one's own gets no expected result", async () => {
    const f = path.join(tmp, 'chat.txt');
    fs.writeFileSync(f, '19/12/2026, 20:31 - Mira: Which of my orders are on the way\n19/12/2026, 20:31 - Shop: 3 of your orders\n19/12/2026, 20:32 - Mira: are you open today?\n19/12/2026, 20:33 - Shop: Yes');
    const { run, html } = await lab.importCase({ cfg, theCase: ready('CASE-001'), file: f, bot: 'Shop' });
    assert.deepStrictEqual(verdicts(run), ['FAIL', 'PASS']);
    assert.ok(run.notChecked.some((x) => /^Q2: not a question of the case/.test(x)) && run.notChecked.some((x) => /no seconds/.test(x)));
    assert.match(fs.readFileSync(html, 'utf8'), /a recorded chat/);
});
test('the next line for a chat typed by hand', async () => {
    assert.strictEqual((await lab.nextLine({ cfg, theCase: ready('CASE-002') })).say, 'when book come?');
});
test('a round: every configuration, one page; a run that cannot be played is said', async () => {
    const { round, html } = await lab.runRound({ cfg, theCase: ready('CASE-001') });
    assert.deepStrictEqual(round.rows.map((r) => r.pass), [3, 3]);
    assert.match(fs.readFileSync(html, 'utf8'), /Brief answers/);
    const { round: r2 } = await lab.runRound({ cfg: { ...cfg, target: { ...cfg.target, url: 'http://example.com/' } }, theCase: ready('CASE-001') });
    assert.match(r2.rows[0].missing, /not in limits.allowedHosts/);
});
test('when judging breaks, the conversation is kept', async () => {
    const broken = { ...cfg, knowledgeFile: 'missing.txt' };
    await assert.rejects(lab.runCase({ cfg: broken, theCase: ready('CASE-001') }), /The conversation itself is saved/);
});
