/** Looks a test user up in the target before a run. Rename to identity.js and set "identityAdapter": "./identity.js". */
module.exports = {
    create({ config }) {
        return { async check({ user, declared }) { return { role: declared && declared.role, org: null, sees: [], problems: [] }; } }; // null = no such user
    },
};
