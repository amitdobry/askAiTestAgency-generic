/** Small helpers shared by every agent. No dependencies outside Node. */
const fs = require('fs');
const path = require('path');

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => ESC[c]);
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${JSON.stringify(o, null, 2)}\n`); };
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const mean = (a) => { const v = a.filter(isNum); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const median = (a) => { const v = a.filter(isNum).sort((x, y) => x - y); if (!v.length) return null; const m = Math.floor(v.length / 2); return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
/** Sum of the known values; null when none is known - an unknown cost is never shown as 0. */
const sumKnown = (a) => { const v = a.filter(isNum); return v.length ? v.reduce((s, x) => s + x, 0) : null; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/**
 * The JSON object in a model's reply. Models wrap it in fences or prose; in Hebrew they also leave the quote of an
 * abbreviation unescaped between two letters, which is never JSON syntax, so it is escaped and read again.
 */
function parseJson(text) {
    const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    const attempt = (s) => {
        const a = s.indexOf('{'); const b = s.lastIndexOf('}');
        for (const x of [s, a >= 0 && b > a ? s.slice(a, b + 1) : null]) {
            if (x === null) continue;
            try { const o = JSON.parse(x); if (o && typeof o === 'object') return o; } catch (_) { /* next */ }
        }
        return null;
    };
    return attempt(t) || attempt(t.replace(/([\u05D0-\u05EA])"(?=[\u05D0-\u05EA])/g, '$1\\"'));
}

/** Replaces every blocked name, alias and id by a label; `mentions` says whether one is still there. */
function redactor(entities = [], label = '[blocked]') {
    const words = [...new Set((entities || []).flatMap((e) => (typeof e === 'string' ? [e] : [e.name, ...(e.aliases || []), ...(e.ids || [])])).filter((w) => w && String(w).trim().length >= 2).map((w) => String(w).trim()))]
        .sort((a, b) => b.length - a.length);
    const src = words.map((w) => reEsc(w).replace(/\s+/g, '\\s+')).join('|');
    const re = () => new RegExp(src, 'giu');
    return {
        label, words,
        redact: (t) => (words.length ? String(t ?? '').replace(re(), label) : String(t ?? '')),
        mentions: (t) => words.length > 0 && re().test(String(t ?? '')),
    };
}

/** Numbers written in a text, as numbers: "1,457" and "1457" -> 1457. Dates and codes ("PL-101") are left out. */
function numbersIn(text, words = {}) {
    const s = String(text || '').replace(/\b\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\b/g, ' ');
    const out = (s.match(/(?<![A-Za-z]-?|\d)\d+(?:,\d{3})*(?:\.\d+)?/g) || []).map((x) => Number(x.replace(/,/g, '')));
    const low = s.toLowerCase();
    for (const [w, n] of Object.entries(words)) if (new RegExp(`(?<![\\p{L}\\p{N}])${reEsc(w)}(?![\\p{L}\\p{N}])`, 'u').test(low)) out.push(n);
    return out;
}

module.exports = { esc, readJson, writeJson, isNum, mean, median, sumKnown, sleep, reEsc, stamp, parseJson, redactor, numbersIn };
