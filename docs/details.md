# Details and limits

<img src="warm.png" width="780" alt="Warm, light theme: 58m, a bar across the row, ctx 183k, 5h 4%, wk 13%, and the note open under it with its link to the docs">

## Keep warm

Shows only while Claude is not working. It asks Claude for the single word `ok` over the conversation as it was last
sent; reading the cache restarts its lifetime. A message says how it went:

| Message | Meaning |
| --- | --- |
| `Cache kept warm: 186k tokens read` | It worked |
| `Keep warm missed the cache: 186k tokens were written again` | The cache was already gone: the context was written again at 1.25x (5 minute cache) or 2x (1 hour) |
| `Too late to keep warm: the cache has lapsed` | Under 5 seconds left or cold: nothing was sent |
| `Keep warm skipped: the cache could not be read` | The time left is unknown: nothing was sent |
| `Nothing to keep warm yet` | No request in this session to repeat yet |
| `Keep warm hit the usage limit` | You are out of usage |
| `Keep warm failed: ...` | Anything else, with the reason |

It is hidden while a compaction runs.

## Compact

Shows only while Claude is not working, from 200k tokens of context, or from 20k once the cache is cold. A compaction
cannot be undone, so the first press asks (`Confirm?`, for 5
seconds) and the second runs `/compact`. A double click does not count as two presses: the second one is accepted
after half a second. While it runs, `Compacting…` stands in the buttons' place.

## Rate limits

A limit shows when it resets (`2h05m`) only from 70 % up. A limit whose window has already reset is hidden until the
next reply. A model's own weekly limit reads `wk opus`.

## A session opened again

The time and the cost of a cold message are there before you type. Keep warm waits for the first reply. After a
compaction the row is hidden until the next reply.

## Permissions

`claude plugin validate .` lists everything the mod can reach:

| Call | Used for |
| --- | --- |
| `session.usage`, `clock.now`, `clock.after` | Reading the figures and the time |
| `model.fork` | Keep warm |
| `command.run` | `/compact`, no other command |
| `session.id`, `store.*` | The last cache time of the last 200 sessions, under `~/.claude/plugins/store/` |
| `state.*`, `ui.*` | Drawing the row and its messages |

## Known limits

- The time is Claude Code's estimate. Anthropic can drop a cache entry earlier.
- In a session opened again, a cache shown as warm can still miss if the model, the tools or the Claude Code version
  changed since.
- After a message warms a cold cache again, the row can say `cold` for up to a minute.
- After a compaction `ctx` is hidden until the next reply.
- On older versions (2.1.322) all mods share one row above the prompt, so this one can hide another mod's. On 2.1.358
  each mod has its own.
- The look is tuned for the Desktop app. The terminal draws the same row, less polished.
- Mods are early access and can break with a Claude Code release. Tested on 2.1.322 and 2.1.358.

Prices are from Anthropic's
[prompt caching docs](https://platform.claude.com/docs/en/build-with-claude/prompt-caching).
