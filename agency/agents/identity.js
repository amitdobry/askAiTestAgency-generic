/**
 * The identity check before a run (optional): who is the test user, and what may they see?
 * With an identity adapter the user is looked up; without one the config's declaration is used and the report says
 * "not checked". A run starts only with "ready" or "not checked".
 *
 * Adapter: create({ config }) -> { async check({ user, declared }) -> null | { role, org, sees: [], problems: [] } }
 *   null = no such user. Anything that differs from the declaration is "drift": the case would test the wrong thing.
 */
const { redactor } = require('../lib/util');

async function check({ cfg, user, adapter }) {
    const declared = (cfg.users || {})[user] || null;
    const base = {
        user, declared, role: declared && declared.role, org: declared && declared.org, sees: (declared && declared.canSee) || [],
        foreignMarkers: [...new Set([...(cfg.safety.foreignNames || []), ...((declared && declared.foreignMarkers) || [])])], problems: [],
    };
    const blocked = redactor(cfg.safety.blockedEntities);
    const refused = { status: 'refused', problems: ['the user belongs to a blocked entity - never played'] };
    if (base.org && blocked.mentions(base.org)) return { ...base, ...refused };
    if (!adapter) return { ...base, status: 'not checked' };
    let live;
    try { live = await adapter.create({ config: cfg }).check({ user, declared }); } catch (e) { return { ...base, status: 'missing', problems: [`the lookup failed: ${e.message}`] }; }
    if (!live) return { ...base, status: 'missing', problems: ['the target does not know this user'] };
    if (live.org && blocked.mentions(live.org)) return { ...base, ...refused };
    const problems = [...(live.problems || [])];
    for (const k of ['role', 'org']) if (declared && declared[k] && live[k] && declared[k] !== live[k]) problems.push(`${k}: the config says ${declared[k]}, the target says ${live[k]}`);
    const gone = ((declared && declared.canSee) || []).filter((x) => live.sees && !live.sees.includes(x));
    if (gone.length) problems.push(`expected to see, and does not: ${gone.join(', ')}`);
    return { ...base, role: live.role || base.role, org: live.org || base.org, sees: live.sees || base.sees, status: problems.length ? 'drift' : 'ready', problems };
}

module.exports = { check };
