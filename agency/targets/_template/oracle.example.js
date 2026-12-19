/**
 * A source of right results, independent of the assistant (its API, a read-only database user, a file). Rename to
 * oracle.js and set "oracleAdapter": "./oracle.js". Every function is optional; a spec is whatever your case writes in
 * "oracle": { "label": "...", "kind": "count", ...your own fields }.
 */
module.exports = {
    create({ config, user, today }) {
        return {
            async count(spec) { throw new Error('not written yet'); },        // -> { total: 12 }
            // async rank(spec)   -> { rows: [{ name: 'North', value: 9 }], complete: true }
            // async values(spec) -> { values: ['A', 'B'] }
            // async exists(link) -> { found: true | false | null }
            // async menu()       -> [{ id, label, spec }]   checks the Judge may choose for an improvised question
        };
    },
};
