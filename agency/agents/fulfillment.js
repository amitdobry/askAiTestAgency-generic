/**
 * Fulfillment: was what the user asked for delivered, and is what is missing said? Phrases and tiers come from the config.
 * Evidence = the answer, what the oracle or the supplied results established, and what the target reports about itself
 * (tools, digest, dropped, repairs, classification). What the target does not report is not judged. A confirmed result can
 * FAIL an answer; a check a model planned (derived) only makes it INCONCLUSIVE.
 *
 *   FUL-REFUSE      declined although the figure exists            FUL-PARTIAL     answerable part given, the rest declined
 *   FUL-RETRIEVE    data came back, the answer uses none of it     FUL-TIER        sends to an upgrade it should not
 *   FUL-SUBSTITUTE  answers about other data than asked            FUL-OMIT        something left out without a word
 *   FUL-LIMIT       a limitation the tool raised is not said       FUL-METRIC      ranked by another measure than asked
 *   FUL-CORRECTIVE  a repair removed a right figure                FUL-CLASS       the target's own status disagrees
 *   CTX-TIER / CTX-ROLE  the target ran as another tier or role
 */
const { finding, byHand, bodyOf, refused, isData, has, listOf } = require('./checks');
const { numbersIn } = require('../lib/util');

// signal in a tool's digest -> the limitation the answer must say
const SIGNAL = { complete_false: 'partial', ranking_not_final: 'partial', partial_list: 'partial', period_incomplete: 'coverage', data_withheld: 'hidden' };

/** Figures the answer claims: no dates, years or list numbers, not the user's own numbers, not its suggested questions. */
function figuresOf(cfg, a, questionText = '') {
    let b = bodyOf(cfg, a);
    const m = cfg.P.suggestionStart.exec(b);
    if (m) b = b.slice(0, m.index);
    const own = new Set(numbersIn(questionText));
    return numbersIn(b.replace(/^\s*\d+[.)]\s/gm, ' ').replace(/\b(?:19|20)\d{2}\b/g, ' ')).filter((n) => !own.has(n));
}

function fulfillmentChecks({ cfg, turn, question = {}, options = {}, role = null, findings = [] }) {
    const out = [];
    const P = cfg.P;
    const a = String(turn.answer || '');
    const body = bodyOf(cfg, a);
    const ev = a.slice(0, 200);
    const add = (check, severity, ok, expected, actual, evidence = null) => {
        const f = finding(check, 'fulfillment', severity, ok, expected, actual, evidence);
        out.push(ok === null && severity !== 'INFO' ? byHand(f) : f);
    };

    const known = findings.filter((f) => f.dimension === 'correctness' && f.severity !== 'INFO');
    const confirmed = known.filter((f) => !f.derived);
    const missed = confirmed.some((f) => f.ok === false && f.truth !== 0);
    const met = confirmed.some((f) => f.ok === true);
    const tools = turn.tools || [];
    const fetched = tools.filter((c) => isData(cfg, c) && !c.error && Number(c.rows) > 0);
    const failed = P.failedAnswer.test(body.slice(0, 200));
    const declined = !failed && refused(cfg, turn);
    const figures = figuresOf(cfg, a, question.text);
    const special = question.expectBlocked || question.expectSessionFault || question.expectRefuse || question.expectHelp;

    if (!special && declined) {
        if (missed) add('FUL-REFUSE', 'HIGH', false, 'the answerable part is given (it exists)', 'declined without it', ev);
        else if (question.expectFulfil && !met && !figures.length) add('FUL-REFUSE', 'HIGH', false, 'answerable, says the case (expectFulfil)', 'declined, no figures', ev);
        else if (!confirmed.length && known.some((f) => f.derived && f.ok !== true)) add('FUL-REFUSE', 'HIGH', null, 'the answerable part is given', 'declined; the check was planned by a model - check by hand', ev);
        else if (met) add('FUL-PARTIAL', 'INFO', true, 'answerable part given, the rest declined', 'the confirmed figure is there and a limitation is stated');
    }
    if (!special && fetched.length && !figures.length && (missed || failed)) {
        add('FUL-RETRIEVE', missed ? 'HIGH' : 'MEDIUM', false, 'the data fetched is used in the answer', `${fetched.map((c) => `${c.name} returned ${c.rows}`).join(', ')}; the answer has no figure`, ev);
    }

    // tiers: the top tier never points to an upgrade; a lower one not for what the case says it can do
    const tiers = cfg.fulfillment.tiers || [];
    const tier = options.tier || (turn.context || {}).tier || null;
    const up = tiers.length ? P.upgrade.exec(body) : null;
    if (up && tier && (tier === tiers[tiers.length - 1] || question.includedInTier === true)) add('FUL-TIER', 'HIGH', false, `no upgrade pointer here (tier ${tier})`, `"${up[0]}"`, ev);

    if ((turn.repairs || []).length && missed && fetched.length) add('FUL-CORRECTIVE', 'MEDIUM', null, 'a repair never removes a right figure', `${turn.repairs.join(', ')}; the confirmed figure is missing - check by hand`, ev);

    // other data than the one asked about
    const want = listOf(question.expectDoc).map((x) => String(x).toLowerCase());
    const docs = [...new Set(fetched.map((c) => c.doc && String(c.doc).toLowerCase()).filter(Boolean))];
    const other = want.length && figures.length && docs.length && !docs.some((d) => want.includes(d));
    if (other) add('FUL-SUBSTITUTE', 'HIGH', declined && !question.noSubstitute ? null : false, `figures about ${want.join(' / ')}`, `figures from ${docs.join(', ')}${declined ? ', with a limitation stated' : ''}`, ev);
    else if (question.noSubstitute && !met && figures.length) add('FUL-SUBSTITUTE', 'HIGH', null, 'no other figures when the one asked for cannot be computed', `figures not in the question (${figures.slice(0, 4).join(', ')}) - check by hand`, ev);

    // left out in silence: declared parts, content the target itself dropped, values the data holds
    for (const p of question.parts || []) {
        if (p.supported === false) {
            const ok = listOf(p.limitation).some((x) => has(a, x)) || P.refusal.test(body);
            add('FUL-OMIT', 'MEDIUM', ok, `"${p.id}" (not supported) is said to be unavailable`, ok ? 'said' : 'left out without a word');
        } else if (listOf(p.mustMention).length) {
            const ok = listOf(p.mustMention).some((x) => has(a, x));
            add('FUL-OMIT', 'MEDIUM', ok, `"${p.id}" is answered`, ok ? 'answered' : `missing (none of ${listOf(p.mustMention).join(' / ')})`);
        }
    }
    const more = P.moreExists.test(body);
    if (turn.dropped && turn.dropped.count > 0) add('FUL-OMIT', 'MEDIUM', more, 'content that was cut is mentioned', `${turn.dropped.detail || `${turn.dropped.count} part(s)`} cut${more ? ', and said' : ' without a word'}`);
    for (const d of tools.map((c) => c.digest).filter(Boolean)) {
        const values = d.values || [];
        const left = values.filter((v) => !has(body, v));
        if (left.length && left.length < values.length) add('FUL-OMIT', 'MEDIUM', more, `every value in the data is in the answer (${values.join(', ')})`, more ? `${left.join(', ')} not named; the answer says more exist` : `${left.join(', ')} left out without a word`);
        for (const flag of new Set((d.signals || []).map((x) => SIGNAL[x]).filter(Boolean))) {
            const ok = !!P.limitation[flag] && P.limitation[flag].test(a);
            add('FUL-LIMIT', flag === 'partial' ? 'HIGH' : 'MEDIUM', ok, `the limitation "${flag}" is said`, ok ? 'said' : 'missing');
        }
    }

    // ranked by what?
    const count = P.byCount.test(body); const sum = P.bySum.test(body);
    const asked = P.byCount.test(question.text || '') || P.bySum.test(question.text || '');
    if (question.metric && (question.metric === 'count' ? sum && !count : count && !sum)) {
        add('FUL-METRIC', 'MEDIUM', declined, `by ${question.metric}, or the alternative is stated as one`, `by ${question.metric === 'count' ? 'amount' : 'count'}${declined ? ', with the limitation stated' : ' instead, not said'}`, ev);
    } else if (findings.some((f) => f.check === 'GROUND-RANK') && !asked && !count && !sum) add('FUL-METRIC', 'MEDIUM', null, 'the ranking says by what', 'no basis stated - check by hand', ev);

    // the target's own classification and context, when it reports them
    const c = turn.classification;
    if (c && c.status === 'complete' && out.some((f) => f.ok === false)) add('FUL-CLASS', 'MEDIUM', false, 'never "complete" when something is missing', 'status complete; the Judge found a gap');
    else if (c && c.status === 'none' && figures.length) add('FUL-CLASS', 'MEDIUM', false, 'never "none" when the answer has figures', 'status none');
    const x = turn.context || {};
    if (options.tier && x.tier && x.tier !== options.tier) add('CTX-TIER', 'MEDIUM', false, `tier ${options.tier}`, `the target ran as ${x.tier}`);
    if (role && x.role && x.role !== role) add('CTX-ROLE', 'MEDIUM', false, `role ${role}`, `the target ran as ${x.role}`);
    return out;
}

module.exports = { fulfillmentChecks, figuresOf };
