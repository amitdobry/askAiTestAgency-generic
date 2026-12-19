#!/usr/bin/env node
/** The one launcher. `node run.js help` lists the commands. Needs Node 20 or newer; nothing to install. */
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');

const HELP = `node run.js <command> --target <name> --case CASE-001 [options]

  demo         starts the example bot and runs its CASE-001, or the --case you name (a first try, start to end)
  new-target   <name>: a new folder targets/<name> from the template
  check        checks the config (and the case, with --case) without talking to the target
  approve      marks a case as approved - only after the user said yes to it
  run          plays the case, judges it and writes the report
  plan         plays every configuration of the case's runPlan and compares them
  import       judges a conversation held elsewhere: --file chat.txt --bot "<the assistant's name in the chat>"
  next         the character's next line, for a chat typed by hand: [--file chat] [--bot "<name>"]
  rejudge      judges a saved run again: --run <runId> (code checks only; --scores = the model's scores too)
  freeze       a saved run as a new scripted case: --run <runId> --id CASE-002
  render       draws the reports of a case again (after writing notes or conclusions into the case file)
  list         the cases of a target and their runs
  test         the agency's own tests

  --budget 3            cost ceiling in USD for the whole command
  --no-oracle           without the live source: its checks are skipped and the report says so
  --no-model            code checks only: no scores, no written summary (an improvised case still needs its character)
  --model <name>        another model for the Judge in this run (same provider)
  --option tier=gold    passed to the target adapter as options (repeatable)
  --label "after fix"   a name for this run in the report
  --month-first         the chat export writes 12/31/2026, not 31/12/2026
  --by-order            import: match questions to the case by order, not by their text`;

const OPTIONS = {
    target: { type: 'string' }, case: { type: 'string' }, budget: { type: 'string' }, model: { type: 'string' }, option: { type: 'string', multiple: true }, label: { type: 'string' },
    run: { type: 'string' }, id: { type: 'string' }, file: { type: 'string' }, bot: { type: 'string' },
    'no-oracle': { type: 'boolean' }, 'no-model': { type: 'boolean' }, 'month-first': { type: 'boolean' }, 'by-order': { type: 'boolean' }, scores: { type: 'boolean' }, help: { type: 'boolean' },
};

function done({ run, html }) {
    const t = run.session.turns;
    const n = (v) => run.judged.filter((r) => r.verdict === v).length;
    console.log(`\n${run.session.status}${run.session.stopReason ? `: ${run.session.stopReason}` : ''} · ${t.length} questions · PASS ${n('PASS')} · FAIL ${n('FAIL')} · by hand ${n('INCONCLUSIVE')} · no answer ${n('BLOCKED')}`);
    if (run.reporter && run.reporter.headline) console.log(run.reporter.headline);
    for (const x of run.notChecked) console.log(`not checked: ${x}`);
    const usd = (x) => (typeof x === 'number' ? `$${x.toFixed(3)}` : 'not reported');
    console.log(`cost: assistant ${usd(run.cost.target)}, test ${usd(run.cost.lab)}\nreport: ${html}`);
    if (run.session.status.startsWith('stopped')) process.exitCode = 2;
}

async function main() {
    const { values: v, positionals: [cmd, arg] } = parseArgs({ options: OPTIONS, allowPositionals: true });
    if (!cmd || cmd === 'help' || v.help) return console.log(HELP);
    if (cmd === 'test') {
        const dir = path.join(__dirname, 'test');
        const r = require('child_process').spawnSync(process.execPath, ['--test', ...fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).map((f) => path.join(dir, f))], { stdio: 'inherit' });
        process.exitCode = r.status;
        return undefined;
    }
    if (cmd === 'new-target') {
        if (!/^[a-z0-9][a-z0-9-]*$/.test(arg || '')) throw new Error('new-target <name>: small letters, digits and dashes');
        const to = path.join(__dirname, 'targets', arg);
        if (fs.existsSync(to)) throw new Error(`${to} already exists`);
        fs.cpSync(path.join(__dirname, 'targets', '_template'), to, { recursive: true });
        return console.log(`created ${to}\nfill in config.json, then: node run.js check --target ${arg}`);
    }
    const config = require('./lib/config');
    const cases = require('./lib/cases');
    const lab = require('./lib/lab');
    const cfg = config.load(cmd === 'demo' ? 'example-http' : v.target);
    const budgetUsd = v.budget === undefined ? cfg.limits.budgetUsd : Number(v.budget);
    if (!(budgetUsd > 0)) throw new Error('--budget must be a number above 0');
    const options = Object.fromEntries((v.option || []).map((x) => { const i = x.indexOf('='); if (i < 1) throw new Error(`--option ${x}: write name=value`); return [x.slice(0, i), x.slice(i + 1)]; }));
    const common = { cfg, budgetUsd, noOracle: !!v['no-oracle'], noModel: !!v['no-model'], modelName: v.model || null, log: console.log };
    const chat = { file: v.file, bot: v.bot, monthFirst: !!v['month-first'], byOrder: !!v['by-order'] };
    const need = (k) => { if (!v[k]) throw new Error(`--${k} is missing`); return v[k]; };
    const theCase = () => cases.loadCase(cfg, need('case'));

    switch (cmd) {
        case 'demo': {
            const bot = await require('./targets/example-http/demo-bot').start();
            try { return done(await lab.runCase({ ...common, theCase: cases.loadCase(cfg, v.case || 'CASE-001'), options, label: v.label || null })); } finally { bot.close(); }
        }
        case 'check': {
            console.log(`config ok: ${cfg.name} · target ${cfg.target.adapter}${cfg.target.url ? ` ${config.assertHost(cfg, cfg.target.url.replace(/\$\{\w+\}/g, 'x'))}` : ''} · identity ${cfg.identityAdapter || 'none (not checked)'} · oracle ${cfg.oracleAdapter || 'none (only results you supply)'} · Judge ${cfg.models.judge.model || cfg.models.judge.provider}`);
            if (!v.case) return undefined;
            const c = theCase();
            let state = 'approved'; try { cases.assertApproved(c); } catch (e) { state = e.message; }
            return console.log(`${c.id} ok: ${c.mission.mode}, ${c.mission.steps ? `${c.mission.steps.length} questions` : `up to ${c.mission.maxTurns || cfg.limits.maxTurns} turns`} · ${state}`);
        }
        case 'approve': return console.log(`${cases.approve(cfg, need('case')).id} approved`);
        case 'run': return done(await lab.runCase({ ...common, theCase: theCase(), options, label: v.label || null }));
        case 'plan': { const { round, html } = await lab.runRound({ ...common, theCase: theCase() }); return console.log(`\n${round.comparison ? `${round.comparison.headline}\n` : ''}report: ${html}`); }
        case 'import': need('file'); return done(await lab.importCase({ ...common, ...chat, theCase: theCase() }));
        case 'next': { const m = await lab.nextLine({ cfg, ...chat, theCase: theCase(), modelName: v.model || null }); return console.log(m.stop ? `STOP: ${m.intent}` : `${m.say}\n\n(${m.mood || '-'} · ${m.intent})`); }
        case 'rejudge': return done(await lab.rejudge({ ...common, caseId: need('case'), runId: need('run'), scores: !!v.scores }));
        case 'freeze': return console.log(`written: ${cases.freeze(cfg, lab.loadRun(cfg, need('case'), need('run')), need('id'))}\nshow it to the user and approve it before running`);
        case 'render': lab.render(cfg, need('case')); return console.log(`drawn again: ${lab.outDir(cfg, v.case)}`);
        case 'list': {
            const dir = path.join(cfg.dir, 'cases');
            for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => /^CASE-\d+\.json$/.test(x)).sort() : []) {
                const id = f.replace('.json', '');
                console.log(`${id} ${JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).title}`);
                for (const r of lab.runsOf(cfg, id)) console.log(`   ${r.runId}${r.label ? ` ${r.label}` : ''}: PASS ${r.judged.filter((x) => x.verdict === 'PASS').length} of ${r.judged.length}`);
            }
            return undefined;
        }
        default: throw new Error(`unknown command "${cmd}" - node run.js help`);
    }
}

main().catch((e) => { console.error(`\n${e.message}`); process.exitCode = 1; });
