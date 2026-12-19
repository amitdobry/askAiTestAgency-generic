/** Example identity adapter: looks the test user up in the shop's own data. */
const data = require('./data.json');

module.exports = {
    create: () => ({
        async check({ user }) {
            const c = data.customers[user];
            return c ? { role: c.role, sees: ['her own orders'] } : null;
        },
    }),
};
