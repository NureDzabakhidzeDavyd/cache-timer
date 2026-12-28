# Development

One TypeScript file, `hooks/register.tsx`; no dependencies, no build step.

## Run from a folder

Add the folder to `~/.claude/settings.json`, then open a new session:

```json
{ "env": { "CLAUDE_CODE_PLUGIN_DIRS": "/absolute/path/to/cache-timer" } }
```

## Check

The mod needs Claude Code 2.1.333 or newer. The Desktop app has its own engine, usually newer than `claude` in the
terminal: check with that one. On a Mac it is:

```bash
CC="$HOME/Library/Application Support/Claude/claude-code-fixed/a/claude.app/Contents/MacOS/claude"
```

| Command | What it does |
| --- | --- |
| `"$CC" plugin validate .` | Type-checks the mod and lists what it can reach |
| `"$CC" plugin test .` | Runs the tests, on a mocked clock |

The tests stand in for the engine, and it can behave differently: a mod's `session.compact` hook passes them but
never runs in a session, and `$.session.compact()` is refused in the Desktop app. Try every new engine call or hook
once in a real session.

## Release

Raise `version` in `.claude-plugin/plugin.json` with every change to the mod: without it, an update finds nothing.
When the behaviour changes, change [PROMPT.md](../PROMPT.md) too.
