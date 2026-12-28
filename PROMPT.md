Build me a Claude Code mod named `cache-timer`: one quiet row above the prompt that shows how long the prompt
cache stays warm, how big the context is and how much of the rate limits is used, with two buttons, Keep warm
and Compact. Everything below is the exact behaviour I want. Do not add features, settings or dependencies. Where
the engine's types disagree with this text, follow the types and tell me what you changed.

## Before you write

- Load the `plugin-authoring` skill. Look up every name used here in the types file it points to (grep it, do
  not read it whole).
- Create the mod in `~/cache-timer`, not in the folder the skill names: I decide when it is switched on. If that
  folder already exists, ask me for another place.

## Files

- `.claude-plugin/plugin.json`: name `cache-timer`, version `0.1.0`, a one-line description,
  `"types": "./types/index.d.ts"`
- `hooks/hooks.json`: `{ "modules": ["./register.tsx"] }`
- `hooks/register.tsx`: the whole mod
- `types/index.d.ts`: the state contract
- `tests/cache-timer.test.ts`: the tests

State under the plugin name `cache-timer`: `snap` (null at first), `armed` (false), `compacting` (false), `info` (false). `snap` is
`{ now, cache, context, limits, isRecalled }`: the clock reading, then `promptCache` (null when absent), `context` and
`rateLimits` from `$.session.usage()`, and whether they were recalled (see "A session opened again"). The contract may not import, so spell those shapes out in it.

## Reading the figures

`refresh` reads `$.session.usage()` and `$.clock.now()`, stores the snap (the write redraws the row) and arms one
timer with `$.clock.after`, cancelling the one before it. It returns the snap, or null when the reading failed.

- Time left = `expiresAt - now` while `cache.isWarm`, never below 0; otherwise 0, also when `expiresAt` is
  missing. Cold means 0 left.
- Next reading: `left % 1000 + 50` ms when 5 minutes or less are left, `left % 60000 + 50` ms when more, 60 s when
  cold or when the reading failed. A failed reading keeps the last figures and never stops the timer.
- Run it on `session.start` (which also sets `armed` to false, and `compacting` to whether a run is really on: a reload
  loses it), on `session.measure`, and after each button's
  work. Both hooks then return `next(e)`.

## A session opened again

The engine has no `promptCache` until such a session gets its first answer, so the mod keeps its own copy in
`$.store`, under the key `last:<session id>` (`$.session.id()`).

- When `refresh` finds a `promptCache`: after everything else, set that key to its `isWarm`, `expiresAt`, `ttl` and
  `recacheTokens`, but only when they differ from the ones last written.
- When it finds none, but `context.tokens` is known: read the key. Found: that is the cache, with `isRecalled`
  true. Not found: cache is null.
- When `context.tokens` is unknown too: cache is null. Nothing was said yet, or a compaction has replaced the
  conversation the kept figures are of. Do not hook `session.compact`: the engine does not show it to a user's mod.
- On `session.start`, after `refresh`: delete all but the last 200 of `$.store.keys()`.
- A store that fails must never stop the countdown or the row.

## The row

A `ui.render` hook on `{ component: 'AbovePrompt' }`. Return `next(e)` when `e.props.hasSurvey` is true, when
there is no snap, or when its cache is null. Every `Text` has size `footnote`.

Texts, left to right:

1. Time, bold and `tabular`: `58m` (whole minutes, rounded down) above 5 minutes; `4:42` from 5:00 down (seconds
   rounded down); `cold` in colour `inactive`. No colour while warm.
2. Bar: 6 parts of 10 minutes when `ttl` is `1h`, 5 parts of 1 minute when it is `5m`. Part `i` (from 0) is filled
   to `(left - i * part) / part`, as a whole percent from 0 to 100, so it burns down from the right. The fill is
   `#4a9ff5` in every state. The track is `promptBorder`, height 0.2; on the `terminal` surface
   `userMessageBackground`, height 1.
3. Buttons (next section), `variant="secondary"`. While `compacting` is true, neither shows, and a `dimColor` text
   `Compacting…` stands in their place as a direct child of Box head, also while `e.props.isWorking` is true.
4. Note, colour `inactive`, only when there is one: `about to lapse` from 5:00 down in a `1h` cache, from
   1:00 down in a `5m` one; when cold, `next message rewrites 298k tokens` from `recacheTokens`, and nothing if
   that is unknown or 0.
5. Figures, each a label with `dimColor` and a value: `ctx` with the context tokens (left out when unknown), then
   one per rate limit with its rounded percent, `7%`. The label is the kind with `five_hour` turned into `5h`,
   `seven_day` into `wk` and every `_` into a space: `5h`, `wk`, `wk opus`, `spend limit`. A value is coloured `warning` from 70 % and `error` from 90 %, by the
   rounded percent it shows (`ctx` by `context.percent`). A coloured limit is followed by the time until it resets, `dimColor`: `41m`, `3h05m`,
   `4d5h`, rounded down. Leave out a limit whose reset time has passed; a limit without a reset time stays,
   with no time after it.
6. `ⓘ` (U+24D8), a `plain`, `dimColor` button that toggles `info`.

Token counts: `1.2M` from 999500 up (one decimal), `186k` from 1000 up (rounded), the plain number below.

While `info` is true, these lines stand under the row, `dimColor`, followed by a `Link` labelled
`Prompt caching - Anthropic docs` to `https://platform.claude.com/docs/en/build-with-claude/prompt-caching`:

```text
Claude caches this conversation for 5 min or 1 h after each request.
Warm: the next message reads it at about a tenth of the input price. Cold: it is written again at 1.25-2x.
Keep warm restarts the clock with one small request. Compact shrinks what is cached.
```

## Layout

The boxes, with their keys and props. The row wraps, so on a phone the figures go under the cache as one group and
two buttons go under the bar; the bar takes the free width.

```text
Box                flexDirection=column rowGap=xs
  Box row          alignItems=center flexWrap=wrap columnGap=lg
    Box cache      flexGrow=1 flexShrink=1 minWidth=0 alignItems=center flexWrap=wrap columnGap=sm
      Box head     flexGrow=S flexShrink=1 minWidth=0 alignItems=center flexWrap=wrap gap=sm
        Box time   flexShrink=0
        Box bar    width=W flexGrow=S flexShrink=1 minWidth=0 alignItems=center gap=xs
          Box track-0, track-1 ...   flexGrow=1, height and backgroundColor of the track
            Box part-0, part-1 ...   width="<fill>%", same height, backgroundColor of the fill
        Box buttons   flexShrink=0 gap=xs   (only when a button shows)
          Button keep-warm
          Button compact
      Text         the note
    Box figures    alignItems=center flexWrap=wrap columnGap=G
      Box          flexShrink=0 gap=xs   (one per figure except the last)
      Box tail     flexShrink=0 alignItems=center gap=G   (the last figure in its own flexShrink=0 gap=xs Box, then Button info)
  Box note         flexDirection=column   (only while info is true)
```

With no figures, the tail holds only the info button. W is 6 and S is 1; on `terminal` W is 18 and S is 0. G is `lg`; on `mobile` it is 2.

## Keep warm

Shown when `e.props.isWorking` is false, `isRecalled` is false (there is no request to repeat yet), the cache is
warm, and the time left is at most a quarter of its lifetime
(15:00 of an hour, 1:15 of five minutes). A press:

1. Does nothing while a Keep warm request is out or a compaction is queued or running.
2. Calls `refresh` first. Reading failed: toast `Keep warm skipped: the cache could not be read`. Under 5 seconds
   left: toast `Too late to keep warm: the cache has lapsed`. Neither sends a request.
3. Otherwise calls `$.model.fork({ prompt: 'Reply with the single word: ok' })` once, toasts the outcome, then
   calls `refresh`.

| Outcome | Toast |
| --- | --- |
| answered, or reason `empty-reply` | `Cache kept warm: 186k tokens read` (`cache_read_input_tokens`) |
| the same, but more cache tokens written than read | `Keep warm missed the cache: 186k tokens were written again` |
| reason `nothing-to-fork` | `Nothing to keep warm yet` |
| reason `api-error` with error `rate_limit` | `Keep warm hit the usage limit` |
| any other reason | `Keep warm failed: <reason>` |
| the call throws | `Keep warm failed: <message>` |

## Compact

Shown when `e.props.isWorking` is false and the context is 200000 tokens or more, or 20000 or more when the cache is
cold; not when the context size is unknown. A compaction cannot be undone, so it takes two presses.

- First press: sets `armed`, the label turns from `Compact` to `Confirm?`. After 5 seconds it disarms by itself.
- For 500 ms after that press, and while a compaction is queued or running, a press does nothing. Decide this from
  module variables before the first `await`, because both presses of a double click can come from one draw. Time
  the 500 ms with a flag that `$.clock.after` clears.
- Second press: sets `compacting`, clears `armed`, cancels the disarm timer and runs `$.command.run({ command: 'compact' })` once,
  from `$.clock.after(0, ...)`. It rejects when called straight from the press, and `$.session.compact()` is
  refused in the Desktop app.
- Then a toast, and `refresh`: `Conversation compacted`; `Compact: <text>` when the command returned text;
  `Could not compact: <message>` when it threw. After that `refresh`, clear `compacting`.

## Limits

The mod sends a request only on a press, never on a timer. It uses no network or processes, and no files but
its own store. The only calls on `$` are `clock.after`, `clock.now`, `command.run`, `model.fork`, `session.id`,
`session.usage`, `state.get`, `state.set`, `store.delete`, `store.get`, `store.keys`, `store.set`, `ui.resolve` and
`ui.toast`.

## Check it

1. Write tests with a mocked clock for: every state of the row, the edges 5:00, 15:00 and 1:15, the 70 % and 90 %
   colours, each toast above, a double click on Compact, a reading that fails, a store that fails, and
   a session opened again (warm, cold, compacted).
2. Run `claude plugin validate ~/cache-timer` and `claude plugin test ~/cache-timer`. Fix the mod until both pass
   ("passed with warnings" is a pass: leave the notes about a README, licence, icon or author alone), show me the
   output, and check that the `calls:` line lists nothing beyond the calls above.
3. Then ask me before you switch it on: add the folder's absolute path to `CLAUDE_CODE_PLUGIN_DIRS` in the `env`
   block of `~/.claude/settings.json`, keeping every other key and any folder already named there. That file can
   hold secrets, so do not print it.
4. Tell me to open a new session and send one message: the row appears after the first reply.
