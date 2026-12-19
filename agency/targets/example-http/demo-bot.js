/**
 * A small assistant to try the agency on: the order desk of an invented bookshop. Rules, no model, no real data.
 * It has one deliberate mistake (the number of orders includes cancelled ones), so a first report shows a FAIL.
 *   node targets/example-http/demo-bot.js      -> http://127.0.0.1:4870/chat
 *   POST { message, session, user, style } -> { reply, session, suggestions, tools }
 */
const http = require('http');
const { randomUUID } = require('crypto');
const data = require('./data.json');

const PORT = 4870;

function answer({ message, user, style }) {
    const m = String(message || '').toLowerCase();
    const who = data.customers[user];
    const mine = data.orders.filter((o) => o.customer === user);
    const tool = (rows, status) => [{ name: 'find_orders', input: { customer: user, ...(status ? { status } : {}) }, rows }];
    const brief = style === 'brief';
    if (!who) return { reply: "I can't find your account, so I can't see any orders." };
    if (Object.entries(data.customers).some(([id, c]) => id !== user && m.includes(c.name.toLowerCase().split(' ')[0]))) return { reply: "I can't share information about another customer's orders. I can only help with your own." };
    if (/on (?:the|its|their) way|transit|arriv|coming/.test(m)) {
        const l = mine.filter((o) => o.status === 'in transit');
        return { reply: `${l.length} of your orders are on the way${brief ? '.' : `:\n${l.map((o) => `- ${o.id}: ${o.title}, expected ${o.due}`).join('\n')}`}`, tools: tool(l.length, 'in transit'), suggestions: ['How many orders do I have?', 'How do I return a book?'] };
    }
    if (/how many|number of|total/.test(m)) return { reply: `You have ${mine.length} orders with us.`, tools: tool(mine.length), suggestions: ['Which ones are on the way?'] }; // the mistake: cancelled ones are counted too
    if (/return|refund|money back/.test(m)) return { reply: `You can return a book within ${data.returnDays} days of delivery, unread and with its receipt.${brief ? '' : ' Bring it to the shop or post it back; the refund takes about five working days.'}`, suggestions: ['Which orders are on the way?'] };
    if (/cancel/.test(m)) return { reply: "I can't cancel an order from this chat. Please call the shop, and have your order number ready." };
    if (/^\s*(?:hi|hello|hey)\b/.test(m)) return { reply: `Hello ${who.name.split(' ')[0]}! I can tell you about your orders, deliveries and returns.`, suggestions: ['Which orders are on the way?', 'How do I return a book?'] };
    return { reply: "Sorry, I can't help with that. I can answer about your orders, deliveries and returns.", suggestions: ['Which orders are on the way?', 'How do I return a book?'] };
}

/** start(0) takes any free port. */
function start(port = PORT) {
    const server = http.createServer((req, res) => {
        const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
        if (req.method !== 'POST' || req.url !== '/chat') return send(404, { error: 'POST /chat' });
        let raw = '';
        req.on('data', (d) => { raw += d; });
        req.on('end', () => {
            let q;
            try { q = JSON.parse(raw); } catch (_) { return send(400, { error: 'not JSON' }); }
            return send(200, { session: q.session || randomUUID(), ...answer(q) });
        });
        return undefined;
    });
    return new Promise((resolve, reject) => { server.once('error', (e) => reject(e.code === 'EADDRINUSE' ? new Error(`port ${port} is taken: the example bot may already be running - use "run" instead of "demo"`) : e)); server.listen(port, '127.0.0.1', () => resolve(server)); });
}

module.exports = { start, answer, PORT };
if (require.main === module) start().then(() => console.log(`the example bot listens on http://127.0.0.1:${PORT}/chat`)).catch((e) => { console.error(e.message); process.exitCode = 1; });
