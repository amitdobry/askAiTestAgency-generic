/** Example oracle: counts in the shop's data, independently of the bot. With a real target this asks its API or database (read only). */
const data = require('./data.json');

module.exports = {
    create: ({ user }) => ({
        async count({ status, not }) {
            return { total: data.orders.filter((o) => o.customer === user && (!status || o.status === status) && (!not || o.status !== not)).length };
        },
        // what the Judge may check by itself when the character improvises
        async menu() {
            return [
                { id: 'in-transit', label: 'the number of the customer\'s orders on the way', spec: { kind: 'count', status: 'in transit' } },
                { id: 'all', label: 'the number of the customer\'s orders, without cancelled ones', spec: { kind: 'count', not: 'cancelled' } },
            ];
        },
    }),
};
