/**
 * A target adapter in code, for an assistant that builtin:http cannot reach. Rename to adapter.js and set
 * "target": { "adapter": "./adapter.js", "url": "..." }. Keys come from environment variables, never from the config.
 */
module.exports = {
    create({ config, assertHost }) {
        const url = assertHost(config.target.url); // refuses a host that is not in limits.allowedHosts
        const inbox = [];
        return {
            // A) the answer comes back at once: return it
            // async ask({ question, conversationId, user, context, options }) { return { answer: '...', conversationId }; },

            // B) the answer comes later, perhaps in several messages: send, then hand over what has arrived since the last poll
            async send({ question, conversationId }) {
                const r = await fetch(`${url}/messages`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.BOT_TEST_KEY}` }, body: JSON.stringify({ text: question, conversationId }) });
                if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
                return { conversationId };
            },
            async poll() { return inbox.splice(0); }, // the Operator collects until limits.quietMs pass with nothing new
            async close() { /* stop listening */ },
        };
    },
};
