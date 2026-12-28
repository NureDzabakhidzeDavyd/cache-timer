# cache-timer

A Claude Code mod (a small extension of Claude's own interface) that draws one row above the prompt in the
Desktop app's Code tab: time until the prompt cache goes cold, context size and the rate limits.

Stack: one hooks module in TypeScript/TSX (`hooks/register.tsx`), compiled by the Claude Code engine itself.
No dependencies, no build step. State contract in `types/index.d.ts`.

## Run
The mod runs on the Desktop app's own engine, which is newer than `claude` on PATH - use it for every check:

    CC="$HOME/Library/Application Support/Claude/claude-code-fixed/a/claude.app/Contents/MacOS/claude"
    "$CC" plugin validate .   # what the module hooks and calls; nothing may be refused
    "$CC" plugin test .       # tests/*.test.ts

Loaded into every session by `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json`
(remove the key to switch the mod off). A Desktop session reads the folder when it starts: look at a change
in a new session.

Others install it from this repository (`.claude-plugin/marketplace.json`): raise `version` in
`.claude-plugin/plugin.json` with every change to the mod, or their update finds nothing.

Before editing, load the `plugin-authoring` skill: it names the API types file of the running engine and the examples.
The mods API is early access and changes between releases.

Personal project: no work repos, tools or data.
