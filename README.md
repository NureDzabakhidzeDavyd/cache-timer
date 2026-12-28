# cache-timer

A Claude Code mod that shows, in one quiet row above the prompt, how long the prompt cache stays warm,
how big the context is and how much of the rate limits is used. Made for the Code tab of the Claude Desktop app.

Warm, about to lapse, cold:

<img src="docs/warm.png" width="780" alt="Warm, light theme: 58m, a bar across the row, ctx 183k, 5h 4%, wk 13%, and the note open under it with its link to the docs">
<img src="docs/lapsing.png" width="780" alt="About to lapse, light theme: 4:29, part of the first bar part left, the Keep warm button and the note 'about to lapse'">
<img src="docs/cold.png" width="780" alt="Cold, dark theme: an empty bar, the Compact button and the note 'next message rewrites 189k tokens'">

## Install

**In the Desktop app**, no terminal needed: **+** next to the prompt box, **Plugins**, **Add marketplace**, enter
`NureDzabakhidzeDavyd/cache-timer`, then **Add plugin**.

**Or one line in a terminal**; the Desktop app picks it up too:

```bash
claude plugin install cache-timer --marketplace NureDzabakhidzeDavyd/cache-timer
```

Open a new session and send a message: the row appears after the first reply.

<details>
<summary>Update, remove, or build it yourself</summary>

Update, then open a new session:

```bash
claude plugin marketplace update cache-timer && claude plugin update cache-timer@cache-timer
```

Remove:

```bash
claude plugin uninstall cache-timer@cache-timer
```

Rather not run someone else's code? Paste the whole of [PROMPT.md](PROMPT.md) into a new Claude Code session and
Claude writes the mod on your machine. The code will differ from this one; the behaviour should not.

</details>

## Why

Claude Code keeps the conversation in Anthropic's prompt cache for 5 minutes or 1 hour after each request.
While the cache is warm, the next message reads the context cheaply. Once it lapses, the next message pays to
write the whole context to the cache again. The app says this only in a tooltip; this row keeps it in sight,
so the cost of a pause is visible before it is paid.

## What the row shows

- **Time left** until the cache goes cold: whole minutes (`58m`), and minutes and seconds in the last five
  (`3:41`). `cold` once it has lapsed.
- **A bar** cut into parts: ten minutes each for the 1 hour cache, a minute each for the 5 minute one.
  It burns down from the right, in blue (`#4a9ff5`), the same in light and dark.
- **A note, only when it matters**: `about to lapse` in the last five minutes of an hour (the last minute of
  five), `next message rewrites 298k tokens` when the cache is cold and the engine knows the size.
- **Figures at the right edge**: `ctx` is the context in tokens; `5h` and `wk` are the 5 hour and weekly rate
  limits. A limit shows when it resets (`2h05m`) only once it is at 70 % or more. A limit whose window has
  already reset is left out until the next response reports it afresh.
- **Keep warm**, a button in the last quarter of the cache's lifetime (the last 15 minutes of an hour, the
  last 1:15 of five) while Claude is not working: one small request that reads the cache and so starts its
  lifetime again. Earlier a press would buy little, so the row stays without it; in an hour it comes as the
  time turns from `15m` to `14m`. A toast says what it came to: `Cache kept warm: 186k tokens read`, or that
  it missed the cache, or hit the usage limit. It looks at the cache again before sending: with under five
  seconds left, or the cache already cold, it sends nothing and says so. While a compaction is queued or
  running a press sends nothing either.
- **Compact**, a button when the cache is cold or the context is 200k tokens or more, and Claude is not
  working. The first press only asks (`Confirm?` for five seconds); a second press in that time, at
  least half a second after the first so that a double click does not answer for you, runs `/compact` as soon
  as the session is idle, once: further presses do nothing until it has run. A compaction cannot be undone.
- **ⓘ** at the far right: a press opens three lines on what warm and cold cost, with a link to Anthropic's
  docs; another press closes them.

The cache side stays calm: the bar is blue in every state, the note is grey, and so is the time once it is
cold. Only the figures use signal colours: warning from 70 %, error from 90 %. The text is a step smaller
than the app's own.

In the apps the bar takes the room the row has free and gives way first when there is less. In a narrow
column (a side panel, a phone) the figures move under the cache as one group, and two buttons that do not fit
beside the bar go under it. In the terminal the bar is 18 cells. Before the first reply of a conversation
there is nothing to show, and the mod draws nothing.

A session you **open again** shows its row at once, before you type: the time and the cost of a cold message are
kept from its last reply. Keep warm waits for the first reply there.

## What it does and does not do

It reads the figures Claude Code already has (`$.session.usage()`), reads the clock, keeps three small values
of its own and draws. No network of its own, no processes, and it never reads your conversation. For a session
opened again it keeps a few numbers per session (when the cache ends, its lifetime, its tokens) in its own
store under `~/.claude/plugins/store/`, for the last 200 sessions.

It sends a request only when you press a button, never by itself, so it costs nothing until then:

| Press | What is sent | What it costs |
| --- | --- | --- |
| Keep warm | one request over the conversation as it was last sent, asking for the single word `ok` | a cache read of the context, 0.1x the input price, plus the few tokens of the request and its reply. A request that misses the cache writes the context again, at 1.25x (5 minute cache) or 2x (1 hour cache): the cost a press is there to avoid, and the toast says when it happened |
| Compact, the second press | `/compact`, as if you typed it | a model request over the whole conversation, like any `/compact`; the mod does not measure it. What it buys is a smaller context for every turn after |

The multipliers are from Anthropic's
[prompt caching docs](https://platform.claude.com/docs/en/build-with-claude/prompt-caching). On a subscription
a press counts against the 5 hour and weekly limits instead of money.

`claude plugin validate .` lists everything the mod can reach:

```text
hooks: session.start, session.measure, ui.render{component=AbovePrompt}
calls: $.clock.after, $.clock.now, $.command.run, $.model.fork, $.session.id, $.session.usage, $.state.get, $.state.set, $.store.delete, $.store.get, $.store.keys, $.store.set, $.ui.resolve, $.ui.toast
```

`$.model.fork` is Keep warm; `$.command.run` runs `/compact` and no other command. The mod never keeps the
cache warm by itself, and its only notifications are the toasts after a press.

## Develop

To run the mod from a working copy instead of an install, name its folder in the `env` block of
`~/.claude/settings.json`; every new session then loads it:

```json
{ "env": { "CLAUDE_CODE_PLUGIN_DIRS": "/absolute/path/to/cache-timer" } }
```

An installed copy sees a change only when `version` in `.claude-plugin/plugin.json` goes up.

The Desktop app runs its own copy of the engine, usually newer than `claude` on PATH. Check with that one:

```bash
CC="$HOME/Library/Application Support/Claude/claude-code-fixed/a/claude.app/Contents/MacOS/claude"
```

```bash
"$CC" plugin validate .
```

```bash
"$CC" plugin test .
```

The tests mount the row through the engine with a clock that only the test moves, and check the texts, the
colours and the bar for each state: warm, about to lapse, cold, no cache yet, no limits; the 70 % and 90 %
thresholds; that the countdown survives a failed reading and picks up new figures after a turn; and the
buttons: when each shows, what a press sends, and what the toast says for each outcome. The tests stand in
for the engine, so a new engine call is also tried once in a real session before it is trusted.

## Limits

- In a session opened again the row shows the figures as they were kept. A cache that is still warm can miss all
  the same if something changed since: another model, other tools, a new Claude Code version.
- The time is the engine's estimate of when the cache entry expires; anything that shortens a lifetime on
  Anthropic's side is not seen.
- While the cache is cold the row re-reads the figures once a minute and at the end of each turn, so after a
  message re-warms the cache it can still say `cold` for up to a minute.
- After a compaction the engine has no context size until the next request: `ctx` leaves the row and comes
  back, smaller, with the next message. In a session opened again the whole row goes until then.
- Compact goes through `/compact` because the apps refuse a mod's direct compaction call (engine 2.1.355:
  "not available in a headless session yet").
- The mods API is early access and changes between Claude Code releases. Written and tested on engine
  2.1.355, tested on 2.1.358; the tests also pass on 2.1.322.
- The look was tuned for the Desktop app. A terminal draws the same row from the same code, unpolished.

## Credit

The idea and the first look come from [iamomiid/cache-countdown](https://github.com/iamomiid/cache-countdown)
(MIT), and so do the two buttons. This is an independent, smaller implementation: it draws the figures the
engine reports and never sends anything on a timer.

## License

[MIT](LICENSE)
