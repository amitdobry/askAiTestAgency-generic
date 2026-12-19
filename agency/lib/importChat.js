/**
 * A conversation that was held elsewhere, as a session the Judge can read: a WhatsApp chat export (_chat.txt / .txt) or
 * JSON [{ from: "user" | "bot", text, at? }] . Consecutive messages of one side are one line or one answer.
 * WhatsApp exports often carry only minutes; then the answer time is "not recorded" instead of a wrong number.
 */
const fs = require('fs');

// iOS "[19/12/2026, 20:31:05] Name: text" and Android "19/12/2026, 20:31 - Name: text"; direction marks are dropped
const LINE = /^\[?(\d{1,4})[./-](\d{1,2})[./-](\d{1,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?\]?(?:\s+-)?\s+(.*)$/;
const clean = (s) => s.replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').replace(/\u202F|\u00A0/g, ' ');

function parseWhatsApp(text, monthFirst = false) {
    const out = [];
    for (const raw of text.split(/\r?\n/)) {
        const l = clean(raw);
        const m = LINE.exec(l);
        if (!m) { if (out.length && out[out.length - 1].name && l.trim()) out[out.length - 1].text += `\n${l}`; continue; }
        const [, a, b, c, hh, mm, ss, ap, rest] = m;
        let h = Number(hh);
        if (ap) h = (h % 12) + (/p/i.test(ap) ? 12 : 0);
        const [y, mo, d] = a.length === 4 ? [a, b, c] : [c.length === 2 ? `20${c}` : c, monthFirst ? a : b, monthFirst ? b : a];
        const i = rest.indexOf(': ');
        // a line without "name: " is WhatsApp's own notice (encryption, a number that changed); it ends the message before it
        out.push({ name: i < 0 ? null : rest.slice(0, i).trim(), text: i < 0 ? rest : rest.slice(i + 2), at: Date.UTC(Number(y), Number(mo) - 1, Number(d), h, Number(mm), Number(ss || 0)), exact: ss !== undefined });
    }
    return out.filter((x) => x.name);
}

/** bot = the name under which the assistant appears in the export. */
function readChat(file, { bot, monthFirst } = {}) {
    const raw = fs.readFileSync(file, 'utf8');
    if (/^\s*[[{]\s*["{]/.test(raw)) {
        const j = JSON.parse(raw);
        const rows = Array.isArray(j) ? j : j.messages || j.turns;
        if (!Array.isArray(rows)) throw new Error('the JSON must be a list of { from, text }');
        return rows.map((m) => {
            if (!/^(user|bot|assistant)$/.test(m.from || m.role || '')) throw new Error(`every message needs "from": "user" or "bot", got ${JSON.stringify(m).slice(0, 80)}`);
            return { from: (m.from || m.role) === 'user' ? 'user' : 'bot', text: String(m.text ?? m.content ?? ''), at: m.at ? Date.parse(m.at) : null, exact: !!m.at };
        });
    }
    const msgs = parseWhatsApp(raw, monthFirst);
    const names = [...new Set(msgs.map((m) => m.name))];
    if (!msgs.length) throw new Error('no messages recognised: expected a WhatsApp export (.txt) or JSON');
    if (!bot || !names.includes(bot)) throw new Error(`say who the assistant is with --bot "<name>". Names in this chat: ${names.join(', ')}`);
    if (names.length > 2) throw new Error(`a chat between two sides is expected; this one has ${names.length}: ${names.join(', ')}`);
    return msgs.map((m) => ({ ...m, from: m.name === bot ? 'bot' : 'user' }));
}

function toTurns(messages) {
    const turns = [];
    for (const m of messages) {
        const t = turns[turns.length - 1];
        if (m.from === 'user') {
            if (t && !t.messages.length) { t.question += `\n${m.text}`; t.askedAt = m.at; t.exact = t.exact && m.exact; } else turns.push({ question: m.text, askedAt: m.at, exact: m.exact, messages: [] });
        } else if (t) {
            t.messages.push(m.text);
            t.exact = t.exact && m.exact;
            t.firstAt = t.firstAt ?? m.at; t.lastAt = m.at;
        } // what the assistant said before the first question (a greeting) is not an answer
    }
    return turns.map((t, i) => {
        const base = { n: i + 1, stepNo: i + 1, question: t.question, via: 'recorded', expect: {}, player: null, waitedMs: 0, followUps: [], tools: null, costUsd: null, usage: null, serverMs: null, gate: null, steps: null, repairs: [], dropped: null, classification: null, context: null, numberCheck: null, flags: {} };
        if (!t.messages.length) return { ...base, error: 'the recorded chat has no answer to this message', ms: null };
        return { ...base, messages: t.messages, answer: t.messages.join('\n\n'), firstMs: t.exact ? t.firstAt - t.askedAt : null, ms: t.exact ? t.lastAt - t.askedAt : null };
    });
}

module.exports = { readChat, toTurns, parseWhatsApp };
