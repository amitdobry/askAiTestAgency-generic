/** A config built in memory, and a target that answers from a list. */
const config = require('../lib/config');
const { redactor } = require('../lib/util');
const cfgOf = (over = {}) => config.build({ name: 'Test bot', target: { adapter: 'none' }, ...over }, __dirname, 'test');
const turnOf = (answer, more = {}) => ({ n: 1, question: 'q', answer, followUps: [], tools: null, flags: {}, repairs: [], ms: 1000, costUsd: null, ...more });
const target = (...answers) => { const asked = []; return { asked, async ask(req) { asked.push(req); const a = answers[asked.length - 1]; if (a instanceof Error) throw a; return typeof a === 'string' ? { answer: a, conversationId: 'c1' } : { conversationId: 'c1', ...a }; } }; };
/** Time that moves only when someone waits. */
const clock = () => { let t = 0; return { now: () => t, wait: async (ms) => { t += ms; } }; };
const guardOf = (cfg) => redactor(cfg.safety.blockedEntities, cfg.safety.redactionLabel);
module.exports = { cfgOf, turnOf, target, clock, guardOf };
