# askAiTestAgency-generic

A skill for Claude Code that tests any chat assistant: a character talks to it, a judge scores every answer, and you get one
HTML report.

## Install and try

1. Unzip into `~/.claude/skills/` (Windows: `C:\Users\<you>\.claude\skills\`), so that `askAiTestAgency-generic/SKILL.md` is there.
   Or run this in that folder: `git clone https://github.com/amitdobry/askAiTestAgency-generic.git`
2. Node 20 or newer. Nothing else to install. The default judge is your own Claude Code login (`claude` in the terminal).
3. Try it on the invented bookshop bot that comes with it:

```
cd askAiTestAgency-generic/agency
node run.js demo
```

The last line is the report. One FAIL is expected: the bot counts cancelled orders too. `--no-oracle` shows the same test
without a source of right answers. `--no-model` uses no model at all.

Then, in Claude Code: `/askAiTestAgency-generic test my bot`. Claude asks about the bot and the character, writes the case and
waits for your approval.

## Plug in your own assistant

`node run.js new-target my-bot` creates `targets/my-bot/`. Fill in `config.json`, then `node run.js check --target my-bot`.

**It has an HTTP address: only config.**

```json
"target": {
  "adapter": "builtin:http",
  "url": "https://test.example.com/chat",
  "headers": { "authorization": "Bearer ${BOT_TEST_KEY}" },
  "body": { "message": "{{question}}", "session": "{{conversationId}}", "user": "{{user}}" },
  "response": { "answer": "data.reply", "conversationId": "data.session" }
},
"limits": { "allowedHosts": ["test.example.com"] }
```

`${NAME}` is an environment variable. `response` holds the paths in the reply. If the tester has to choose the conversation
id, add `"conversationId": "client"`. Only hosts in `allowedHosts` are contacted.

**Any other channel: a small adapter.** See `targets/_template/adapter.example.js`. Either `ask()` returns the answer, or
`send()` and `poll()` for answers that come later or in several messages; the Operator waits until `limits.quietMs` pass
without a new message.

**WhatsApp.** The bot's own API sends as the bot, so it cannot play the customer. Two ways:

- Chat from another phone, export the chat, and judge the export:
  `node run.js import --target my-bot --case CASE-001 --file chat.txt --bot "<the bot's name in the chat>"`.
  For an improvised character, `node run.js next` gives one line at a time.
- Fully automatic: give your bot a private test address that runs the same logic without WhatsApp, and use `builtin:http`.

## What to set in config.json

Only `name` and `target` are required; `config/defaults.json` has every field and its default.

| Field | What it does |
|---|---|
| `product`, `language`, `tone`, `roles`, `users` | what the Judge and the character know about the assistant and its users |
| `phrases` | how a refusal, a promise and so on sound: `["en"]`, `["he"]`, both, or your own file |
| `criteria` / `extraCriteria` | replace or add scores: `["empathy", "shows that it understood the worry"]` |
| `models.judge` | who judges, see below. `models.player`, `models.reporter` if they should differ |
| `knowledgeFile` | a text file with facts the Judge may rely on |
| `safety` | `blockedEntities`, `foreignNames` (names that must not appear), `allowedLinkDomains`, `forbiddenWords`, `readOnly` (the assistant only answers; set false if it also acts) |
| `grounding`, `fulfillment` | the line that says which data was used, document links, product tiers |
| `limits` | hosts, turns, time, cost ceiling, waiting for replies |
| `report.language` | the language of the Judge's reasons and the summary. The headings of the page stay in English |

Judge models:

```json
{ "provider": "claude-cli", "model": "haiku" }
{ "provider": "anthropic", "model": "claude-haiku-5-5", "apiKeyEnv": "ANTHROPIC_API_KEY", "prices": { "inputPerMillion": <USD>, "outputPerMillion": <USD> } }
{ "provider": "openai-compatible", "baseUrl": "https://.../v1", "model": "...", "apiKeyEnv": "MY_KEY" }
{ "provider": "command", "command": ["my-model-program", "--flag"] }
```

`command` is any program that reads the prompt on stdin and prints the reply. Put the real prices in `prices`; without them
the cost is shown as "not reported" and does not count toward the ceiling.

## Optional adapters

- **`oracleAdapter`**: a source of right results (an API, a read-only database user, a file), so that numbers can be checked.
  Without it, only results written into the case are checked, and the report lists what was not.
- **`identityAdapter`**: looks the test user up before a run, so that a case is not played as the wrong person.

Templates are in `targets/_template/`, working examples in `targets/example-http/`.

## How to read the report

- **PASS** no code check failed. It does not say that the answer was good: look at the scores too.
- **FAIL** a code check failed: a wrong number, a leaked name, a claimed action.
- **INCONCLUSIVE** a person should look. **BLOCKED** there was no answer.
- The scores from 1 to 5 are a model's opinion with reasons. They never fail an answer by themselves.
- "What was not checked" stands at the top. Read it before you trust the rest.

## Know before you use it

- The conversation is sent to the Judge's model. Test with invented people, not with a real customer's chat.
- Reports and runs are saved in `out/`, with the full conversation. Do not publish that folder.
- Tested: the HTTP route, a local Claude login as the judge, any-program judges and both chat export formats (with made-up
  chats). The `anthropic` and `openai-compatible` connections are written but were not tried against a live account.

`node run.js help` lists the commands, `node run.js test` runs the tests.
