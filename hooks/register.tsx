import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  ModelForkResult,
  Register,
  SessionPromptCache,
  Timer,
} from 'claude-code'

import type { Snap } from '../types'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
// From here down the time left is shown, and read again, by the second.
const BY_SECOND = 5 * MINUTE
// The bar, in every state.
const BLUE = '#4a9ff5'
// Every text of the row: a step under the app's own, like the bar under the prompt.
const SIZE = 'footnote'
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
// A confirming press counts only this long after the press that armed, so a
// double click asks and does not also answer.
const CONFIRM_AFTER = 500
// With less than this left, a Keep warm may reach the API after the cache has lapsed.
const TOO_LATE = 5000
// How many sessions' last figures are kept for when they are opened again.
const KEPT = 200
// What the row means, for whoever presses the glyph at its end.
const NOTE = [
  'Claude caches this conversation for 5 min or 1 h after each request.',
  'Warm: the next message reads it at 2.5-10 % of the input price, depending on the model. Cold: it is written again at 1.25-2x.',
  'Keep warm restarts the clock with one small request. Compact shrinks what is cached.',
]
const DOCS = 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching'

type Tone = 'warning' | 'error' | undefined
// A figure of the row: `ctx 274k`, `5h 7%`. `reset` is filled only once the
// figure is high enough for it to matter.
type Meter = { label: string; value: string; tone: Tone; reset: string }
// `parts` is the lifetime cut into equal stretches, each a whole percent, 0
// to 100, of how much of that stretch is still ahead.
type View = {
  time: string
  parts: number[]
  isCold: boolean
  // The last quarter of the lifetime: a Keep warm is worth its request.
  canWarm: boolean
  note: string
  meters: Meter[]
}

const snap = atom({ plugin: 'cache-timer', key: 'snap' } as const, null)

// True between the two presses of Compact.
const armed = atom({ plugin: 'cache-timer', key: 'armed' } as const, false)
// True from the confirming press until the compacted conversation's figures are in:
// the row says so in the buttons' place.
const compacting = atom({ plugin: 'cache-timer', key: 'compacting' } as const, false)
// True while the note is open under the row.
const info = atom({ plugin: 'cache-timer', key: 'info' } as const, false)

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
async function keep($: EngineInterface, cache: Snap['cache']): Promise<void> {
  const key = `last:${await $.session.id()}`
  const text = key + JSON.stringify(cache)

  if (text !== kept) {
    await $.store.set(key, cache)
    kept = text
  }
}

// A session opened again has no cache figures until its next answer: the ones
// kept from its last one stand in, null where there are none.
async function recall($: EngineInterface): Promise<Snap['cache']> {
  return ((await $.store.get(`last:${await $.session.id()}`)) as Snap['cache'] | undefined) ?? null
}

// ponytail: drops the sessions first seen longest ago, not the ones least used;
// one still in use is written again at its next answer.
async function prune($: EngineInterface): Promise<void> {
  const keys = await $.store.keys()

  for (const key of keys.slice(0, -KEPT)) {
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

function missNote({ causes, tokens: size }: NonNullable<Snap['miss']>): string {
  const known = causes.filter(c => c !== 'unknown' && c !== 'likely_server_side')

  // `tools_changed` reads `tools changed`. Up to: some changes leave the start of the cache whole.
  return known.length > 0
    ? `cache missed: ${known.join(', ').replaceAll('_', ' ')}, up to ${tokens(size)} tokens written again`
    : "cache missed on Anthropic's side or for an unknown reason"
}

// Reads the engine's figures, stores them (the write redraws the row) and
// arms the next reading for the moment the shown time changes. Returns what
// it read, null when the reading failed.
async function refresh($: EngineInterface): Promise<Snap | null> {
  // Cold, or the reading failed: look again in a minute.
  let wait = MINUTE
  let seen: Snap | null = null

  try {
    const [usage, now] = await Promise.all([$.session.usage(), $.clock.now()])
    const live = usage.promptCache
    // No context size: nothing was said yet, or a compaction has replaced what the
    // kept figures are of (`session.compact` itself is not shown to a user's mod).
    const last = live || usage.context.tokens === undefined ? null : await recall($)
    const next: Snap = {
      now,
      cache: live
        ? {
            isWarm: live.isWarm,
            expiresAt: live.expiresAt,
            ttl: live.ttl,
            recacheTokens: live.recacheTokens,
          }
        : last,
      context: usage.context,
      limits: usage.rateLimits,
      isRecalled: last !== null,
      causes: live?.lastMissCauses,
    }
    await update($, snap, was => ({ ...next, miss: missed(was, live) }))
    seen = next

    const left = msLeft(next)

    if (left > 0) {
      // Just past the next change of the shown time: a second or a minute.
      wait = (left % (left <= BY_SECOND ? 1000 : MINUTE)) + 50
    }

    // Last: a store that is locked or full loses the next opening, not the row.
    if (live) {
      await keep($, next.cache)
    }
  } catch {
    // The row keeps its last figures; the timer below tries again.
  }

  timer?.cancel()
  timer = $.clock.after(wait, () => void refresh($))

  return seen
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
  } finally {
    isWarming = false
  }

  $.ui.toast(said)
  await refresh($)
}

// `/compact`, as if typed. The apps run a compaction only inside a turn and
// refuse `$.session.compact` there ("not available in a headless session
// yet", 2.1.355); the command is taken there and in the terminal alike.
async function runCompact($: EngineInterface): Promise<void> {
  let said = 'Conversation compacted'

  try {
    // A good run prints nothing as text; one that could not start says why
    // (`Error: No messages to compact`).
    const { text } = await $.command.run({ command: 'compact' })

    if (text) {
      said = `Compact: ${text}`
    }
  } catch (e) {
    said = `Could not compact: ${why(e)}`
  } finally {
    isCompacting = false
  }

  $.ui.toast(said)
  // No `session.measure` follows a compaction: read the figures here. Only then
  // may a button show again, or it would flash over the old ones.
  await refresh($)
  await update($, compacting, () => false)
}

// A compaction cannot be undone, so the first press only asks: the button
// reads `Confirm?` for five seconds, and a press in that time, from
// half a second on, compacts.
async function compact($: EngineInterface, isArmed: boolean): Promise<void> {
  // `isArmed` is from the draw the press landed on, so both presses of a
  // double click can carry the same one: everything up to the first `await`
  // decides. For half a second after the press that armed, and while a
  // compaction is queued or running, a press does nothing.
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

// 3h41m, 4d16h, 41m.
function span(ms: number): string {
  const minutes = Math.floor(ms / MINUTE) % 60
  const hours = Math.floor(ms / HOUR) % 24
  const days = Math.floor(ms / DAY)

  return days > 0 ? `${days}d${hours}h` : hours > 0 ? `${hours}h${pad(minutes)}m` : `${minutes}m`
}

function share(part: number, whole: number): number {
  return Math.min(100, Math.max(0, Math.round((part / whole) * 100)))
}

function toneOf(percent: number): Tone {
  return percent >= 90 ? 'error' : percent >= 70 ? 'warning' : undefined
}

// Everything the row says, as text; null before the first response.
function view(s: Snap): View | null {
  if (!s.cache) {
    return null
  }

  const left = msLeft(s)
  const isCold = left <= 0
  // The last five minutes of an hour, the last minute of five.
  const isLapsing = !isCold && left <= (s.cache.ttl === '1h' ? 5 * MINUTE : MINUTE)
  const rewrite = s.cache.recacheTokens
  // Ten minutes a part in an hour, a minute a part in five.
  const [count, part] = s.cache.ttl === '1h' ? [6, 10 * MINUTE] : [5, MINUTE]
  const meters: Meter[] = []

  if (s.context.tokens !== undefined) {
    meters.push({
      label: 'ctx',
      value: tokens(s.context.tokens),
      tone: toneOf(s.context.percent ?? 0),
      reset: '',
    })
  }

  for (const limit of s.limits) {
    const resetsIn = limit.resetsAt === undefined ? undefined : Date.parse(limit.resetsAt) - s.now

    // The figure is from the last response: once its window has reset it is stale.
    if (resetsIn !== undefined && !(resetsIn > 0)) {
      continue
    }

    const percent = Math.round(limit.percentUsed)
    const tone = toneOf(percent)
    meters.push({
      // `5h`, `wk`, `wk opus`, `spend limit`.
      label: limit.kind.replace('five_hour', '5h').replace('seven_day', 'wk').replaceAll('_', ' '),
      value: `${percent}%`,
      tone,
      // When a limit resets matters only once it is close.
      reset: tone === undefined || resetsIn === undefined ? '' : span(resetsIn),
    })
  }

  return {
    time: isCold
      ? 'cold'
      : left <= BY_SECOND
        ? `${Math.floor(left / MINUTE)}:${pad(Math.floor(left / 1000) % 60)}`
        : `${Math.floor(left / MINUTE)}m`,
    parts: Array.from({ length: count }, (_, i) => share(left - i * part, part)),
    isCold,
    // 15 minutes of an hour, 1:15 of five: wide enough to be met on purpose.
    // In a session opened again there is no request yet for it to repeat.
    canWarm: !isCold && !s.isRecalled && left <= (count * part) / 4,
    note: isCold
      ? rewrite
        ? `next message rewrites ${s.cache.ttl === '1h' && rewrite >= SUMMED ? 'up to ' : ''}${tokens(rewrite)} tokens`
        : ''
      : isLapsing
        ? 'about to lapse'
        : s.miss
          ? missNote(s.miss)
          : '',
    meters,
  }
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
    const v = s === null ? null : view(s)

    if (e.props.hasSurvey || v === null) {
      return next(e)
    }

    const { Box, Button, Link, Text } = $.ui.resolve(e)
    const isArmed = await read($, armed)
    const isOpen = await read($, info)
    const isRunning = await read($, compacting)
    const ctx = s?.context.tokens ?? 0
    // A button shows only where its press is worth it: never while a turn runs
    // (the turn itself keeps the cache warm, and a compaction would wait for
    // it), Keep warm only in the last quarter of the cache's lifetime - earlier
    // a press buys little, once cold it would write the whole conversation again.
    const canWarm = !e.props.isWorking && !isRunning && v.canWarm
    const canCompact = !e.props.isWorking && !isRunning && ctx >= (v.isCold ? BIG_COLD : BIG)
    // A part of the bar is a coloured Box inside a track: a hairline in the
    // apps, a row of cells in the terminal.
    const isTerminal = e.surface === 'terminal'
    const height = isTerminal ? 1 : 0.2
    const track = isTerminal ? 'userMessageBackground' : 'promptBorder'
    // In the apps the bar is the elastic part of the row: it starts from six
    // cells, so the figures stay on the line for as long as a short bar fits,
    // and it takes whatever the line has free. The terminal keeps its 18 cells.
    const [barWidth, stretch] = isTerminal ? [18, 0] : [6, 1]

    const figures = v.meters.map(m => (
      <Box flexShrink={0} gap="xs">
        <Text size={SIZE} dimColor>
          {m.label}
        </Text>
        <Text size={SIZE} color={m.tone}>
          {m.value}
        </Text>
        {m.reset !== '' && (
          <Text size={SIZE} dimColor>
            {m.reset}
          </Text>
        )}
      </Box>
    ))
    // The glyph wraps together with the last figure, never onto a line of its own.
    const last = figures.pop()
    // A phone is about 26 cells wide: closer together, the figures share a line.
    const apart = e.surface === 'mobile' ? 2 : 'lg'

    // Two groups in a row that wraps: the cache on the left, taking the width
    // between them, the figures at the right edge. The bar fills what is free
    // and gives way first. Too narrow even for a short bar (a side panel, a
    // phone): the figures go under the cache, whole, and the note under the
    // time, the bar and the button. A press on the glyph opens what the row means
    // as lines under it, in the band's own flow: nothing to hover, nothing cut.
    return (
      <Box flexDirection="column" rowGap="xs">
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
                <Text
                  bold
                  tabular
                  size={SIZE}
                  color={v.isCold ? 'inactive' : undefined}
                >
                  {v.time}
                </Text>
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
                {v.parts.map((fill, n) => (
                  <Box key={`track-${n}`} flexGrow={1} height={height} backgroundColor={track}>
                    <Box
                      key={`part-${n}`}
                      width={`${fill}%`}
                      height={height}
                      backgroundColor={BLUE}
                    />
                  </Box>
                ))}
              </Box>
              {isRunning && (
                <Text key="compacting" size={SIZE} dimColor>
                  Compacting…
                </Text>
              )}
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
            {v.note !== '' && (
              <Text size={SIZE} color="inactive">
                {v.note}
              </Text>
            )}
          </Box>
          <Box key="figures" alignItems="center" flexWrap="wrap" columnGap={apart}>
            {figures}
            <Box key="tail" flexShrink={0} alignItems="center" gap={apart}>
              {last}
              <Button
                key="info"
                plain
                dimColor
                label={'\u24D8'}
                onPress={() => update($, info, was => !was)}
              />
            </Box>
          </Box>
        </Box>
        {isOpen && (
          <Box key="note" flexDirection="column">
            {NOTE.map(line => (
              <Text size={SIZE} dimColor>
                {line}
              </Text>
            ))}
            <Link href={DOCS} label="Prompt caching - Anthropic docs" />
          </Box>
        )}
      </Box>
    )
  })
}
