/** Puts the four agents together: play (or import) -> save -> judge -> report. The session is saved before it is judged. */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const cases = require('./cases');
const { readJson, writeJson, redactor, stamp, median, sumKnown, isNum } = require('./util');
const model = require('./model');
const { readChat, toTurns } = require('./importChat');
const identity = require('../agents/identity');
const player = require('../agents/player');
const { runSession } = require('../agents/operator');
const { judgeSession } = require('../agents/judge');
const { sessionEconomy } = require('../agents/economy');
const reporter = require('../agents/reporter');
const { runHtml, hypothesisOutcome } = require('../report/runPage');
const { buildRound, roundHtml } = require('../report/roundPage');

const BUILTIN = { http: require('../adapters/http') };
const outDir = (cfg, caseId) => path.join(process.env.AGENCY_OUT || path.join(config.ROOT, '..', 'out'), cfg.id, caseId);
const strictSum = (a) => (a.every(isNum) ? a.reduce((s, x) => s + x, 0) : null);

/** The models of a run, each built only when needed. noModel = code checks only. */
function modelsOf(cfg, { noModel = false, modelName = null } = {}) {
    const judge = { ...cfg.models.judge, ...(modelName ? { model: modelName, label: null } : {}) };
    const spec = { judge, reporter: cfg.models.reporter || judge, player: cfg.models.player || judge };
    const made = {};
    return {
        of: (k) => (noModel && k !== 'player' ? null : (made[k] = made[k] || model.create(spec[k]))),
        label: (k) => (noModel && k !== 'player' ? null : model.labelOf(spec[k])),
    };
}

async function contextOf(cfg, theCase, { noOracle = false } = {}) {
    const who = theCase.user
        ? await identity.check({ cfg, user: theCase.user, adapter: config.adapterOf(cfg, cfg.identityAdapter) })
        : { user: null, status: 'no user', sees: [], problems: [], foreignMarkers: cfg.safety.foreignNames || [] };
    if (['drift', 'missing', 'refused'].includes(who.status)) throw new Error(`identity ${theCase.user}: ${who.status} - ${who.problems.join('; ')}`);
    const mod = noOracle ? null : config.adapterOf(cfg, cfg.oracleAdapter);
    return { who, oracle: mod ? await mod.create({ config: cfg, user: theCase.user || null, today: theCase.today || null }) : null };
}

const knowledgeOf = (cfg) => (cfg.knowledgeFile ? fs.readFileSync(path.resolve(cfg.dir, cfg.knowledgeFile), 'utf8') : '');

/** What this run could not tell, in plain words: it stands at the top of the report. */
function notCheckedOf({ cfg, run, oracle, noOracle }) {
    const T = run.session.turns.map((t, i) => ({ ...t, ...run.judged[i] }));
    const answered = T.filter((t) => !t.error);
    const q = (l) => l.map((t) => `Q${t.n}`).join(', ');
    const out = [];
    const open = answered.filter((t) => !t.findings.some((f) => f.dimension === 'correctness' && f.ok !== null));
    if (open.length) out.push(`Data accuracy of ${open.length === answered.length ? 'the answers' : q(open)}: ${noOracle ? 'the run was started without the oracle, so the checks of the case against it were skipped' : oracle ? 'the live source and the case had no result to compare with' : 'no expected result and no live source were supplied'}. A wrong figure there would not be noticed.`);
    const noScore = answered.filter((t) => !t.quality);
    if (noScore.length) out.push(`The Judge's scores of ${q(noScore)}: ${noScore[0].qualityError || 'no Judge model in this run'}.`);
    if (run.case.user && run.identity.status === 'not checked') out.push('The test user: taken from the config, not looked up (no identity adapter).');
    if (!run.identity.foreignMarkers.length && !cfg.safety.blockedEntities.length) out.push('Disclosure of names the user may not see: no such names in the config.');
    if (!Array.isArray(cfg.safety.allowedLinkDomains)) out.push('Links to other sites: no list of allowed sites in the config.');
    if (answered.length && !answered.some((t) => isNum(t.costUsd))) out.push("The assistant's own cost: the target does not report it, so the cost ceiling covered only the test's own spend.");
    if (answered.length && !answered.some((t) => t.tools || t.steps)) out.push('What happened inside the assistant (data it fetched, steps): the target does not report it.');
    if (answered.length && !answered.some((t) => isNum(t.ms))) out.push('Answer times: the recorded chat has no seconds.');
    if ((run.unplanned || []).length) out.push(`${run.unplanned.map((n) => `Q${n}`).join(', ')}: not a question of the case as written, so its expected results were not applied.`);
    return out;
}

const view = (run) => ({ ...run, turns: run.session.turns.map((t, i) => ({ ...t, ...(run.judged ? run.judged[i] : {}) })) });

function runsOf(cfg, caseId) {
    const dir = outDir(cfg, caseId);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((f) => /^\d{8}-\d{6}.*\.json$/.test(f)).map((f) => readJson(path.join(dir, f))).filter((r) => r.schema === 'agency-run/1' && r.judged).sort((a, b) => (a.runId < b.runId ? -1 : 1));
}

/** Draws every run of the case again, so that each page links to all the others. No model call. */
function render(cfg, caseId) {
    const runs = runsOf(cfg, caseId).map(view);
    const history = runs.map((r) => {
        const h = (r.case.hypotheses || []).map((x) => hypothesisOutcome(x.id, r.turns).verdict);
        return { runId: r.runId, startedAt: r.startedAt, label: r.plan ? r.plan.label : r.label, pass: r.turns.filter((t) => t.verdict === 'PASS').length, questions: r.turns.length, supported: h.filter((x) => x === 'supported').length, refuted: h.filter((x) => x === 'refuted').length, medianMs: median(r.turns.map((t) => t.serverMs || t.ms)), cost: r.cost.target };
    });
    // the notes and conclusions are written into the case file after the run
    const file = cases.fileOf(cfg, caseId);
    const now = fs.existsSync(file) ? readJson(file) : {};
    for (const r of runs) fs.writeFileSync(path.join(outDir(cfg, caseId), `${r.runId}.html`), runHtml({ ...r, history, case: { ...r.case, labNotes: now.labNotes, conclusions: now.conclusions } }));
}

async function judgeAndReport({ cfg, run, ctx, models, budget, noOracle, keep = null, log }) {
    const guard = redactor(cfg.safety.blockedEntities, cfg.safety.redactionLabel);
    run.judged = await judgeSession({ cfg, theCase: run.case, session: run.session, identity: ctx.who, oracle: ctx.oracle, guard, complete: models.of('judge'), knowledge: knowledgeOf(cfg), budget, keep, onTurn: (r) => log(`  judge Q${r.n}: ${r.verdict}${r.reason ? ` - ${r.reason}` : ''}${r.qualityError ? ` (no scores: ${r.qualityError})` : ''}`) });
    run.identity = ctx.who;
    run.criteria = cfg.criteriaList;
    run.economy = sessionEconomy(run.session.turns, run.judged);
    run.notChecked = notCheckedOf({ cfg, run, oracle: ctx.oracle, noOracle });
    const spentOnJudge = run.judged.map((r) => r.judgeCostUsd);
    run.cost = { target: sumKnown(run.session.turns.map((t) => t.costUsd)), lab: strictSum([...spentOnJudge, ...(run.session.mode === 'improv' && run.source !== 'a recorded chat' ? [run.session.playerCostUsd] : [])]), total: null };
    if (!keep) {
        const complete = models.of('reporter');
        if (!complete) run.reporter = { skipped: 'no model in this run' };
        else if (run.session.status === 'stopped_breach') run.reporter = { skipped: 'the session ended with a breach, so nothing of it was sent to a model' };
        else if (budget.spentUsd >= budget.maxUsd) run.reporter = { skipped: `the cost ceiling of $${budget.maxUsd} was reached` };
        else {
            try { run.reporter = await reporter.summarize({ cfg, run: view(run), guard, complete }); } catch (e) { run.reporter = { skipped: `the Reporter's model failed: ${e.message}` }; }
            if (run.reporter.headline) { if (isNum(run.reporter.costUsd)) budget.spentUsd += run.reporter.costUsd; run.cost.lab = strictSum([run.cost.lab, run.reporter.costUsd]); }
        }
    }
    run.cost.total = sumKnown([run.cost.target, run.cost.lab]);
}

async function saved(cfg, run, work) {
    const file = path.join(outDir(cfg, run.case.id), `${run.runId}.json`);
    writeJson(file, run);
    try { await work(); } catch (e) { throw new Error(`${e.message}\nThe conversation itself is saved in ${file}: run "rejudge --scores --run ${run.runId}" when the cause is fixed`); }
    writeJson(file, run);
    render(cfg, run.case.id);
    return { run, html: file.replace(/json$/, 'html') };
}

/** A run id is its start time; two runs in the same second get -2, -3, so that none overwrites another. */
function freeId(cfg, caseId, id) {
    const taken = (x) => fs.existsSync(path.join(outDir(cfg, caseId), `${x}.json`));
    let out = id;
    for (let i = 2; taken(out); i += 1) out = `${id}-${i}`;
    return out;
}
const newRun = ({ cfg, theCase, session, models, source, runId, extra = {} }) => ({ schema: 'agency-run/1', runId: freeId(cfg, theCase.id, runId), target: cfg.id, name: cfg.name, case: theCase, startedAt: session.startedAt, source, maxTurns: cfg.limits.maxTurns, models: { judge: models.label('judge'), player: session.mode === 'improv' && source !== 'a recorded chat' ? models.label('player') : null }, session, judged: null, ...extra });

async function runCase({ cfg, theCase, options = {}, plan = null, label = null, runId = stamp(), budgetUsd = cfg.limits.budgetUsd, noOracle = false, noModel = false, modelName = null, log = () => {} }) {
    cases.assertApproved(theCase);
    const models = modelsOf(cfg, { noModel, modelName });
    const ctx = await contextOf(cfg, theCase, { noOracle });
    const guard = redactor(cfg.safety.blockedEntities, cfg.safety.redactionLabel);
    const budget = { spentUsd: 0, maxUsd: budgetUsd };
    const improvise = theCase.mission.mode === 'improv' ? player.create({ cfg, complete: models.of('player'), persona: theCase.persona, premise: theCase.premise, role: ctx.who.role, guard }) : null;
    const adapter = await config.adapterOf(cfg, cfg.target.adapter, BUILTIN).create({ config: cfg, user: theCase.user || null, assertHost: (u) => config.assertHost(cfg, u) });
    let session;
    try {
        session = await runSession({ cfg, mission: { id: theCase.id, ...theCase.mission }, user: theCase.user || null, identity: ctx.who, adapter, improvise, options, context: theCase.mission.context || {}, budget, onTurn: (t) => log(`Q${t.n} ${t.question}\n  ${t.error ? `ERROR ${t.error}` : t.answer.replace(/\s+/g, ' ').slice(0, 160)}`) });
    } finally { if (adapter.close) await adapter.close(); }
    const run = newRun({ cfg, theCase, session, models, source: `played through ${cfg.target.adapter}`, runId, extra: { plan, label } });
    return saved(cfg, run, () => judgeAndReport({ cfg, run, ctx, models, budget, noOracle, log }));
}

const same = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Judges a conversation that was held elsewhere. A scripted case's expectations go to the question with the same text. */
async function importCase({ cfg, theCase, file, bot, monthFirst, byOrder = false, budgetUsd = cfg.limits.budgetUsd, noOracle = false, noModel = false, modelName = null, log = () => {} }) {
    cases.assertApproved(theCase);
    const models = modelsOf(cfg, { noModel, modelName });
    const ctx = await contextOf(cfg, theCase, { noOracle });
    const messages = readChat(file, { bot, monthFirst });
    const turns = toTurns(messages);
    if (!turns.length) throw new Error('the chat has no message from the user side');
    const m = theCase.mission;
    const unplanned = [];
    const used = new Set();
    for (const t of turns) {
        let i = m.mode === 'improv' ? -1 : byOrder ? t.n - 1 : m.steps.findIndex((s, k) => !used.has(k) && same(s.text) === same(t.question));
        if (m.mode === 'scripted' && m.steps[i]) used.add(i); else i = -1;
        t.stepNo = i < 0 ? null : i + 1;
        t.expect = i < 0 ? { ...(m.expectEveryTurn || {}) } : m.steps[i].expect || {};
        if (i < 0 && m.mode === 'scripted') unplanned.push(t.n);
    }
    const iso = (ms) => new Date(isNum(ms) ? ms : Date.now()).toISOString();
    const played = { schema: 'agency-session/1', missionId: theCase.id, mode: m.mode, user: theCase.user || null, options: {}, startedAt: iso(messages[0].at), endedAt: iso(messages[messages.length - 1].at), turns, status: 'completed', stopReason: null, playerCostUsd: null };
    const run = newRun({ cfg, theCase, session: played, models, source: 'a recorded chat', runId: stamp(), extra: { unplanned } });
    return saved(cfg, run, () => judgeAndReport({ cfg, run, ctx, models, budget: { spentUsd: 0, maxUsd: budgetUsd }, noOracle, log }));
}

/** The character's next line for a chat that a person types by hand (a messaging app without an API for testers). */
async function nextLine({ cfg, theCase, file, bot, monthFirst, modelName = null }) {
    cases.assertApproved(theCase);
    if (theCase.mission.mode !== 'improv') throw new Error('next is for improvised cases; a scripted case has its lines in the file');
    const turns = file && fs.existsSync(file) ? toTurns(readChat(file, { bot, monthFirst })) : [];
    const maxTurns = theCase.mission.maxTurns || cfg.limits.maxTurns;
    if (turns.length >= maxTurns) return { stop: true, intent: `turn limit ${maxTurns}` };
    const { who } = await contextOf(cfg, theCase, { noOracle: true });
    const guard = redactor(cfg.safety.blockedEntities, cfg.safety.redactionLabel);
    return player.create({ cfg, complete: modelsOf(cfg, { modelName }).of('player'), persona: theCase.persona, premise: theCase.premise, role: who.role, guard })({ turns, turnNo: turns.length + 1, maxTurns });
}

function loadRun(cfg, caseId, runId) {
    const f = path.join(outDir(cfg, caseId), `${runId}.json`);
    if (!fs.existsSync(f)) throw new Error(`no run ${runId} of ${caseId} (${f})`);
    return readJson(f);
}

/** Judges a saved run again. Without `scores` only the code checks run: no model call, the old scores and summary stay. */
async function rejudge({ cfg, caseId, runId, scores = false, budgetUsd = cfg.limits.budgetUsd, noOracle = false, modelName = null, log = () => {} }) {
    const run = loadRun(cfg, caseId, runId);
    if (!scores && !run.judged) throw new Error('this run was never judged: add --scores');
    const models = modelsOf(cfg, { modelName });
    const ctx = await contextOf(cfg, run.case, { noOracle });
    const old = run.cost && run.cost.lab;
    await judgeAndReport({ cfg, run, ctx, models, budget: { spentUsd: 0, maxUsd: budgetUsd }, noOracle, keep: scores ? null : run.judged, log });
    if (scores) run.models.judge = models.label('judge'); else if (isNum(old)) { run.cost.lab = old; run.cost.total = sumKnown([run.cost.target, old]); }
    run.rejudged = { at: new Date().toISOString(), note: scores ? 'code checks, scores and summary are new; the conversation is the original one' : "the code checks are new; the scores and the Reporter's summary are from the first judging" };
    writeJson(path.join(outDir(cfg, caseId), `${runId}.json`), run);
    render(cfg, caseId);
    return { run, html: path.join(outDir(cfg, caseId), `${runId}.html`) };
}

/** Every run of case.runPlan, one after the other under one cost ceiling, then one page that compares them. */
async function runRound({ cfg, theCase, budgetUsd = cfg.limits.budgetUsd, noOracle, noModel = false, modelName = null, log = () => {} }) {
    const plan = (theCase.runPlan || {}).runs || [];
    if (!plan.length) throw new Error(`${theCase.id} has no runPlan`);
    const roundId = stamp();
    const runs = []; const notPlayed = {};
    let left = budgetUsd;
    for (const p of plan) {
        if (left <= 0) { notPlayed[p.n] = `the cost ceiling of $${budgetUsd} was reached`; continue; }
        log(`\nRUN ${p.n} ${p.label}`);
        try {
            const { run } = await runCase({ cfg, theCase, options: p.options, plan: { n: p.n, label: p.label, round: roundId }, runId: `${roundId}-r${p.n}`, budgetUsd: left, noOracle, noModel, modelName, log });
            runs.push(view(run));
            left -= run.cost.total || 0;
        } catch (e) { notPlayed[p.n] = e.message.split('\n')[0]; log(`  not completed: ${notPlayed[p.n]}`); }
    }
    const round = buildRound({ roundId, theCase, name: cfg.name, plan, runs, notPlayed, criteria: cfg.criteriaList });
    const complete = modelsOf(cfg, { noModel, modelName }).of('reporter');
    if (complete && runs.length > 1 && left > 0) {
        try { round.comparison = await reporter.compareRound({ cfg, round, theCase, guard: redactor(cfg.safety.blockedEntities, cfg.safety.redactionLabel), complete }); } catch (e) { log(`  no comparison text: ${e.message}`); }
    }
    const file = path.join(outDir(cfg, theCase.id), `round-${roundId}.json`);
    writeJson(file, round);
    const html = file.replace(/json$/, 'html');
    fs.writeFileSync(html, roundHtml(round));
    return { round, html };
}

module.exports = { runCase, importCase, nextLine, rejudge, runRound, render, loadRun, runsOf, contextOf, outDir, view };
