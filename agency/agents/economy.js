/**
 * Efficiency of a session, by code, from what the target reports per answer (usage: calls, input, cacheRead, cacheWrite,
 * output). Tokens are expected to grow in a conversation; a flag marks growth the conversation and the data do not explain:
 *   CONTEXT  tokens per model call grew more than the visible conversation explains
 *   SPIKE    more than twice the session's median, without more data
 *   LOOP     more model calls than the tools explain
 * A flag is a lead to read, never a FAIL. A target that reports no usage gets only turns and times.
 */
const { median, sumKnown } = require('../lib/util');

const CHARS_PER_TOKEN = 3;
const SLACK = 3000;
const n = (x) => Number(x || 0);

function sessionEconomy(turns, judged = []) {
    let chars = 0;
    const rows = turns.map((t) => {
        const u = t.usage;
        const tokensIn = u ? n(u.input) + n(u.cacheRead) + n(u.cacheWrite) : null;
        const r = {
            n: t.n, tokensIn, cached: u ? n(u.cacheRead) : null, tokensOut: u ? n(u.output) : null, modelCalls: u && u.calls ? u.calls : null,
            perCall: u && u.calls ? Math.round(tokensIn / u.calls) : null, toolCalls: t.tools ? t.tools.length : null,
            rows: t.tools ? t.tools.reduce((s, c) => s + n(c.rows), 0) : null, ms: t.error ? null : t.serverMs || t.ms || null, costUsd: t.costUsd ?? null, chars,
        };
        chars += String(t.question || '').length + String(t.answer || '').length;
        return r;
    });
    const m = rows.filter((r) => r.tokensIn);
    const flags = [];
    const first = m[0]; const med = median(m.map((r) => r.tokensIn)); const medRows = median(m.map((r) => n(r.rows))); const medTools = median(m.map((r) => n(r.toolCalls)));
    const num = (x) => Math.round(x).toLocaleString('en-US');
    for (const r of m) {
        if (r !== first && r.perCall && first.perCall) {
            const grew = r.perCall - first.perCall; const explained = (r.chars - first.chars) / CHARS_PER_TOKEN;
            if (grew > 2 * explained + SLACK) flags.push({ n: r.n, kind: 'CONTEXT', text: `tokens per model call grew by ${num(grew)} since Q${first.n}; the conversation explains about ${num(explained)}` });
        }
        if (r !== first && r.tokensIn > 2 * med && n(r.toolCalls) <= medTools && n(r.rows) <= medRows) flags.push({ n: r.n, kind: 'SPIKE', text: `${num(r.tokensIn)} tokens in, more than twice the session median (${num(med)}), without more data` });
        if (r.modelCalls && r.toolCalls !== null && r.modelCalls > r.toolCalls + 2) flags.push({ n: r.n, kind: 'LOOP', text: `${r.modelCalls} model calls for ${r.toolCalls} tool calls` });
    }
    const value = (i) => { const q = judged[i] && judged[i].quality; return q ? Math.max(...['businessValue', 'helpfulness'].map((k) => n(q.scores[k] && q.scores[k].score))) : 0; };
    const useful = rows.findIndex((_, i) => value(i) >= 4);
    const last = m[m.length - 1];
    return {
        rows, flags,
        summary: { turns: rows.length, firstUseful: useful < 0 ? null : rows[useful].n, tokensIn: sumKnown(rows.map((r) => r.tokensIn)), tokensOut: sumKnown(rows.map((r) => r.tokensOut)), costUsd: sumKnown(rows.map((r) => r.costUsd)), totalMs: sumKnown(rows.map((r) => r.ms)), growth: m.length > 1 ? Number((last.tokensIn / first.tokensIn).toFixed(2)) : null },
    };
}

module.exports = { sessionEconomy };
