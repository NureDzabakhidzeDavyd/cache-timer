# cache-timer

A Claude Code mod that shows, in one quiet row above the prompt, how long the prompt cache stays warm,
how big the context is and how much of the rate limits is used. Made for the Code tab of the Claude Desktop app.

Warm, about to lapse, cold:

<img src="docs/warm.png" width="780" alt="Warm: 59m, a full bar, ctx 339k, 5h 11%, wk 6%">
<img src="docs/lapsing.png" width="780" alt="About to lapse: 4:42 in the warning colour, half a bar part left">
<img src="docs/cold.png" width="780" alt="Cold: an empty bar and the note 'next message rewrites 186k tokens'">

## Why

Claude Code keeps the conversation in Anthropic's prompt cache for 5 minutes or 1 hour after each request.
While the cache is warm, the next message reads the context cheaply. Once it lapses, the next message pays to
write the whole context to the cache again. The app says this only in a tooltip; this row keeps it in sight,
so the cost of a pause is visible before it is paid.

## What the row shows

- **Time left** until the cache goes cold: whole minutes (`58m`), and minutes and seconds in the last five
  (`3:41`). `cold` once it has lapsed.
- **A short bar** cut into parts: ten minutes each for the 1 hour cache, a minute each for the 5 minute one.
  It burns down from the right, in the theme's own brand colour, so it follows light and dark.
- **A note, only when it matters**: `about to lapse` in the last five minutes of an hour (the last minute of
  five), `next message rewrites 298k tokens` when the cache is cold and the engine knows the size.
- **Figures at the right edge**: `ctx` is the context in tokens; `5h` and `wk` are the 5 hour and weekly rate
  limits. A limit shows when it resets (`2h05m`) only once it is at 70 % or more. A limit whose window has
  already reset is left out until the next response reports it afresh.

Colour is a signal, not decoration: the time and bar turn to the warning colour when the cache is about to
lapse and the time to the error colour when it is cold; a figure turns warning from 70 % and error from 90 %.

In a narrow column (a side panel open) the figures move to the next line whole instead of being cut off.
Before the first reply of a conversation there is nothing to show, and the mod draws nothing.

## What it does and does not do

It reads the figures Claude Code already has (`$.session.usage()`), reads the clock, keeps one value of its own
and draws. No files, no network, no processes, no model requests, so it costs nothing to run.
`claude plugin validate .` lists exactly that:

```text
hooks: session.start, session.measure, ui.render{component=AbovePrompt}
calls: $.clock.after, $.clock.now, $.session.usage, $.state.get, $.state.set, $.ui.resolve
```

It does not keep the cache warm, has no buttons and sends no notifications.

## Load it

Name the folder in the `env` block of `~/.claude/settings.json`; every new session then loads it:

```json
{ "env": { "CLAUDE_CODE_PLUGIN_DIRS": "/absolute/path/to/cache-timer" } }
```

Remove the key to switch the mod off. For one terminal session without touching settings:

```bash
claude --plugin-dir /absolute/path/to/cache-timer
```

## Develop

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
thresholds; and that the countdown survives a failed reading and picks up new figures after a turn.

## Limits

- The time is the engine's estimate of when the cache entry expires; anything that shortens a lifetime on
  Anthropic's side is not seen.
- While the cache is cold the row re-reads the figures once a minute and at the end of each turn, so after a
  message re-warms the cache it can still say `cold` for up to a minute.
- The mods API is early access and changes between Claude Code releases. Written and tested on engine
  2.1.354; the tests also pass on 2.1.322.
- The look was tuned for the Desktop app. A terminal draws the same row from the same code, unpolished.

## Credit

The idea and the first look come from [iamomiid/cache-countdown](https://github.com/iamomiid/cache-countdown)
(MIT). This is an independent, smaller implementation: it only reads and draws the figures the engine reports.
