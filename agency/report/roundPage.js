/**
 * A round: the same questions played once per configuration (case.runPlan.runs), read as ONE test.
 * buildRound() is facts only, by code; roundHtml() is the page, with the Reporter's comparison when there is one.
 */
const { esc, mean, median, sumKnown, isNum } = require('../lib/util');
const { page, hypothesisOutcome, pill, list, secs, usd, label } = require('./runPage');

const f1 = (x) => (isNum(x) ? x.toFixed(1) : '-');
const cls = (x) => (!isNum(x) ? '' : x >= 4 ? 'good' : x >= 3 ? 'warn' : 'bad');
const scoresOf = (t) => Object.fromEntries(Object.entries((t.quality && t.quality.scores) || {}).map(([k, v]) => [k, v.score]));

function buildRound({ roundId, theCase, name, plan, runs, notPlayed = {}, criteria }) {
    const of = (p) => runs.find((r) => r.plan && r.plan.n === p.n) || null;
    const rows = plan.map((p) => {
        const r = of(p);
        const base = { n: p.n, label: p.label, options: p.options || {} };
        if (!r) return { ...base, missing: notPlayed[p.n] || 'not played' };
        const T = r.turns;
        return {
            ...base, runId: r.runId, status: r.session.status, stopReason: r.session.stopReason, questions: theCase.mission.steps.length, pass: T.filter((t) => t.verdict === 'PASS').length,
            correctness: mean(T.map((t) => t.measured.correctness.score)), scores: Object.fromEntries(criteria.map(([k]) => [k, mean(T.map((t) => scoresOf(t)[k]))])),
            medianMs: median(T.filter((t) => !t.error).map((t) => t.serverMs || t.ms)), costTarget: r.cost.target, costLab: r.cost.lab,
        };
    });
    const questions = theCase.mission.steps.map((s, i) => ({
        n: i + 1, text: s.text,
        cells: plan.map((p) => {
            const t = of(p) && of(p).turns[i];
            return t ? { verdict: t.verdict, correctness: t.measured.correctness.score, average: mean(Object.values(scoresOf(t))), failed: t.findings.filter((f) => f.ok === false).map((f) => f.check), ms: t.serverMs || t.ms, answer: t.answer || '', error: t.error || null } : null;
        }),
    }));
    const hypotheses = (theCase.hypotheses || []).map((h) => ({ ...h, perRun: plan.map((p) => (of(p) ? hypothesisOutcome(h.id, of(p).turns).verdict : null)) }));
    return { schema: 'agency-round/1', roundId, caseId: theCase.id, title: theCase.title, name, criteria, rows, questions, hypotheses, cost: { target: sumKnown(rows.map((r) => r.costTarget)), lab: sumKnown(rows.map((r) => r.costLab)) } };
}

function roundHtml(R) {
    const cmp = R.comparison;
    const heads = R.rows.map((r) => `<th>${esc(r.label)}</th>`).join('');
    const open = R.rows.filter((r) => r.missing || r.status !== 'completed').map((r) => `${r.label}: ${r.missing || r.stopReason}`);
    return page(`${R.caseId} · round ${R.roundId}`, `
<header style="display:grid;gap:6px"><div class="eyebrow">Assistant test · ${esc(R.name)} · ${esc(R.caseId)} · one round, ${R.rows.length} runs</div><h1 dir="auto">${esc(R.title)}</h1>
<div class="muted">round ${esc(R.roundId)} · cost: assistant ${usd(R.cost.target)}, test ${usd(R.cost.lab)}</div>
<div class="callout ${open.length ? 'bad' : 'good'}">${open.length ? `not completed: ${esc(open.join(' · '))}` : `all ${R.rows.length} runs completed`}</div></header>
<section><h2>The runs side by side</h2><div class="tablewrap"><table><thead><tr><th>Run</th><th>PASS</th><th>correctness</th>${R.criteria.map(([k]) => `<th>${esc(label(k))}</th>`).join('')}<th>Median time</th><th>Assistant's cost</th></tr></thead><tbody>
${R.rows.map((r) => (r.missing ? `<tr><td><b>${esc(r.n)}. ${esc(r.label)}</b></td><td colspan="${R.criteria.length + 4}">${pill('not played', 'fail')} ${esc(r.missing)}</td></tr>` : `<tr><td><b>${esc(r.n)}. ${esc(r.label)}</b><div class="muted small">${esc(JSON.stringify(r.options))}</div><a class="small" href="${esc(r.runId)}.html">its report</a></td><td>${r.pass} of ${r.questions}</td><td class="${cls(r.correctness)}">${f1(r.correctness)}</td>${R.criteria.map(([k]) => `<td class="${cls(r.scores[k])}">${f1(r.scores[k])}</td>`).join('')}<td>${secs(r.medianMs)}</td><td>${usd(r.costTarget)}</td></tr>`)).join('\n')}
</tbody></table></div></section>
${cmp ? `<section><div class="eyebrow">Agent 4</div><h2>Reporter · the comparison</h2><div class="card"><div class="callout ${cmp.tone === 'bad' ? 'bad' : cmp.tone === 'good' ? 'good' : 'warn'}" dir="auto"><b>${esc(cmp.headline)}</b></div>
<div class="grid2"><div><h3>Differences between the configurations</h3>${list([].concat(cmp.differences || []))}</div><div><h3>Quality, time and price</h3>${list([].concat(cmp.price || []))}</div></div>
<div><h3>Recommendation</h3>${list([].concat(cmp.recommendation || []))}</div><div><h3>Next round</h3>${list([].concat(cmp.next || []))}</div></div></section>` : ''}
<section><h2>Every question in every run</h2><div class="tablewrap"><table><thead><tr><th>Question</th>${heads}</tr></thead><tbody>
${R.questions.map((q) => `<tr><td dir="auto"><b>Q${q.n}</b> ${esc(q.text)}</td>${q.cells.map((c) => (c ? `<td>${pill(c.verdict)}<div class="small">average <b class="${cls(c.average)}">${f1(c.average)}</b> · correctness ${f1(c.correctness)} · ${secs(c.ms)}</div>${c.failed.length ? `<div class="small bad">${esc(c.failed.join(', '))}</div>` : ''}<details><summary class="small">answer</summary><div class="ans" dir="auto">${esc(c.error ? `failed: ${c.error}` : c.answer)}</div></details></td>` : '<td class="muted">not played</td>')).join('')}</tr>`).join('\n')}
</tbody></table></div></section>
${R.hypotheses.length ? `<section><h2>Hypotheses</h2><div class="tablewrap"><table><thead><tr><th>Hypothesis</th>${heads}</tr></thead><tbody>
${R.hypotheses.map((h) => `<tr><td dir="auto"><b>${esc(h.id)}</b> ${esc(h.text)}</td>${h.perRun.map((v) => `<td>${v ? pill(v) : '-'}</td>`).join('')}</tr>`).join('')}
</tbody></table></div></section>` : ''}`);
}

module.exports = { buildRound, roundHtml };
