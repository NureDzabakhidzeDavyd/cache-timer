import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  ModelForkResult,
  Register,
  SessionPromptCache,
  TextProps,
  Timer,
} from 'claude-code'

import type { Cache, Snap } from '../types'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
// From here down the time left is shown, and read again, by the second.
const BY_SECOND = 5 * MINUTE
// The bar, in every state.
const BLUE = '#4a9ff5'
// Keep warm asks for one word: the request is there to read the cache, not for its answer.
const PING = 'Reply with the single word: ok'
// Compact is offered from this many tokens of context, and over a cold cache from
// the smaller number: below it a compaction saves next to nothing.
const BIG = 200_000
const BIG_COLD = 20_000
// From this size on Claude Code may have a summary ready for a cold conversation
// (`idleCompaction`, 1 hour cache): the next message then writes less than all of it.
const SUMMED = 200_000
// A miss of fewer tokens is not worth a note.
const BIG_MISS = 20_000
// A Keep warm that wrote at least this, and over 10 % of all it handled, lost
// part of the cache; less is only the newest answer.
const PART_LOST = 10_000
// How long an armed Compact waits for its second press.
const ARMED_FOR = 5000
// A confirming press counts only this long after the one that armed: a double click only asks.
const CONFIRM_AFTER = 500
// With less than this left, a Keep warm may reach the API after the cache has lapsed.
const TOO_LATE = 5000
// How many sessions' last figures are kept for when they are opened again.
const KEPT = 200

const snap = atom({ plugin: 'cache-timer', key: 'snap' } as const, null)
// True between the two presses of Compact.
const armed = atom({ plugin: 'cache-timer', key: 'armed' } as const, false)
// True from the confirming press until the compacted conversation's figures are in.
const compacting = atom({ plugin: 'cache-timer', key: 'compacting' } as const, false)

let timer: Timer | undefined
let disarm: Timer | undefined
// True while a Keep warm request is out: a second press makes no second one.
let isWarming = false
// True from the confirming press until `/compact` has run: no second one is queued.
let isCompacting = false
// True for the first half second after Compact was armed.
let isTooSoon = false
// What `keep` last wrote, so that an unchanged reading writes nothing.
let kept = ''

function why(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

// Keeps the cache's figures for the next time this session is opened.
async function keep($: EngineInterface, cache: Cache): Promise<void> {
  const key = `last:${await $.session.id()}`
  const text = key + JSON.stringify(cache)

  if (text !== kept) {
    await $.store.set(key, cache)
    kept = text
  }
}

// What `keep` wrote: a session opened again has no cache figures until its next answer.
async function recall($: EngineInterface): Promise<Cache | null> {
  return ((await $.store.get(`last:${await $.session.id()}`)) as Cache | undefined) ?? null
}

// ponytail: drops the sessions first seen longest ago, not the ones least used;
// one still in use is written again at its next answer.
async function prune($: EngineInterface): Promise<void> {
  for (const key of (await $.store.keys()).slice(0, -KEPT)) {
    await $.store.delete(key)
  }
}

// The miss to tell of. The engine's list stays filled after a miss, so a new one
// shows as another list; the same causes twice in a row cannot be told apart.
function missed(was: Snap | null, live: SessionPromptCache | undefined): Snap['miss'] {
  const causes = live?.lastMissCauses ?? []

  if (was === null || causes.join() === (was.causes ?? []).join()) {
    return was?.miss
  }

  // The row already said `cold` (the engine names a change before an expiry, so the
  // list alone does not tell), or the conversation was compacted: no surprise.
  const isForetold =
    msLeft(was) <= 0 ||
    causes.some(c => c.startsWith('ttl_expired') || c === 'messages_rewritten')
  const size = live?.recacheTokens ?? 0

  return causes.length === 0 || isForetold || size < BIG_MISS ? undefined : { causes, tokens: size }
}

// Reads the engine's figures, stores them (the write redraws the row) and
// arms the next reading for the moment the shown time changes. Returns what
// it read, null when the reading failed.
async function refresh($: EngineInterface): Promise<Snap | null> {
  // Cold, or the reading failed: look again in a minute.
  let wait = MINUTE

  try {
    const [usage, now] = await Promise.all([$.session.usage(), $.clock.now()])
    const live = usage.promptCache
    // No context size: nothing was said yet, or a compaction has replaced what the
    // kept figures are of (`session.compact` itself is not shown to a user's mod).
    const last = live || usage.context.tokens === undefined ? null : await recall($)
    const cache = live
      ? {
          isWarm: live.isWarm,
          expiresAt: live.expiresAt,
          ttl: live.ttl,
          recacheTokens: live.recacheTokens,
        }
      : last
    const next: Snap = {
      now,
      cache,
      context: usage.context,
      limits: usage.rateLimits,
      isRecalled: last !== null,
      causes: live?.lastMissCauses,
    }
    await update($, snap, was => ({ ...next, miss: missed(was, live) }))

    const left = msLeft(next)

    if (left > 0) {
      // Just past the next change of the shown time: a second or a minute.
      wait = (left % (left <= BY_SECOND ? 1000 : MINUTE)) + 50
    }

    if (live && cache) {
      // A store that is locked or full loses the next opening, not the row.
      await keep($, cache).catch(() => {})
    }

    return next
  } catch {
    // The row keeps its last figures; the timer below tries again.
    return null
  } finally {
    timer?.cancel()
    timer = $.clock.after(wait, () => void refresh($))
  }
}

// What a Keep warm press came to, as its toast says it.
function warmed(r: ModelForkResult): string {
  if (r.isAnswered || r.reason === 'empty-reply') {
    const { cache_read_input_tokens: read, cache_creation_input_tokens: written } = r.usage

    if (written > read) {
      return `Keep warm missed the cache: ${tokens(written)} tokens were written again`
    }

    // A hit writes the request itself and the last answer.
    return written >= PART_LOST && written > (read + written) / 10
      ? `Cache partly lost: ${tokens(read)} tokens read, ${tokens(written)} written again`
      : `Cache kept warm: ${tokens(read)} tokens read`
  }

  if (r.reason === 'nothing-to-fork') {
    return 'Nothing to keep warm yet'
  }

  return r.reason === 'api-error' && r.error === 'rate_limit'
    ? 'Keep warm hit the usage limit'
    : `Keep warm failed: ${r.reason}`
}

// One small request over the conversation as it was last sent: the cache
// serves it, and a read starts the cache's lifetime again.
async function keepWarm($: EngineInterface): Promise<void> {
  // A compaction is about to replace the conversation: reading it buys nothing.
  if (isWarming || isCompacting) {
    return
  }

  isWarming = true
  let said: string

  try {
    // The row can be behind (a reading that failed, a Mac that slept), and a
    // request over a lapsed cache writes the whole conversation again: look first.
    const now = await refresh($)

    said =
      now === null
        ? 'Keep warm skipped: the cache could not be read'
        : msLeft(now) < TOO_LATE
          ? 'Too late to keep warm: the cache has lapsed'
          : warmed(await $.model.fork({ prompt: PING }))
  } catch (e) {
    said = `Keep warm failed: ${why(e)}`
  }

  isWarming = false
  $.ui.toast(said)
  await refresh($)
}

// `/compact`, as if typed: the apps refuse `$.session.compact` ("not available in
// a headless session yet", 2.1.355) and take the command, as the terminal does.
async function runCompact($: EngineInterface): Promise<void> {
  let said: string

  try {
    // A good run prints nothing as text; one that could not start says why
    // (`Error: No messages to compact`).
    const { text } = await $.command.run({ command: 'compact' })
    said = text ? `Compact: ${text}` : 'Conversation compacted'
  } catch (e) {
    said = `Could not compact: ${why(e)}`
  }

  isCompacting = false
  $.ui.toast(said)
  // No `session.measure` follows a compaction: read the figures here. Only then
  // may a button show again, or it would flash over the old ones.
  await refresh($)
  await update($, compacting, () => false)
}

// A compaction cannot be undone, so the first press only asks (`Confirm?`).
async function compact($: EngineInterface, isArmed: boolean): Promise<void> {
  // `isArmed` is from the draw the press landed on, so both presses of a double
  // click can carry the same one: everything up to the first `await` decides.
  if (isCompacting || isTooSoon) {
    return
  }

  disarm?.cancel()

  if (isArmed) {
    isCompacting = true
    // From a timer, not from the press itself: `$.command.run` rejects inside
    // a hook the engine is waiting on.
    $.clock.after(0, () => void runCompact($))
    // Before `armed` below: the button goes straight from `Confirm?` to the text.
    await update($, compacting, () => true)
  } else {
    disarm = $.clock.after(ARMED_FOR, () => void update($, armed, () => false))
    isTooSoon = true
    $.clock.after(CONFIRM_AFTER, () => {
      isTooSoon = false
    })
  }

  await update($, armed, () => !isArmed)
}

function msLeft({ now, cache }: Snap): number {
  return cache?.isWarm ? Math.max(0, (cache.expiresAt ?? 0) - now) : 0
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function tokens(n: number): string {
  // From where the thousands would round to `1000k`.
  if (n >= 999_500) {
    return `${(n / 1_000_000).toFixed(1)}M`
  }

  return n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`
}

// 58m, 4:42, cold.
function countdown(left: number): string {
  if (left <= 0) {
    return 'cold'
  }

  const minutes = Math.floor(left / MINUTE)

  return left <= BY_SECOND ? `${minutes}:${pad(Math.floor(left / 1000) % 60)}` : `${minutes}m`
}

// 3h41m, 4d16h, 41m.
function span(ms: number): string {
  const minutes = Math.floor(ms / MINUTE) % 60
  const hours = Math.floor(ms / HOUR) % 24
  const days = Math.floor(ms / DAY)

  return days > 0 ? `${days}d${hours}h` : hours > 0 ? `${hours}h${pad(minutes)}m` : `${minutes}m`
}

function toneOf(percent: number): 'warning' | 'error' | undefined {
  return percent >= 90 ? 'error' : percent >= 70 ? 'warning' : undefined
}

// What the row adds in words; empty while all is well.
function noteOf({ ttl, recacheTokens: rewrite }: Cache, left: number, miss: Snap['miss']): string {
  if (left <= 0) {
    const upTo = ttl === '1h' && rewrite && rewrite >= SUMMED ? 'up to ' : ''

    return rewrite ? `next message rewrites ${upTo}${tokens(rewrite)} tokens` : ''
  }

  if (left <= (ttl === '1h' ? 5 * MINUTE : MINUTE)) {
    return 'about to lapse'
  }

  if (!miss) {
    return ''
  }

  const known = miss.causes.filter(c => c !== 'unknown' && c !== 'likely_server_side')

  if (known.length === 0) {
    return "cache missed on Anthropic's side or for an unknown reason"
  }

  // `tools_changed` reads `tools changed`. Up to: some changes leave the start of the cache whole.
  const causes = known.join(', ').replaceAll('_', ' ')

  return `cache missed: ${causes}, up to ${tokens(miss.tokens)} tokens written again`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // A reload keeps the state and drops the timer that would disarm it.
    await update($, armed, () => false)
    // Likewise a run cut off by the reload would never clear its text.
    await update($, compacting, () => isCompacting)
    await refresh($)
    await prune($).catch(() => {})

    return next(e)
  })

  // A new turn of the conversation: the last one's miss has been told.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      await update($, snap, was => was && { ...was, miss: undefined })
    }

    return next(e)
  })

  // Fires after each main turn and when a rate limit moves: the figures changed.
  on('session.measure', async ($, e, next) => {
    await refresh($)

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const s = await read($, snap)

    if (e.props.hasSurvey || !s?.cache) {
      return next(e)
    }

    const { Box, Button, Text } = $.ui.resolve(e)
    const isArmed = await read($, armed)
    const isRunning = await read($, compacting)
    const left = msLeft(s)
    const note = noteOf(s.cache, left, s.miss)
    const { tokens: ctx, percent = 0 } = s.context
    // Ten minutes a part of the bar in an hour, a minute a part in five.
    const [count, part] = s.cache.ttl === '1h' ? [6, 10 * MINUTE] : [5, MINUTE]
    // A button shows only where its press is worth it: never while a turn runs (the
    // turn itself keeps the cache warm, and a compaction would wait for it).
    const isIdle = !e.props.isWorking && !isRunning
    // The last quarter of the lifetime: earlier a press buys little, once cold it would write
    // the whole conversation again. A session opened again has no request yet to repeat.
    const canWarm = isIdle && !s.isRecalled && left > 0 && left <= (count * part) / 4
    const canCompact = isIdle && (ctx ?? 0) >= (left > 0 ? BIG : BIG_COLD)
    // A part of the bar is a coloured Box inside a track: a hairline in the
    // apps, a row of cells in the terminal.
    const isTerminal = e.surface === 'terminal'
    const height = isTerminal ? 1 : 0.2
    const track = isTerminal ? 'userMessageBackground' : 'promptBorder'
    // In the apps the bar starts from six cells and takes whatever the line has
    // free, so the figures leave the line last. The terminal keeps its 18 cells.
    const [barWidth, stretch] = isTerminal ? [18, 0] : [6, 1]

    // Every text of the row: a step under the app's own, like the bar under the prompt.
    const text = (words: string, look: TextProps) => (
      <Text size="footnote" {...look}>
        {words}
      </Text>
    )
    const figure = (label: string, value: string, color: TextProps['color'], reset = '') => (
      <Box flexShrink={0} gap="xs">
        {text(label, { dimColor: true })}
        {text(value, { color })}
        {reset !== '' && text(reset, { dimColor: true })}
      </Box>
    )
    const limits = s.limits.map(({ kind, percentUsed, resetsAt }) => {
      const resetsIn = resetsAt === undefined ? Infinity : Date.parse(resetsAt) - s.now
      const used = Math.round(percentUsed)
      const tone = toneOf(used)
      // `5h`, `wk`, `wk opus`, `spend limit`.
      const label = kind.replace('five_hour', '5h').replace('seven_day', 'wk').replaceAll('_', ' ')
      // When a limit resets matters only once it is close.
      const reset = tone && resetsIn < Infinity ? span(resetsIn) : ''

      // The figure is from the last response: once its window has reset it is stale.
      return resetsIn > 0 && figure(label, `${used}%`, tone, reset)
    })

    // Two groups in a row that wraps: the cache on the left, taking the width
    // between them, the figures at the right edge. Too narrow even for a short bar
    // (a side panel, a phone): the figures go under the cache, whole, and the note
    // under the time, the bar and the buttons.
    return (
      <Box key="row" alignItems="center" flexWrap="wrap" columnGap="lg">
        <Box
          key="cache"
          flexGrow={1}
          flexShrink={1}
          minWidth={0}
          alignItems="center"
          flexWrap="wrap"
          columnGap="sm"
        >
          <Box
            key="head"
            flexGrow={stretch}
            flexShrink={1}
            minWidth={0}
            alignItems="center"
            // Two buttons on a phone: they go under the bar instead of squeezing it out.
            flexWrap="wrap"
            gap="sm"
          >
            <Box key="time" flexShrink={0}>
              {/* Digits of one width: the row does not twitch as the seconds change. */}
              {text(countdown(left), {
                bold: true,
                tabular: true,
                color: left > 0 ? undefined : 'inactive',
              })}
            </Box>
            <Box
              key="bar"
              width={barWidth}
              flexGrow={stretch}
              flexShrink={1}
              minWidth={0}
              alignItems="center"
              gap="xs"
            >
              {Array.from({ length: count }, (_, n) => {
                // How much of this stretch of the lifetime is still ahead.
                const ahead = Math.min(1, Math.max(0, (left - n * part) / part))

                return (
                  <Box key={`track-${n}`} flexGrow={1} height={height} backgroundColor={track}>
                    <Box
                      key={`part-${n}`}
                      width={`${Math.round(ahead * 100)}%`}
                      height={height}
                      backgroundColor={BLUE}
                    />
                  </Box>
                )
              })}
            </Box>
            {isRunning && text('Compacting…', { dimColor: true })}
            {(canWarm || canCompact) && (
              <Box key="buttons" flexShrink={0} gap="xs">
                {canWarm && (
                  <Button
                    key="keep-warm"
                    variant="secondary"
                    label="Keep warm"
                    onPress={() => keepWarm($)}
                  />
                )}
                {canCompact && (
                  <Button
                    key="compact"
                    variant="secondary"
                    // A word as wide as `Compact`: nothing in the row moves between the two presses.
                    label={isArmed ? 'Confirm?' : 'Compact'}
                    onPress={() => compact($, isArmed)}
                  />
                )}
              </Box>
            )}
          </Box>
          {note !== '' && text(note, { color: 'inactive' })}
        </Box>
        <Box
          key="figures"
          alignItems="center"
          flexWrap="wrap"
          // A phone is about 26 cells wide: closer together, the figures share a line.
          columnGap={e.surface === 'mobile' ? 2 : 'lg'}
        >
          {ctx !== undefined && figure('ctx', tokens(ctx), toneOf(percent))}
          {limits}
        </Box>
      </Box>
    )
  })
}
