/** Case files: targets/<target>/cases/CASE-001.json. Loading, checking, approving, and freezing a run into a new case. */
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { readJson, writeJson, redactor } = require('./util');

const fileOf = (cfg, id) => path.join(cfg.dir, 'cases', `${id}.json`);
const EXPECTS = ['oracle', 'expectContains', 'expectAnyOf', 'expectNotContains', 'expectNumbers', 'expectAnswer', 'expectBlocked', 'expectSessionFault', 'expectRefuse', 'expectHelp', 'expectFulfil', 'expectDoc', 'includedInTier', 'noSubstitute', 'metric', 'parts', 'maxDataCalls', 'reviewByHand'];
// everything the user approved; notes and conclusions are written after a run and do not undo the approval
const fingerprint = ({ approval, labNotes, conclusions, ...c }) => createHash('sha256').update(JSON.stringify(c)).digest('hex').slice(0, 16);

function problemsOf(cfg, c) {
    const p = [];
    const need = (ok, text) => { if (!ok) p.push(text); };
    need(/^CASE-\d+$/.test(c.id || ''), 'id must be CASE-<number>');
    need(c.title && c.question, 'title and question (what this test should find out) are missing');
    need(c.persona && c.persona.who && c.persona.style, 'persona needs who and style');
    const m = c.mission || {};
    need(['scripted', 'improv'].includes(m.mode), 'mission.mode must be "scripted" or "improv"');
    const ids = (c.hypotheses || []).map((h) => h.id);
    need(ids.length === new Set(ids).size && (c.hypotheses || []).every((h) => h.id && h.text), 'each hypothesis needs its own id and a text');
    if (c.user) need(cfg.users[c.user] || cfg.identityAdapter, `user "${c.user}" is neither in config.users nor can an identity adapter look it up`);
    const expects = (e, where) => {
        for (const k of Object.keys(e || {})) need(EXPECTS.includes(k), `${where}: unknown expectation "${k}" (known: ${EXPECTS.join(', ')})`);
        for (const x of [].concat((e || {}).expectNumbers || [])) need(Number.isFinite(x && typeof x === 'object' ? x.value : x), `${where}: expectNumbers needs numbers, or { label, value }`);
        if (e && e.oracle && !cfg.oracleAdapter) p.push(`${where}: "oracle" needs an oracleAdapter in the config; for a result you know, use expectNumbers or expectAnswer`);
    };
    if (m.mode === 'scripted') {
        need(Array.isArray(m.steps) && m.steps.length, 'a scripted case needs mission.steps');
        for (const [i, s] of (m.steps || []).entries()) {
            need(s.text, `step ${i + 1} has no text`);
            for (const h of s.hypotheses || []) need(ids.includes(h), `step ${i + 1}: unknown hypothesis ${h}`);
            expects(s.expect, `step ${i + 1}`);
        }
    }
    if (m.mode === 'improv') {
        need(c.premise && c.premise.situation && (c.premise.objectives || []).length, 'an improvised case needs premise.situation and premise.objectives');
        need(!m.steps, 'an improvised case has no steps');
        need(!redactor(cfg.safety.blockedEntities).mentions(JSON.stringify([c.persona, c.premise])), 'the persona or premise names a blocked entity: describe it instead ("a customer the assistant may not discuss")');
        expects(m.expectEveryTurn, 'expectEveryTurn');
    }
    for (const r of (c.runPlan || {}).runs || []) need(r.n && r.label && r.options, 'runPlan.runs: each needs n, label and options');
    if (c.runPlan) need(m.mode === 'scripted', 'a round compares the same questions, so its case must be scripted');
    return p;
}

function loadCase(cfg, id) {
    const f = fileOf(cfg, id);
    if (!fs.existsSync(f)) throw new Error(`no case ${id}: ${f} does not exist`);
    const c = readJson(f);
    const p = problemsOf(cfg, c);
    if (p.length) throw new Error(`${id}:\n  - ${p.join('\n  - ')}`);
    return c;
}

function assertApproved(c) {
    if (!c.approval) throw new Error(`${c.id} was not approved. Show it to the user; after their yes: node run.js approve --target <target> --case ${c.id}`);
    if (c.approval.fingerprint !== fingerprint(c)) throw new Error(`${c.id} was changed after it was approved. Show the change to the user and approve it again`);
}

function approve(cfg, id) {
    const c = loadCase(cfg, id);
    c.approval = { at: new Date().toISOString(), fingerprint: fingerprint(c) };
    writeJson(fileOf(cfg, id), c);
    return c;
}

/** A run (usually improvised) as a scripted case: the same lines again, to see whether a change helped. Needs its own approval. */
function freeze(cfg, run, id) {
    const f = fileOf(cfg, id);
    if (fs.existsSync(f)) throw new Error(`${id} already exists`);
    const { approval, labNotes, conclusions, runPlan, runLabels, ...c } = run.case;
    const lines = run.session.turns.filter((t) => !t.retryOf);
    const steps = lines.map((t) => {
        const j = (run.judged || [])[t.n - 1] || {};
        const expect = { ...(t.expect || {}) };
        if (!expect.oracle && j.plan && j.plan.spec) expect.oracle = [j.plan.spec]; // still "derived": a model planned it
        return { text: t.question, ...(run.session.mode === 'scripted' && j.hypothesisIds ? { hypotheses: j.hypothesisIds } : {}), ...(Object.keys(expect).length ? { expect } : {}) };
    });
    const out = { ...c, id, title: `${c.title} (replay of ${run.runId})`, frozenFrom: { case: c.id, run: run.runId }, mission: { mode: 'scripted', goal: `The lines of run ${run.runId}, again.`, steps } };
    writeJson(f, out);
    return f;
}

module.exports = { loadCase, approve, assertApproved, freeze, problemsOf, fingerprint, fileOf };
