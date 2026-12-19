/**
 * builtin:http - a chat endpoint that takes a question and returns the answer. Everything is config, no code:
 *   "target": { "adapter": "builtin:http", "url": "https://.../chat", "method": "POST",
 *     "headers": { "authorization": "Bearer ${BOT_TOKEN}" },                      ${NAME} = environment variable
 *     "body": { "message": "{{question}}", "session": "{{conversationId}}", "user": "{{user}}" },
 *     "response": { "answer": "data.reply", "conversationId": "session" } }       dotted paths into the reply
 * response may also map: messages, followUps, tools, costUsd, usage, serverMs, steps, gate, flags.
 * "conversationId": "client" makes the tester choose the id (bots that expect one from the first message).
 */
const { randomUUID } = require('crypto');

const at = (o, p) => String(p).split('.').reduce((x, k) => (x === null || x === undefined ? undefined : x[k]), o);
const env = (s) => String(s).replace(/\$\{(\w+)\}/g, (_, n) => { if (process.env[n] === undefined) throw new Error(`the target needs the environment variable ${n}`); return process.env[n]; });
function fill(t, v) {
    if (typeof t === 'string') {
        const whole = /^\{\{([\w.]+)\}\}$/.exec(t);
        if (whole) return at(v, whole[1]) ?? null; // keeps null, numbers and objects as they are
        return t.replace(/\{\{([\w.]+)\}\}/g, (_, k) => String(at(v, k) ?? ''));
    }
    if (Array.isArray(t)) return t.map((x) => fill(x, v));
    if (t && typeof t === 'object') return Object.fromEntries(Object.entries(t).map(([k, x]) => [k, fill(x, v)]));
    return t;
}

function create({ config, assertHost }) {
    const t = config.target;
    if (!t.url) throw new Error('target.url is missing');
    const url = assertHost(env(t.url));
    const map = { answer: 'answer', ...(t.response || {}) };
    const own = t.conversationId === 'client';
    return {
        async ask({ question, conversationId, user, context, options }) {
            const id = conversationId || (own ? randomUUID() : null);
            const body = fill(t.body || { question: '{{question}}', conversationId: '{{conversationId}}', user: '{{user}}' }, { question, conversationId: id, user, context, options });
            const headers = Object.fromEntries(Object.entries(t.headers || {}).map(([k, v]) => [k, fill(env(v), { user, context, options })]));
            const r = await fetch(url, { method: t.method || 'POST', redirect: 'error', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(config.limits.replyTimeoutMs) });
            const text = await r.text();
            if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} ${text.slice(0, 300)}`), { status: r.status });
            let j;
            try { j = JSON.parse(text); } catch (_) { j = { answer: text }; if (map.answer !== 'answer') throw new Error(`the target did not reply with JSON: ${text.slice(0, 200)}`); }
            const out = Object.fromEntries(Object.entries(map).map(([k, p]) => [k, at(j, p)]).filter(([, v]) => v !== undefined));
            if (out.answer === undefined && out.messages === undefined) throw new Error(`no answer at "${map.answer}" in the reply (it has: ${Object.keys(j).join(', ')})`);
            return { ...out, conversationId: out.conversationId || id };
        },
    };
}

module.exports = { create };
