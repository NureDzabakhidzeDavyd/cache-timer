# cache-timer

A Claude Code mod: one quiet row above the prompt that shows how long your prompt cache stays warm, what a cold
message will cost, and how full the context and the rate limits are.

![About to lapse, light theme: 4:29, part of the first bar part left, the Keep warm button and the note 'about to lapse'](docs/lapsing.png)

![Cold, dark theme: an empty bar, the Compact button and the note 'next message rewrites 189k tokens'](docs/cold.png)

**Why:** Claude caches the conversation for 5 minutes or 1 hour after each request. While the cache is warm, your
next message reads it at 2.5-10 % of the input price, depending on the model. Once it is cold, the same message writes it all again at
1.25-2x. The row shows that before you pay for it.

## Install

Needs Claude Code 2.1.333 or newer: older versions install the mod but show no row.

**Desktop app:** **+** next to the prompt box → **Plugins** → **Add marketplace** →
`NureDzabakhidzeDavyd/cache-timer` → **Add plugin**.

**Terminal** (the Desktop app picks it up too):

```bash
claude plugin install cache-timer --marketplace NureDzabakhidzeDavyd/cache-timer
```

Then open a new session: the row appears after the first reply.

Rather not run someone else's code? Paste [PROMPT.md](PROMPT.md) into Claude Code and it builds the same mod for you.

## What you see

| In the row | Meaning |
| --- | --- |
| `58m`, `4:29`, `cold` | Time until the cache goes cold; by the second in the last 5 minutes |
| Blue bar | The same time, 10 minutes a part (1 minute for the 5 minute cache) |
| `about to lapse` | The last 5 minutes (the last minute of a 5 minute cache) |
| `next message rewrites 189k tokens` | The cache is cold: what the next message writes again |
| `cache missed: tools changed, ...` | The last message wrote the cache again although it was warm, and why |
| `ctx` `5h` `wk` | Context size, 5 hour limit, weekly limit; coloured from 70 % and 90 % |
| ⓘ | A short explanation and a link to Anthropic's docs |

| Button | When it shows | What it does | What it costs |
| --- | --- | --- | --- |
| **Keep warm** | Last 15 minutes of an hour, last 1:15 of 5 minutes | Restarts the clock with one tiny request | 2.5-10 % of the input price of the context, depending on the model |
| **Compact** | The context is 200k or more, or 20k or more once the cache is cold | Runs `/compact`; press twice to confirm | The same as typing `/compact` |

On a subscription the cost counts against your limits instead of money.

## Safe by design

- It sends a request **only when you press a button**, never by itself.
- It does not read your conversation, open network connections or run programs.
- It stores a few numbers per session on your machine, so a session you open again shows its time at once.

## Update or remove

| To | Run |
| --- | --- |
| Update | `claude plugin marketplace update cache-timer && claude plugin update cache-timer@cache-timer` |
| Remove | `claude plugin uninstall cache-timer@cache-timer` |

Changes show in a new session.

## More

- [Details and limits](docs/details.md): exact rules, messages, permissions, known limits
- [Development](docs/develop.md): run from a folder, test, release

License: [MIT](LICENSE).
