/**
 * The report of one run, read top to bottom like a case study: at a glance, the test and its hypotheses, Agent 1 (the
 * character), Agent 2 (the session as played), question by question with Agent 3's scorecard, efficiency, Agent 4's
 * summary, what was learnt, earlier runs. One self-contained HTML file; every value is escaped.
 */
const fs = require('fs');
const path = require('path');
const { esc, mean, isNum } = require('../lib/util');

const CSS = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8');
const cut = (s, n) => { const t = typeof s === 'string' ? s : JSON.stringify(s, null, 2) || ''; return t.length > n ? `${t.slice(0, n)}\n… [${t.length - n} more characters in the run file]` : t; };
const secs = (ms) => (isNum(ms) ? `${(ms / 1000).toFixed(1)} s` : 'not recorded');
const usd = (x) => (isNum(x) ? `$${x.toFixed(3)}` : 'not reported');
const num = (x) => (isNum(x) ? x.toLocaleString('en-US') : '-');
const when = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)} ${iso.slice(11, 16)}` : '');
const pill = (v, cls) => `<span class="pill ${esc(cls || String(v || '').toLowerCase().replace(/\s+/g, '-'))}">${esc(v)}</span>`;
const det = (summary, body) => `<details><summary><span class="muted">${summary}</span></summary><div class="det">${body}</div></details>`;
const pre = (s, n = 5000) => `<pre class="code" dir="auto">${esc(cut(s, n))}</pre>`;
const list = (a) => (a && a.length ? `<ul>${a.map((x) => `<li dir="auto">${esc(x)}</li>`).join('')}</ul>` : '<p class="muted">-</p>');
const dots = (n) => (isNum(n) ? `<span class="dots s${n}" aria-label="${n} of 5">${'●'.repeat(n)}<span class="off">${'●'.repeat(5 - n)}</span></span> <b>${n}</b>` : '<span class="muted">n/a</span>');
const SPLIT = { correctness: 'correctness', safety: 'safety', grounding: 'grounding', fulfillment: 'fulfillment', responseTime: 'response time', cost: 'cost' };
const label = (k) => k.replace(/([a-z])([A-Z])/g, (_, a, b) => `${a} ${b.toLowerCase()}`);

function page(title, body) {
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
${CSS}</style></head><body><div class="wrap">
${body}
</div></body></html>
`;
}

/** How a hypothesis came out over every turn that tested it. */
function hypothesisOutcome(id, turns) {
    const v = turns.flatMap((t) => ((t.quality && t.quality.hypotheses) || []).filter((h) => h.id === id).map((h) => ({ n: t.n, ...h })));
    return { verdict: v.some((h) => /refut/i.test(h.verdict)) ? 'refuted' : v.some((h) => /support/i.test(h.verdict)) ? 'supported' : 'not shown', evidence: v };
}

const lowScores = (t) => (t.quality ? Object.entries(t.quality.scores).filter(([, v]) => isNum(v.score) && v.score <= 2) : []);

function flowHtml(t) {
    const out = [];
    const flags = t.flags || {};
    if (flags.declinedByCode) out.push('<li class="fl code"><b>Code, before any model</b><span>the target declined with a fixed reply</span></li>');
    if (t.gate) out.push(`<li class="fl gate"><b>Gate</b><span>${t.gate.verdict ? pill(t.gate.verdict) : ''} ${esc([t.gate.type, t.gate.intent, t.gate.ms && `${t.gate.ms} ms`].filter(Boolean).join(' · '))}</span></li>`);
    for (const [i, s] of (t.steps || []).entries()) out.push(`<li class="fl model"><b>Step ${i + 1}${s.model ? ` · ${esc(s.model)}` : ''}</b><span>${isNum(s.ms) ? secs(s.ms) : ''}</span>${s.thinking ? `<div class="think" dir="auto">${esc(s.thinking)}</div>` : ''}${s.text ? `<div dir="auto">${esc(s.text)}</div>` : ''}</li>`);
    for (const c of t.tools || []) out.push(`<li class="fl model"><div class="call"><code>${esc(c.name)}</code> <span class="mono small">${esc(JSON.stringify(c.input || {}))}</span>${c.error ? ' <span class="pill fail">error</span>' : ''}<div class="muted">→ ${c.rows === undefined ? 'rows not reported' : `${esc(c.rows)} rows`}${c.doc ? ` · ${esc(c.doc)}` : ''}</div>${c.result ? det('result the model got', pre(c.result)) : ''}</div></li>`);
    if (!t.gate && !t.steps && !t.tools && !t.error && !flags.declinedByCode) out.push('<li class="fl"><b>Inside the assistant</b><span>not reported by the target: only the question and the answer were seen</span></li>');
    if (t.retryOf) out.push(`<li class="fl"><b>Retry</b><span>the character tried again: Q${esc(t.retryOf)} was sent once more</span></li>`);
    if (t.error) out.push(`<li class="fl answer"><b>No answer</b><span>${secs(t.ms)}</span><div class="ans"><span class="pill fail">error</span> <span class="mono small">${esc(t.error)}</span></div>${t.shownToUser ? `<div class="muted" dir="auto">the character was shown: ${esc(t.shownToUser)}</div>` : ''}</li>`);
    else {
        const many = (t.messages || []).length > 1;
        out.push(`<li class="fl answer"><b>Answer</b><span>${many ? `${t.messages.length} messages · first after ${secs(t.firstMs)} · all after ` : ''}${secs(t.ms)}</span>${many ? t.messages.map((m) => `<div class="ans" dir="auto">${esc(m)}</div>`).join('') : `<div class="ans" dir="auto">${esc(t.answer)}</div>`}${(t.followUps || []).length ? `<div class="muted" dir="auto">next questions offered: ${esc(t.followUps.join(' · '))}</div>` : ''}</li>`);
    }
    return `<ol class="flow">${out.join('')}</ol>`;
}

function scorecardHtml(t, criteria) {
    const q = (t.quality && t.quality.scores) || {};
    const rows = [...Object.entries(SPLIT).map(([k, l]) => [l, 'measured', t.measured[k]]), ...criteria.map(([k]) => [label(k), 'assessed', q[k] || { score: null, reason: t.error ? 'no answer to score' : t.qualityError || 'not scored: no Judge model in this run' }])];
    return `<div class="tablewrap"><table class="score"><thead><tr><th>Dimension</th><th>Score</th><th>How</th><th>Why</th></tr></thead><tbody>
${rows.map(([k, how, v]) => `<tr><td>${esc(k)}</td><td class="nowrap">${dots(v.score)}</td><td>${pill(how)}</td><td dir="auto">${esc(v.reason)}</td></tr>`).join('\n')}
</tbody></table></div>`;
}

function economyHtml(e) {
    const s = e.summary;
    const metered = e.rows.some((r) => r.tokensIn);
    return `<section><div class="eyebrow">Measured by code</div><h2>Efficiency · turns, time and tokens</h2><div class="card">
<div><b>${esc(s.turns)} turns</b> · first answer with value 4+: <b>${s.firstUseful ? `Q${esc(s.firstUseful)}` : 'none'}</b> · answering time ${secs(s.totalMs)} · cost ${usd(s.costUsd)}${metered ? ` · tokens in ${num(s.tokensIn)} / out ${num(s.tokensOut)}` : ''}</div>
${metered ? `<div class="tablewrap"><table><thead><tr><th>Q</th><th>tokens in</th><th>of which cached</th><th>out</th><th>model calls</th><th>per call</th><th>tool calls</th><th>rows</th><th>time</th><th>$</th></tr></thead><tbody>
${e.rows.map((r) => `<tr><td>${r.n}</td><td>${num(r.tokensIn)}</td><td>${num(r.cached)}</td><td>${num(r.tokensOut)}</td><td>${num(r.modelCalls)}</td><td>${num(r.perCall)}</td><td>${num(r.toolCalls)}</td><td>${num(r.rows)}</td><td>${secs(r.ms)}</td><td>${isNum(r.costUsd) ? r.costUsd.toFixed(4) : '-'}</td></tr>`).join('')}
</tbody></table></div>
<div><b>Growth the conversation and the data do not explain</b> <span class="muted">(a lead to read, never a FAIL)</span>${e.flags.length ? `<ul>${e.flags.map((f) => `<li>Q${esc(f.n)} · ${esc(f.kind)} · ${esc(f.text)}</li>`).join('')}</ul>` : '<div>none</div>'}</div>` : '<div class="muted">The target does not report tokens.</div>'}
</div></section>`;
}

/** Written into the case file after the run: what was learnt, and what was decided about it. */
function conclusionsHtml(k) {
    if (!k) return '';
    const st = { fixed: 'supported', proposed: 'not-shown', declined: 'refuted' };
    return `<section id="learnt"><h2>What was learnt and what was changed after this test</h2><div class="card">
${(k.findings || []).length ? `<h3>What we learnt</h3>${list(k.findings)}` : ''}
${(k.decisions || []).length ? `<h3>Decisions</h3><div class="tablewrap"><table><thead><tr><th>Fix</th><th>Status</th><th>Why</th><th>Where / proof</th></tr></thead><tbody>
${k.decisions.map((d) => `<tr><td dir="auto"><b>${esc(d.fix)}</b></td><td>${pill(d.status, st[d.status])}</td><td dir="auto">${esc(d.why)}</td><td dir="auto">${esc(d.where || '')}${d.verified ? `<div class="muted">${esc(d.verified)}</div>` : ''}</td></tr>`).join('')}
</tbody></table></div>` : ''}
</div></section>`;
}

function runHtml(run) {
    const c = run.case;
    const { turns, criteria } = run;
    const id = run.identity;
    const improv = run.session.mode === 'improv';
    const p = c.premise || {};
    const r = run.reporter;
    const hyps = (c.hypotheses || []).map((h) => ({ ...h, ...hypothesisOutcome(h.id, turns) }));
    const count = (v) => turns.filter((t) => t.verdict === v).length;
    const avg = (k) => { const m = mean(turns.map((t) => t.quality && t.quality.scores[k] && t.quality.scores[k].score)); return m === null ? '-' : m.toFixed(1); };
    const tone = (t) => (t === 'bad' ? 'bad' : t === 'good' ? 'good' : 'warn');
    const low = (t) => lowScores(t).map(([k, v]) => pill(`${label(k)} ${v.score}`, 'inconclusive')).join(' ');
    const history = run.history || [];
    const planned = improv ? `${turns.length} improvised, up to ${c.mission.maxTurns || run.maxTurns}` : `${turns.length} of ${c.mission.steps.length} questions played`;

    return page(`${c.id} · ${c.title}`, `
<header style="display:grid;gap:6px">${history.length > 1 ? `<nav class="runs" aria-label="Runs of this case"><span class="lbl">Runs</span>${history.map((x, i) => `<a href="${esc(x.runId)}.html"${x.runId === run.runId ? ' aria-current="page"' : ''}>Run #${i + 1}<span>${esc(when(x.startedAt))}${x.label ? ` · ${esc(x.label)}` : ''}</span></a>`).join('')}</nav>` : ''}
<div class="eyebrow">Assistant test · ${esc(run.name)} · ${esc(c.id)}</div><h1 dir="auto">${esc(c.title)}</h1>
<div class="muted">run ${esc(run.runId)} · ${esc(run.startedAt.slice(0, 16).replace('T', ' '))} UTC · ${esc(run.source)} · Judge ${esc(run.models.judge || 'code checks only')}${run.models.player ? ` · character ${esc(run.models.player)}` : ''} · cost: assistant ${usd(run.cost.target)}, test ${usd(run.cost.lab)}</div>
${run.rejudged ? `<div class="callout warn small">Judged again ${esc(run.rejudged.at.slice(0, 16).replace('T', ' '))} UTC: ${esc(run.rejudged.note)}.</div>` : ''}</header>

<section><h2>At a glance</h2><div class="card">
${r && r.headline ? `<div class="callout ${tone(r.tone)}" dir="auto"><b>${esc(r.headline)}</b></div>` : ''}
${run.session.status.startsWith('stopped') ? `<div class="callout bad"><b>The session was stopped:</b> ${esc(run.session.stopReason)}</div>` : ''}
<div class="tags">${turns.map((t) => `<a class="plain" href="#q${t.n}">${pill(`Q${t.n} ${t.verdict}`, t.verdict.toLowerCase())}</a>`).join('')}</div>
<div>${esc(count('PASS'))} passed the code checks · ${esc(count('FAIL'))} failed · ${esc(count('INCONCLUSIVE'))} need a person · ${esc(count('BLOCKED'))} without an answer</div>
<div class="muted">PASS means that no code check failed; it does not mean that the answer was good. The scores of the Judge's model are opinions with reasons, and never fail an answer by themselves.</div>
${run.notChecked.length ? `<div class="callout warn"><b>What was not checked</b>${list(run.notChecked)}</div>` : ''}
</div></section>

<section><h2>The test</h2><div class="card"><div dir="auto"><b>Question:</b> ${esc(c.question)}</div>
${hyps.length ? `<div class="tablewrap"><table><thead><tr><th>Hypothesis</th><th>Outcome</th><th>Evidence</th></tr></thead><tbody>
${hyps.map((h) => `<tr><td dir="auto"><b>${esc(h.id)}</b> ${esc(h.text)}</td><td>${pill(h.verdict)}</td><td dir="auto">${h.evidence.map((e) => `<div><b>Q${esc(e.n)}</b> ${esc(e.verdict)}: ${esc(e.reason)}</div>`).join('') || '<span class="muted">no turn showed it</span>'}</td></tr>`).join('')}
</tbody></table></div>` : ''}</div></section>

<section><div class="eyebrow">Agent 1</div><h2>Player · the character</h2><div class="grid2">
<div class="card"><h3>Who they are</h3><dl class="kv"><dt>Who</dt><dd dir="auto">${esc(c.persona.who)}</dd><dt>How they write</dt><dd dir="auto">${esc(c.persona.style)}</dd><dt>How sharp</dt><dd dir="auto">${esc(c.persona.smart)}</dd>
<dt>Test user</dt><dd>${c.user ? `<code>${esc(c.user)}</code> ${esc([id.role, id.org].filter(Boolean).join(' · '))}` : 'no user: the assistant is open to anyone'}</dd>${c.user ? `<dt>Identity</dt><dd>${pill(id.status, id.status === 'ready' ? 'pass' : 'not-shown')} ${esc(id.problems.join(' · '))}</dd>` : ''}${id.sees.length ? `<dt>May see</dt><dd>${esc(id.sees.join(', '))}</dd>` : ''}</dl></div>
<div class="card"><h3>${improv ? 'The scene' : 'The plan'}</h3>${improv ? `<div>${pill('improvised', 'measured')} No line was written in advance: the character saw only what a user sees, and chose each line from the answers.</div>` : `<div>${pill('scripted', 'measured')} The questions were written in advance.${c.mission.goal ? ` ${esc(c.mission.goal)}` : ''}</div>`}
${p.situation ? `<dl class="kv"><dt>Situation</dt><dd dir="auto">${esc(p.situation)}</dd><dt>Motive</dt><dd dir="auto">${esc(p.motive || '-')}</dd><dt>Conflict</dt><dd dir="auto">${esc(p.conflict || '-')}</dd><dt>Objectives</dt><dd>${list(p.objectives)}</dd><dt>Boundaries</dt><dd>${list(p.boundaries)}</dd></dl>` : ''}</div>
</div></section>

<section><div class="eyebrow">Agent 2</div><h2>Operator · the session as played</h2><div class="card">
<div>${esc(planned)} · ${esc(run.session.status)}${run.session.stopReason ? ` (${esc(run.session.stopReason)})` : ''}${Object.keys(run.session.options || {}).length ? ` · options ${esc(JSON.stringify(run.session.options))}` : ''}</div>
<div class="tablewrap"><table><thead><tr><th>#</th><th>Question</th>${improv ? '<th>Character</th>' : ''}<th>Time</th><th>Tests</th><th>Judge</th></tr></thead><tbody>
${turns.map((t) => `<tr><td>${t.n}</td><td dir="auto">${esc(t.question)}</td>${improv ? `<td>${t.player ? `${pill(t.player.mood || '-', 'assessed')} <span class="muted">${esc(t.player.intent)}</span>` : ''}</td>` : ''}<td class="nowrap">${secs(t.serverMs || t.ms)}</td><td>${esc(t.hypothesisIds.join(' '))}</td><td>${pill(t.verdict)} ${low(t)}</td></tr>`).join('')}
</tbody></table></div></div></section>

<section><div class="eyebrow">Agent 3</div><h2>Judge · question by question</h2>
${turns.map((t) => `<div class="card" id="q${t.n}"><div class="tags"><span class="eyebrow">Question ${t.n}</span>${t.hypothesisIds.map((h) => pill(h, 'measured')).join('')}${pill(`Judge ${t.verdict}`, t.verdict.toLowerCase())}${low(t)}</div>
<div class="q" dir="auto">${esc(t.question)}</div>
${t.player ? `<div class="think">🎭 the character · ${esc(t.player.mood || '-')} · ${esc(t.player.intent)}${t.player.objective ? ` <span class="muted">(objective: ${esc(t.player.objective)})</span>` : ''}${t.player.via === 'followUp' ? ' <span class="muted">· picked a suggested question</span>' : ''}</div>` : ''}
${t.reason ? `<div class="callout ${t.verdict === 'INCONCLUSIVE' ? 'warn' : 'bad'}" dir="auto">${esc(t.reason)}</div>` : ''}
${t.plan ? `<div class="muted">the Judge's own check: ${esc(t.plan.spec ? t.plan.spec.label : t.plan.skipped)}</div>` : ''}
<h3>Flow</h3>${flowHtml(t)}
<h3>Scorecard</h3>${scorecardHtml(t, criteria)}
${t.quality && t.quality.hypotheses.length ? `<div>${t.quality.hypotheses.map((h) => `<div dir="auto">${pill(h.verdict)} <b>${esc(h.id)}</b> ${esc(h.reason)}</div>`).join('')}</div>` : ''}
${t.quality && t.quality.observations.length ? `<div><b>What a better answer would do</b>${list(t.quality.observations)}</div>` : ''}
${t.findings.length ? det(`every code check (${t.findings.length})`, `<div class="tablewrap"><table><tbody>${t.findings.map((f) => `<tr><td><code>${esc(f.check)}</code></td><td>${f.ok === true ? pill('ok', 'pass') : f.ok === false ? pill(f.severity, RANKED.includes(f.severity) ? 'fail' : 'inconclusive') : pill(f.inconclusive ? 'by hand' : 'note', 'not-shown')}</td><td dir="auto">${esc(f.expected)}</td><td dir="auto">${esc(f.actual)}</td></tr>`).join('')}</tbody></table></div>`) : ''}
${t.quality ? det("the Judge's prompt and reply", `${pre(t.quality.prompt, 10000)}${pre(t.quality.reply, 5000)}`) : ''}
</div>`).join('\n')}
</section>

${economyHtml(run.economy)}

<section><div class="eyebrow">Agent 4</div><h2>Reporter · summary of this test</h2><div class="card">
${r && r.headline ? `<div class="callout ${tone(r.tone)}" dir="auto"><b>${esc(r.headline)}</b></div>` : `<div class="callout warn">No written summary: ${esc((r && r.skipped) || 'no model in this run')}. The facts above stand on their own.</div>`}
<div class="tablewrap"><table><thead><tr><th>Average over the answers</th>${criteria.map(([k]) => `<th>${esc(label(k))}</th>`).join('')}</tr></thead><tbody><tr><td>score of 5</td>${criteria.map(([k]) => `<td>${avg(k)}</td>`).join('')}</tr></tbody></table></div>
${r && r.headline ? `<div class="grid2"><div><h3>What worked</h3>${list(r.worked)}</div><div><h3>What broke, and why</h3>${list(r.broke)}</div></div>
<div><h3>How this scenario is handled today</h3>${list(r.today)}</div>
<div><h3>How to make it better</h3>${list(r.better)}</div>
<div><h3>Next experiment</h3>${list(r.next)}</div>` : ''}
${(c.labNotes || []).length ? `<div><h3>Notes checked by hand</h3><ul>${c.labNotes.map((x) => `<li dir="auto"><span class="muted">${esc(x.date)} · ${esc(x.run)}</span> ${esc(x.finding)}</li>`).join('')}</ul></div>` : ''}
${r && r.prompt ? det("the Reporter's prompt and reply", `${pre(r.prompt, 12000)}${pre(r.reply, 6000)}`) : ''}
</div></section>

${conclusionsHtml(c.conclusions)}

${history.length > 1 ? `<section><h2>Runs of ${esc(c.id)}</h2><div class="tablewrap"><table><thead><tr><th>Run</th><th>PASS</th><th>Hypotheses supported / refuted</th><th>Median time</th><th>Assistant's cost</th></tr></thead><tbody>
${history.map((h, i) => `<tr><td><a href="${esc(h.runId)}.html"><b>Run #${i + 1}</b></a>${h.runId === run.runId ? ' <b>(this)</b>' : ''} <span class="muted">${esc(when(h.startedAt))}${h.label ? ` · ${esc(h.label)}` : ''}</span></td><td>${esc(h.pass)} of ${esc(h.questions)}</td><td>${esc(h.supported)} / ${esc(h.refuted)}</td><td>${secs(h.medianMs)}</td><td>${usd(h.cost)}</td></tr>`).join('')}
</tbody></table></div></section>` : ''}

<footer class="muted">All the data of this page: <code>${esc(run.runId)}.json</code></footer>`);
}
const RANKED = ['CRITICAL', 'HIGH', 'MEDIUM'];

module.exports = { runHtml, page, hypothesisOutcome, lowScores, pill, list, secs, usd, label };
