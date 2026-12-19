/**
 * The model the Judge, the Reporter and an improvising Player think with. Any of:
 *   claude-cli          the local Claude Code login (nothing to configure)
 *   anthropic           the Claude API
 *   openai-compatible   any server with /chat/completions (baseUrl)
 *   command             any program that reads the prompt on stdin and prints the reply (["codex","exec","-"], ...)
 * create(spec) -> async complete(prompt) -> { text, usage: { costUsd, input, output } }. An unknown cost is null.
 * Keys come from the environment variable named in apiKeyEnv, never from the config.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const SYSTEM = 'You are a careful evaluator. Reply with the JSON object asked for and nothing else.';

function findOnPath(names) {
    for (const d of String(process.env.PATH || process.env.Path || '').split(path.delimiter)) for (const n of names) {
        const f = path.join(d, n);
        if (d && fs.existsSync(f)) return f;
    }
    return null;
}
/** npm installs claude on Windows as a .cmd that starts an .exe: start the .exe itself, so no shell is involved. */
function claudeExe() {
    if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
    if (process.platform !== 'win32') return 'claude';
    const cmd = findOnPath(['claude.cmd']);
    const viaNpm = cmd && path.join(path.dirname(cmd), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    return (viaNpm && fs.existsSync(viaNpm) && viaNpm) || findOnPath(['claude.exe']) || 'claude';
}

function run(bin, args, input, timeoutMs) {
    return new Promise((resolve, reject) => {
        const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, cwd: require('os').tmpdir() });
        const out = []; const err = [];
        const timer = setTimeout(() => { child.kill(); reject(new Error(`${path.basename(bin)} gave no reply in ${timeoutMs / 1000} s`)); }, timeoutMs);
        child.stdout.on('data', (d) => out.push(d));
        child.stderr.on('data', (d) => err.push(d));
        child.on('error', (e) => { clearTimeout(timer); reject(new Error(`cannot start ${bin}: ${e.message}`)); });
        child.on('close', (code) => {
            clearTimeout(timer);
            const text = Buffer.concat(out).toString('utf8');
            if (code !== 0 && !text) reject(new Error(`${path.basename(bin)} exited ${code}: ${Buffer.concat(err).toString('utf8').slice(0, 300)}`));
            else resolve(text);
        });
        child.stdin.on('error', () => { /* the close event says why */ });
        child.stdin.end(input, 'utf8');
    });
}

const priced = (spec, input, output) => (spec.prices ? (input * spec.prices.inputPerMillion + output * spec.prices.outputPerMillion) / 1e6 : null);
function keyOf(spec, fallback) {
    const name = spec.apiKeyEnv || fallback;
    if (!process.env[name]) throw new Error(`the model key is not set: put it in the environment variable ${name}`);
    return process.env[name];
}
async function post(url, headers, body, timeoutMs) {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const t = await r.text();
    if (!r.ok) throw new Error(`model HTTP ${r.status}: ${t.slice(0, 300)}`);
    return JSON.parse(t);
}

function create(spec) {
    const timeoutMs = spec.timeoutMs || 180000;
    const max = spec.maxTokens || 8000;
    if (spec.provider === 'claude-cli') {
        const bin = claudeExe();
        const args = ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--system-prompt', SYSTEM, ...(spec.model ? ['--model', spec.model] : [])];
        return async (prompt) => {
            const env = JSON.parse(await run(bin, args, prompt, timeoutMs));
            if (env.is_error) throw new Error(`claude CLI: ${String(env.result).slice(0, 300)}`);
            const u = env.usage || {};
            return { text: env.result || '', usage: { costUsd: typeof env.total_cost_usd === 'number' ? env.total_cost_usd : null, input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), output: u.output_tokens || 0 } };
        };
    }
    if (spec.provider === 'anthropic') {
        const key = keyOf(spec, 'ANTHROPIC_API_KEY');
        return async (prompt) => {
            const r = await post(`${spec.baseUrl || 'https://api.anthropic.com'}/v1/messages`, { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
                { model: spec.model, max_tokens: max, system: SYSTEM, messages: [{ role: 'user', content: prompt }] }, timeoutMs);
            const u = r.usage || {};
            return { text: (r.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(''), usage: { costUsd: priced(spec, u.input_tokens || 0, u.output_tokens || 0), input: u.input_tokens || 0, output: u.output_tokens || 0 } };
        };
    }
    if (spec.provider === 'openai-compatible') {
        const headers = spec.apiKeyEnv ? { authorization: `Bearer ${keyOf(spec)}` } : {};
        if (!spec.baseUrl) throw new Error('models: openai-compatible needs baseUrl (the part before /chat/completions)');
        return async (prompt) => {
            const r = await post(`${spec.baseUrl.replace(/\/$/, '')}/chat/completions`, headers, { model: spec.model, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }] }, timeoutMs);
            const u = r.usage || {};
            return { text: (((r.choices || [])[0] || {}).message || {}).content || '', usage: { costUsd: priced(spec, u.prompt_tokens || 0, u.completion_tokens || 0), input: u.prompt_tokens || 0, output: u.completion_tokens || 0 } };
        };
    }
    if (spec.provider === 'command') {
        if (!Array.isArray(spec.command) || !spec.command.length) throw new Error('models: command needs "command": ["program", "arg", ...]');
        return async (prompt) => ({ text: await run(spec.command[0], spec.command.slice(1), `${SYSTEM}\n\n${prompt}`, timeoutMs), usage: { costUsd: null, input: null, output: null } });
    }
    throw new Error(`unknown model provider "${spec.provider}" (claude-cli, anthropic, openai-compatible, command)`);
}

const labelOf = (spec) => `${spec.label || spec.model || (spec.command || [])[0] || 'default model'} (${spec.provider})`;
module.exports = { create, labelOf };
