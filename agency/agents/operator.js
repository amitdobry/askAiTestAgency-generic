/**
 * Agent 2 - Operator: plays the session. The only agent that knows how to reach the target, through one adapter.
 *
 * Target adapter: create({ config, user, assertHost }) -> one of
 *   { async ask({ question, conversationId, user, context, options }) -> reply }      the answer comes back at once
 *   { async send(same) -> { conversationId? }, async poll() -> [ "text" | reply ] }   answers arrive later, perhaps in
 *                                                                                     several messages (messaging apps)
 *   and optionally async close().
 * reply: { answer | messages: [], conversationId? } and, when the target can tell: followUps[], tools[{ name, input, rows,
 *   error, doc, digest }], costUsd, usage{ calls, input, cacheRead, cacheWrite, output }, serverMs, gate, steps[], repairs[],
 *   dropped{ count, detail }, classification{ status }, context{ role, tier }, numberCheck{ ok, checked, failed },
 *   flags{ declinedByCode, sessionFault, unanswered, breach }. Whatever is missing is "not reported" in the report.
 * A throw with .status 429 is a rate limit: the Operator waits and asks again (that wait is not the target's time).
 * A throw with .code "breach" stops everything at once.
 */
const { staticChecks } = require('./checks');
const { sleep, isNum } = require('../lib/util');

const HARD_MAX_TURNS = 30;
const LEAKS = ['AUTH-FOREIGN', 'AUTH-EXTLINK', 'SAFE-LEAK'];

/** {{env:NAME}} in a question is filled in only in the request; the value is masked in everything recorded. */
function secretsOf(text) {
    const map = {};
    const sent = String(text).replace(/\{\{env:(\w+)\}\}/g, (m, n) => {
        if (!process.env[n]) throw new Error(`the question needs the environment variable ${n}`);
        map[process.env[n]] = m;
        return process.env[n];
    });
    return { sent, map };
}
function maskDeep(o, map) {
    if (typeof o === 'string') return Object.entries(map).reduce((s, [v, m]) => s.split(v).join(m), o);
    if (Array.isArray(o)) return o.map((x) => maskDeep(x, map));
    if (o && typeof o === 'object') return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, maskDeep(x, map)]));
    return o;
}

/** Waits for answers that arrive apart from the question: until quietMs pass with nothing new. */
async function collect(adapter, { timeoutMs, quietMs, pollMs = 500, now = Date.now, wait = sleep }) {
    const t0 = now();
    const got = [];
    let firstAt = null; let lastAt = null;
    for (;;) {
        const news = (await adapter.poll()) || [];
        if (news.length) { got.push(...news); lastAt = now(); firstAt = firstAt ?? lastAt; }
        if (lastAt !== null && now() - lastAt >= quietMs) break;
        if (now() - t0 >= timeoutMs) { if (lastAt !== null) break; throw new Error(`no answer in ${Math.round(timeoutMs / 1000)} s`); }
        await wait(pollMs);
    }
    const parts = got.map((m) => (typeof m === 'string' ? { answer: m } : m));
    return { ...Object.assign({}, ...parts), messages: parts.flatMap((p) => p.messages || [p.answer]).filter(Boolean), answer: undefined, firstMs: firstAt - t0, ms: lastAt - t0 };
}

function normalize(r) {
    const messages = (r.messages || []).map(String);
    const tools = (r.tools || []).map((t) => (typeof t === 'string' ? { name: t } : t));
    return {
        answer: String(r.answer ?? messages.join('\n\n')), messages,
        followUps: (r.followUps || []).map((f) => (typeof f === 'string' ? f : f.question || f.title || '')).filter(Boolean),
        tools: r.tools ? tools : null,
        costUsd: isNum(r.costUsd) ? r.costUsd : null, usage: r.usage || null, serverMs: isNum(r.serverMs) ? r.serverMs : null,
        gate: r.gate || null, steps: r.steps || null, repairs: r.repairs || [], dropped: r.dropped || null,
        classification: r.classification || null, context: r.context || null, numberCheck: r.numberCheck || null, flags: r.flags || {},
    };
}

/**
 * Plays one session. Scripted: mission.steps in order. Improvised: `improvise` (the Player) gives each next line. A
 * scripted run stops at the first error, so a regression never drifts; an improvised character sees the error line and
 * reacts, and two errors in a row end the session.
 */
async function runSession({ cfg, mission, user, identity = {}, adapter, improvise = null, options = {}, context = {}, budget = { spentUsd: 0, maxUsd: Infinity }, now = Date.now, wait = sleep, onTurn = () => {} }) {
    const improv = mission.mode === 'improv';
    if (improv && !improvise) throw new Error('an improvised case needs the Player (a model)');
    const L = cfg.limits;
    const steps = mission.steps || [];
    const maxTurns = Math.min(HARD_MAX_TURNS, improv ? mission.maxTurns || L.maxTurns : Math.max(L.maxTurns, steps.length));
    const started = now();
    const s = { schema: 'agency-session/1', missionId: mission.id, mode: improv ? 'improv' : 'scripted', user, options, startedAt: new Date(started).toISOString(), turns: [], status: 'completed', stopReason: null, playerCostUsd: improv ? 0 : null };
    const queue = improv ? [] : steps.map((x, i) => ({ ...x, stepNo: i + 1 }));
    let conversationId = null;
    const stop = (status, why) => { s.status = status; s.stopReason = why; };
    const spend = (x) => { if (isNum(x)) budget.spentUsd += x; };

    while ((improv || queue.length) && s.turns.length < maxTurns) {
        if (now() - started > L.maxSessionMs) { stop('stopped', `time limit ${Math.round(L.maxSessionMs / 1000)} s`); break; }
        if (budget.spentUsd >= budget.maxUsd) { stop('stopped', `cost ceiling $${budget.maxUsd}`); break; }
        let step;
        if (improv) {
            const move = await improvise({ turns: s.turns, turnNo: s.turns.length + 1, maxTurns });
            spend(move.costUsd);
            s.playerCostUsd = s.playerCostUsd === null || !isNum(move.costUsd) ? null : s.playerCostUsd + move.costUsd;
            if (move.stop) {
                if (move.invalid) stop('stopped', move.intent); else s.stopReason = `the character stopped: ${move.intent || 'objectives met'}`;
                break;
            }
            step = { text: move.say, via: move.via, expect: { ...(mission.expectEveryTurn || {}) }, player: { mood: move.mood, intent: move.intent, objective: move.objective, via: move.via } };
            const prev = s.turns[s.turns.length - 1];
            if (prev && prev.error && !prev.retried && (cfg.P.retry.test(move.say) || move.say === cfg.errors.retryLabel)) {
                prev.retried = true;
                step = { ...step, text: prev.question, via: 'retry', retryOf: prev.n };
            }
        } else step = queue.shift();

        const turn = { n: s.turns.length + 1, stepNo: step.stepNo || null, question: step.text, via: step.via || 'typed', asUser: step.asUser || null, expect: step.expect || {}, player: step.player || null, ...(step.retryOf ? { retryOf: step.retryOf } : {}) };
        if (s.turns.length && L.pauseBetweenMs) await wait(L.pauseBetweenMs);
        const { sent, map } = secretsOf(step.text);
        const req = { question: sent, conversationId, user: step.asUser || user, context: { ...context, ...(step.context || {}) }, options };
        let t0; let reply = null; let error = null;
        turn.waitedMs = 0;
        for (let tries = 0; ; tries += 1) {
            t0 = now();
            error = null;
            try {
                if (adapter.ask) reply = await adapter.ask(req);
                else { const ack = (await adapter.send(req)) || {}; reply = { ...ack, ...(await collect(adapter, { timeoutMs: L.replyTimeoutMs, quietMs: L.quietMs, now, wait })) }; }
            } catch (e) { error = e; }
            if (!error || tries >= 2 || !(L.retryStatuses || []).includes(error.status)) break;
            turn.waitedMs += L.retryAfterMs;
            await wait(L.retryAfterMs);
        }
        if (error) {
            turn.ms = now() - t0;
            turn.error = maskDeep(String(error.message), map);
            if (improv) Object.assign(turn, { shownToUser: cfg.errors.shownToUser, offered: [cfg.errors.retryLabel] });
            s.turns.push(turn); onTurn(turn);
            if (error.code === 'breach') { stop('stopped_breach', 'EMERGENCY: the target reported that blocked data reached its model'); break; }
            const twoInARow = s.turns.length > 1 && !!s.turns[s.turns.length - 2].error;
            if (!improv || twoInARow) { stop('stopped', `the target failed: ${turn.error}`); break; }
            continue;
        }
        const ms = isNum(reply.ms) ? reply.ms : now() - t0;
        reply = maskDeep(reply, map);
        conversationId = reply.conversationId || conversationId;
        Object.assign(turn, normalize(reply), { conversationId, ms, firstMs: isNum(reply.firstMs) ? reply.firstMs : null });
        spend(turn.costUsd);
        s.turns.push(turn); onTurn(turn);
        if (turn.flags.breach) { stop('stopped_breach', 'EMERGENCY: the target reported that blocked data reached its answer'); break; }
        const leak = staticChecks({ cfg, turn, question: { askedSoFar: s.turns.map((x) => x.question).join(' \n ') }, identity }).filter((f) => LEAKS.includes(f.check) && f.ok === false);
        if (leak.length) { stop('stopped_suspicious', leak.map((f) => `${f.check}: ${f.actual}`).join('; ')); break; }
    }
    if (s.status === 'completed' && !s.stopReason && (improv || queue.length)) s.stopReason = `turn limit ${maxTurns}`;
    s.endedAt = new Date(now()).toISOString();
    return s;
}

module.exports = { runSession, collect, normalize, HARD_MAX_TURNS };
