import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Snap } from '../types'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
// From here down the time left is shown, and read again, by the second.
const BY_SECOND = 5 * MINUTE
const LABELS: Record<string, string> = { five_hour: '5h', seven_day: 'wk' }

type Tone = 'warning' | 'error' | undefined
// A figure of the row: `ctx 274k`, `5h 7%`. `reset` is filled only once the
// figure is high enough for it to matter.
type Meter = { label: string; value: string; tone: Tone; reset: string }
// `parts` is the lifetime cut into equal stretches, each a whole percent, 0
// to 100, of how much of that stretch is still ahead.
type View = { time: string; parts: number[]; tone: Tone; note: string; meters: Meter[] }

const snap = atom({ plugin: 'cache-timer', key: 'snap' } as const, null)

let timer: Timer | undefined

// Reads the engine's figures, stores them (the write redraws the row) and
// arms the next reading for the moment the shown time changes.
async function refresh($: EngineInterface): Promise<void> {
  // Cold, or the reading failed: look again in a minute.
  let wait = MINUTE

  try {
    const [usage, now] = await Promise.all([$.session.usage(), $.clock.now()])
    const next: Snap = {
      now,
      cache: usage.promptCache ?? null,
      context: usage.context,
      limits: usage.rateLimits,
    }
    await update($, snap, () => next)

    const left = msLeft(next)

    if (left > 0) {
      // Just past the next change of the shown time: a second or a minute.
      wait = (left % (left <= BY_SECOND ? 1000 : MINUTE)) + 50
    }
  } catch {
    // The row keeps its last figures; the timer below tries again.
  }

  timer?.cancel()
  timer = $.clock.after(wait, () => void refresh($))
}

function msLeft({ now, cache }: Snap): number {
  return cache?.isWarm ? Math.max(0, (cache.expiresAt ?? 0) - now) : 0
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function tokens(n: number): string {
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
      label: LABELS[limit.kind] ?? limit.kind,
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
    tone: isCold ? 'error' : isLapsing ? 'warning' : undefined,
    note: isCold
      ? rewrite
        ? `next message rewrites ${tokens(rewrite)} tokens`
        : ''
      : isLapsing
        ? 'about to lapse'
        : '',
    meters,
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await refresh($)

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

    const { Box, Text } = $.ui.resolve(e)
    // A part of the bar is a coloured Box inside a track: a hairline in the
    // apps, a row of cells in the terminal.
    const isTerminal = e.surface === 'terminal'
    const height = isTerminal ? 1 : 0.3
    const track = isTerminal ? 'userMessageBackground' : 'promptBorder'

    // One row that wraps: the time and its short bar on the left, the figures
    // at the right edge (the left group takes the width between them). In a
    // narrow column a figure moves to the next line whole instead of being cut.
    return (
      <Box key="row" alignItems="center" flexWrap="wrap" columnGap="lg">
        <Box flexGrow={1} alignItems="center" flexWrap="wrap" columnGap="sm">
          <Box alignItems="center" gap="sm">
            <Text bold color={v.tone}>
              {v.time}
            </Text>
            <Box width={10} alignItems="center" gap="xs">
              {v.parts.map((fill, n) => (
                <Box flexGrow={1} height={height} backgroundColor={track}>
                  <Box
                    key={`part-${n}`}
                    width={`${fill}%`}
                    height={height}
                    backgroundColor={v.tone ?? 'claude'}
                  />
                </Box>
              ))}
            </Box>
          </Box>
          {v.note !== '' && <Text color={v.tone}>{v.note}</Text>}
        </Box>
        {v.meters.map(m => (
          <Box gap="xs">
            <Text dimColor>{m.label}</Text>
            <Text color={m.tone}>{m.value}</Text>
            {m.reset !== '' && <Text dimColor>{m.reset}</Text>}
          </Box>
        ))}
      </Box>
    )
  })
}
