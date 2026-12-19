/** Loads one target (targets/<name>/config.json) over config/defaults.json and compiles its phrase tables. */
const fs = require('fs');
const path = require('path');
const { readJson, reEsc } = require('./util');

const ROOT = path.join(__dirname, '..');
const plain = (x) => x && typeof x === 'object' && !Array.isArray(x);
function merge(a, b) {
    const out = { ...a };
    for (const [k, v] of Object.entries(b || {})) out[k] = plain(v) && plain(a[k]) ? merge(a[k], v) : v;
    return out;
}

const LISTS = ['refusal', 'failedAnswer', 'upgrade', 'moreExists', 'actionClaim', 'byCount', 'bySum', 'suggestionStart', 'otherUser', 'retry'];

/** Phrase packs (config/phrases/<lang>.json, or a path inside the target folder) joined into one regex per list. */
function compilePhrases(names, dir, tierWords = []) {
    const packs = names.map((n) => readJson(/\.json$/.test(n) ? path.resolve(dir, n) : path.join(ROOT, 'config', 'phrases', `${n}.json`)));
    const tw = tierWords.length ? `(?:${tierWords.map(reEsc).join('|')})` : '(?!)'; // no tiers: matches nothing
    const join = (list) => { const l = list.filter(Boolean).map((s) => `(?:${s.replace('{tierWords}', tw)})`); return l.length ? new RegExp(l.join('|'), 'iu') : /(?!)/; };
    const out = Object.fromEntries(LISTS.map((k) => [k, join(packs.flatMap((p) => p[k] || []))]));
    out.negationBefore = join(packs.map((p) => p.negationBefore));
    out.limitation = Object.fromEntries([...new Set(packs.flatMap((p) => Object.keys(p.limitation || {})))].map((k) => [k, join(packs.flatMap((p) => (p.limitation || {})[k] || []))]));
    out.numberWords = Object.assign({}, ...packs.map((p) => p.numberWords || {}));
    return out;
}

/** The criteria the Judge's model scores: name + one line, with {tone} and {language} filled in. */
function criteriaOf(cfg) {
    const base = cfg.criteria || readJson(path.join(ROOT, 'config', 'criteria.json'));
    return [...base, ...(cfg.extraCriteria || [])].map(([k, d]) => [k, String(d).replace('{tone}', cfg.tone).replace('{language}', cfg.language)]);
}

function problemsOf(cfg) {
    const p = [];
    if (!cfg.name) p.push('config.name is missing');
    if (!cfg.target || !cfg.target.adapter) p.push('config.target.adapter is missing');
    for (const c of [...(cfg.criteria || []), ...(cfg.extraCriteria || [])]) if (!Array.isArray(c) || c.length !== 2 || !/^[A-Za-z][\w-]*$/.test(c[0])) p.push(`criteria: each one is ["name", "one line"], got ${JSON.stringify(c)}`);
    for (const [k, m] of Object.entries(cfg.models || {})) {
        if (!m.provider) p.push(`models.${k}.provider is missing`);
        if (m.apiKey) p.push(`models.${k}.apiKey: never put a key in the config - name an environment variable in apiKeyEnv`);
    }
    return p;
}

function build(raw, dir, name) {
    const cfg = merge(readJson(path.join(ROOT, 'config', 'defaults.json')), raw);
    cfg.name = raw.name;
    const problems = problemsOf(cfg);
    if (problems.length) throw new Error(`config of "${name}":\n  - ${problems.join('\n  - ')}`);
    cfg.id = name;
    cfg.dir = dir;
    cfg.tierWords = [...(cfg.fulfillment.tiers || []), ...(cfg.fulfillment.upgradeWords || [])];
    cfg.P = compilePhrases([].concat(cfg.phrases), dir, cfg.tierWords);
    cfg.criteriaList = criteriaOf(cfg);
    return cfg;
}

function targetDir(name) {
    if (!name) throw new Error('say which target: --target <name> (a folder in targets/, or a path)');
    const own = path.join(ROOT, 'targets', name);
    const dir = fs.existsSync(path.join(own, 'config.json')) ? own : path.resolve(name);
    if (!fs.existsSync(path.join(dir, 'config.json'))) throw new Error(`no target "${name}": ${path.join(own, 'config.json')} does not exist`);
    return dir;
}

function load(name) {
    const dir = targetDir(name);
    return build(readJson(path.join(dir, 'config.json')), dir, path.basename(dir));
}

/** Refuses an address whose host is not in limits.allowedHosts ("*.example.com" allows subdomains). */
function assertHost(cfg, url) {
    const { hostname, protocol } = new URL(url);
    if (!/^https?:$/.test(protocol)) throw new Error(`target refused: ${protocol} is not http(s)`);
    const ok = (cfg.limits.allowedHosts || []).some((h) => (h.startsWith('*.') ? hostname.endsWith(h.slice(1)) : hostname === h));
    if (!ok) throw new Error(`target refused: host "${hostname}" is not in limits.allowedHosts - add it to the config if you mean to test it`);
    return url;
}

/** An optional adapter: a file in the target folder that exports create(). */
function adapterOf(cfg, ref, builtins = {}) {
    if (!ref) return null;
    const b = /^builtin:(.+)$/.exec(ref);
    if (b && !builtins[b[1]]) throw new Error(`unknown adapter ${ref}`);
    const mod = b ? builtins[b[1]] : require(path.resolve(cfg.dir, ref));
    if (typeof mod.create !== 'function') throw new Error(`${ref} must export create()`);
    return mod;
}

module.exports = { load, build, assertHost, adapterOf, compilePhrases, ROOT };
