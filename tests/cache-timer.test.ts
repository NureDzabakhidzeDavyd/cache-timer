import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type {
  CommandRunResult,
  ModelForkResult,
  On,
  SessionMeasureInput,
  SessionUsage,
} from 'claude-code'

const START = 1_700_000_000_000
const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const BAND = {
  plugin: 'cache-timer',
  component: 'AbovePrompt',
  surface: 'desktop',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

// What the engine raises `session.measure` with after a turn.
const TURN_ENDED = {
  context: { window: 1_000_000 },
  rateLimits: [],
  changed: ['promptCache'],
} satisfies SessionMeasureInput

type Figures = Pick<SessionUsage, 'promptCache'> & Partial<SessionUsage>

// The hooks here stand for the engine: its clock, its figures, and the band
// it draws where the mod draws nothing. Then the session starts.
// `figures` as a function is asked at every reading, and may throw.
// `stored` is what the mod's own store holds, from earlier sessions too; null
// is a store that cannot be reached.
async function start(
  $: Engine,
  on: On,
  figures: Figures | (() => Figures),
  stored: Map<string, unknown> | null = new Map(),
) {
  const clock = mock.clock(on, { now: START })
  const locked = { deny: 'locked' }
  on('store.get', (_$, e) => (stored ? { value: stored.get(e.key) } : locked))
  on('store.keys', () => (stored ? { value: [...stored.keys()] } : locked))
  on('store.set', (_$, e) => (stored ? { value: void stored.set(e.key, e.value) } : locked))
  on('store.delete', (_$, e) => (stored ? { value: void stored.delete(e.key) } : locked))
  on('session.id', () => ({ value: 's1' }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('session.usage', () => ({
    value: {
      startedAt: START,
      context: { window: 1_000_000 },
      rateLimits: [],
      ...(typeof figures === 'function' ? figures() : figures),
    },
  }))
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return Text({ children: ['empty band'] })
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  return clock
}

const warm = (ttl: '5m' | '1h', left: number) =>
  ({ isWarm: true, expiresAt: START + left, ttl }) as const

type Mounted = Awaited<ReturnType<Engine['ui']['mount']>>

// The text is there and has no colour of its own.
async function expectPlain(ui: Pick<Mounted, 'find'>, text: RegExp) {
  const found = await ui.find({ type: 'Text', text })

  expect(found).toBeDefined()
  expect(found?.props.color).toBeUndefined()
}

// Every text the row draws is a step smaller than the app's own text.
async function expectSmall(ui: Pick<Mounted, 'findAll'>) {
  // Engine 2.1.355 lists the stand-in band of `start()` next to the mod's row.
  const texts = (await ui.findAll({ type: 'Text' })).filter(t => t.text !== 'empty band')

  expect(texts.length).toBeGreaterThan(0)
  expect(texts.filter(t => t.props.size !== 'footnote').map(t => t.text)).toEqual([])
}

test('warm: whole minutes left, nothing coloured, nothing else said', async ($, on) => {
  await start($, on, { promptCache: warm('1h', 52 * MINUTE + 30 * SECOND) })
  const ui = await $.ui.mount(BAND)

  await expectPlain(ui, /^52m$/)
  // One row that wraps: a narrow column moves a figure down instead of cutting it.
  expect((await ui.find({ key: 'row' }))?.props.flexWrap).toBe('wrap')
  // The lifetime's name and the note are left out while all is well.
  expect(await ui.find({ type: 'Text', text: /^1h$|about to lapse|rewrites/ })).toBeUndefined()
  await ui.unmount()
})

test('about to lapse: the last five minutes of an hour, by the second', async ($, on) => {
  await start($, on, { promptCache: warm('1h', 3 * MINUTE + 41 * SECOND) })
  const ui = await $.ui.mount(BAND)

  await expectPlain(ui, /^3:41$/)
  expect((await ui.find({ type: 'Text', text: /^about to lapse$/ }))?.props.color).toBe('inactive')
  await ui.unmount()
})

test('about to lapse: only the last minute of the 5 minute lifetime', async ($, on) => {
  const clock = await start($, on, { promptCache: warm('5m', 3 * MINUTE) })
  const early = await $.ui.mount(BAND)

  await expectPlain(early, /^3:00$/)
  expect(await early.find({ type: 'Text', text: /about to lapse/ })).toBeUndefined()
  // Five parts, a minute each: three still whole, two burnt.
  expect((await early.find({ key: 'part-2' }))?.props.width).toBe('100%')
  expect((await early.find({ key: 'part-3' }))?.props.width).toBe('0%')
  expect(await early.find({ key: 'part-4' })).toBeDefined()
  expect(await early.find({ key: 'part-5' })).toBeUndefined()
  await early.unmount()

  // Not yet with a second more than a minute left.
  await clock.advance(MINUTE + 59 * SECOND)
  const before = await $.ui.mount(BAND)

  await expectPlain(before, /^1:01$/)
  expect(await before.find({ type: 'Text', text: /about to lapse/ })).toBeUndefined()
  await before.unmount()

  await clock.advance(11 * SECOND)
  const late = await $.ui.mount(BAND)

  await expectPlain(late, /^0:50$/)
  expect(await late.find({ type: 'Text', text: /^about to lapse$/ })).toBeDefined()
  await late.unmount()
})

test('cold: says so and what the next message rewrites', async ($, on) => {
  await start($, on, {
    promptCache: {
      isWarm: false,
      expiresAt: START + 30 * MINUTE,
      ttl: '1h',
      recacheTokens: 120_000,
    },
  })
  const ui = await $.ui.mount(BAND)

  expect((await ui.find({ type: 'Text', text: /^cold$/ }))?.props.color).toBe('inactive')
  expect(
    await ui.find({ type: 'Text', text: /^next message rewrites 120k tokens$/ }),
  ).toBeDefined()
  await expectSmall(ui)
  await ui.unmount()
})

test('the time counts down by itself and ends cold', async ($, on) => {
  const clock = await start($, on, { promptCache: warm('1h', 52 * MINUTE + 30 * SECOND) })

  // 52:30 left: the shown minute changes 30 seconds on, not a whole minute on.
  await clock.advance(31 * SECOND)
  const later = await $.ui.mount(BAND)
  expect(await later.find({ type: 'Text', text: /^51m$/ })).toBeDefined()
  await later.unmount()

  await clock.advance(52 * MINUTE)
  const lapsed = await $.ui.mount(BAND)
  expect((await lapsed.find({ type: 'Text', text: /^cold$/ }))?.props.color).toBe('inactive')
  // The engine gave no size to rewrite: no note.
  expect(await lapsed.find({ type: 'Text', text: /rewrites/ })).toBeUndefined()
  await lapsed.unmount()
})

test('the last five minutes of an hour start at 5:00 sharp', async ($, on) => {
  let cache = warm('1h', 5 * MINUTE + SECOND)
  const clock = await start($, on, () => ({ promptCache: cache }))
  const before = await $.ui.mount(BAND)

  await expectPlain(before, /^5m$/)
  expect(await before.find({ type: 'Text', text: /about to lapse/ })).toBeUndefined()
  await before.unmount()

  cache = warm('1h', 5 * MINUTE)
  await $.session.measure(TURN_ENDED)
  const sharp = await $.ui.mount(BAND)
  await expectPlain(sharp, /^5:00$/)
  expect(await sharp.find({ type: 'Text', text: /^about to lapse$/ })).toBeDefined()
  await sharp.unmount()

  // From here the time is read again every second.
  await clock.advance(SECOND + 100)
  const after = await $.ui.mount(BAND)
  expect(await after.find({ type: 'Text', text: /^4:58$/ })).toBeDefined()
  await after.unmount()
})

test('a reading that fails does not stop the countdown', async ($, on) => {
  let readings = 0
  const clock = await start($, on, () => {
    readings += 1

    if (readings === 2) {
      throw new Error('no figures this time')
    }

    return { promptCache: warm('1h', 10 * MINUTE + 30 * SECOND) }
  })

  await clock.advance(30 * MINUTE)
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /^cold$/ })).toBeDefined()
  await ui.unmount()
})

test('after a turn the row shows the new figures at once, on one timer', async ($, on) => {
  let readings = 0
  let cache: Figures['promptCache'] = { isWarm: false, ttl: '1h', recacheTokens: 120_000 }
  const clock = await start($, on, () => {
    readings += 1

    return { promptCache: cache }
  })

  cache = warm('1h', 60 * MINUTE)
  expect(await $.session.measure(TURN_ENDED)).toEqual({ changed: ['promptCache'] })

  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /^60m$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^cold$|rewrites/ })).toBeUndefined()
  await ui.unmount()

  // The start, the turn, then one timer: 50 ms on (60m -> 59m) and a minute
  // after that. The cold timer the turn replaced would add readings of its own.
  await clock.advance(61 * SECOND)
  expect(readings).toBe(4)
})

test('cold: the row looks again every minute and sees a cache warmed since', async ($, on) => {
  let cache: Figures['promptCache'] = { isWarm: false, ttl: '1h' }
  const clock = await start($, on, () => ({ promptCache: cache }))

  cache = warm('1h', 60 * MINUTE)
  await clock.advance(MINUTE + SECOND)
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /^58m$/ })).toBeDefined()
  await ui.unmount()
})

test('a survey in the band: the mod stays out of it', async ($, on) => {
  await start($, on, { promptCache: warm('1h', 52 * MINUTE) })
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true } })

  expect(await ui.find({ type: 'Text', text: /^empty band$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^52m$/ })).toBeUndefined()
  await ui.unmount()
})

test('figures: context in tokens, each limit as its share; a reset time only when close', async ($, on) => {
  await start($, on, {
    promptCache: warm('1h', 52 * MINUTE),
    context: { tokens: 212_600, window: 1_000_000, percent: 21 },
    rateLimits: [
      {
        kind: 'five_hour',
        percentUsed: 74,
        resetsAt: new Date(START + 3 * HOUR + 41 * MINUTE).toISOString(),
      },
      {
        kind: 'seven_day',
        percentUsed: 92,
        resetsAt: new Date(START + 4 * 24 * HOUR + 16 * HOUR).toISOString(),
      },
      {
        kind: 'seven_day_fable',
        percentUsed: 12.4,
        resetsAt: new Date(START + 2 * HOUR + 5 * MINUTE).toISOString(),
      },
      { kind: 'spend_limit', percentUsed: 3 },
    ],
  })
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: /^ctx$/ })).toBeDefined()
  await expectPlain(ui, /^213k$/)
  expect(await ui.find({ type: 'Text', text: /^5h$/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^74%$/ }))?.props.color).toBe('warning')
  expect(await ui.find({ type: 'Text', text: /^3h41m$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^wk$/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^92%$/ }))?.props.color).toBe('error')
  expect(await ui.find({ type: 'Text', text: /^4d16h$/ })).toBeDefined()
  // A model's own week, and any window the mod does not know, read as words.
  expect(await ui.find({ type: 'Text', text: /^wk fable$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^spend limit$/ })).toBeDefined()
  await expectPlain(ui, /^12%$/)
  // Far from its limit: no reset time, and never the context's percent.
  expect(await ui.find({ type: 'Text', text: /^2h05m$|^21%$/ })).toBeUndefined()
  await ui.unmount()
})

test('limits: the colour follows the percent shown; a window that has reset is left out', async ($, on) => {
  const at = (ms: number) => new Date(START + ms).toISOString()
  await start($, on, {
    promptCache: warm('1h', 52 * MINUTE),
    rateLimits: [
      { kind: 'five_hour', percentUsed: 69.5, resetsAt: at(2 * HOUR + 5 * MINUTE) },
      { kind: 'seven_day', percentUsed: 89.5 },
      { kind: 'seven_day_opus', percentUsed: 69.4, resetsAt: at(HOUR + 7 * MINUTE) },
      { kind: 'seven_day_fable', percentUsed: 89.4 },
      { kind: 'stale', percentUsed: 97, resetsAt: at(-HOUR) },
    ],
  })
  const ui = await $.ui.mount(BAND)

  expect((await ui.find({ type: 'Text', text: /^70%$/ }))?.props.color).toBe('warning')
  expect(await ui.find({ type: 'Text', text: /^2h05m$/ })).toBeDefined()
  await expectSmall(ui)
  expect((await ui.find({ type: 'Text', text: /^90%$/ }))?.props.color).toBe('error')
  await expectPlain(ui, /^69%$/)
  expect(await ui.find({ type: 'Text', text: /^1h07m$/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^89%$/ }))?.props.color).toBe('warning')
  expect(await ui.find({ type: 'Text', text: /^stale$|^97%$/ })).toBeUndefined()
  await ui.unmount()
})

test('a context window close to full is coloured like a limit', async ($, on) => {
  await start($, on, {
    promptCache: warm('1h', 52 * MINUTE),
    context: { tokens: 950_000, window: 1_000_000, percent: 95 },
  })
  const ui = await $.ui.mount(BAND)

  expect((await ui.find({ type: 'Text', text: /^950k$/ }))?.props.color).toBe('error')
  await ui.unmount()
})

test('token counts: thousands up to a million, then millions', async ($, on) => {
  let size = 999_499
  await start($, on, () => ({
    promptCache: warm('1h', 52 * MINUTE),
    context: { tokens: size, window: 2_000_000 },
  }))

  for (const [n, text] of [[999_499, /^999k$/], [999_500, /^1\.0M$/], [1_240_000, /^1\.2M$/]] as const) {
    size = n
    await $.session.measure(TURN_ENDED)
    const ui = await $.ui.mount(BAND)
    expect(await ui.find({ type: 'Text', text })).toBeDefined()
    await ui.unmount()
  }
})

test('the bar: six parts of ten minutes, burning down from the right', async ($, on) => {
  const clock = await start($, on, {
    promptCache: warm('1h', 52 * MINUTE + 30 * SECOND),
    rateLimits: [{ kind: 'five_hour', percentUsed: 74 }],
  })

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const last = await ui.find({ key: 'part-5' })

    // 52.5 minutes: five parts whole, 2.5 minutes of the sixth; blue
    // in every state, whatever the limits say.
    expect((await ui.find({ key: 'part-0' }))?.props.width).toBe('100%')
    expect((await ui.find({ key: 'part-4' }))?.props.width).toBe('100%')
    expect(last?.props.width).toBe('25%')
    expect(last?.props.backgroundColor).toBe('#4a9ff5')
    expect(await ui.find({ key: 'part-6' })).toBeUndefined()
    await ui.unmount()
  }

  await clock.advance(50 * MINUTE)
  const lapsing = await $.ui.mount(BAND)
  const first = await lapsing.find({ key: 'part-0' })
  expect(first?.props.width).toBe('25%')
  expect(first?.props.backgroundColor).toBe('#4a9ff5')
  expect((await lapsing.find({ key: 'part-1' }))?.props.width).toBe('0%')
  await lapsing.unmount()

  await clock.advance(10 * MINUTE)
  const cold = await $.ui.mount(BAND)
  expect((await cold.find({ key: 'part-0' }))?.props.width).toBe('0%')
  await cold.unmount()
})

test('no cache yet: the mod draws nothing of its own', async ($, on) => {
  await start($, on, { promptCache: undefined })
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: /^empty band$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^cold$/ })).toBeUndefined()
  expect(await ui.find({ key: 'part-0' })).toBeUndefined()
  await ui.unmount()
})

test('no rate limits and no context yet: the row has the time alone', async ($, on) => {
  await start($, on, { promptCache: warm('1h', 10 * MINUTE) })
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: /^10m$/ })).toBeDefined()
  expect(await ui.find({ key: 'part-0' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^(5h|wk|ctx)$/ })).toBeUndefined()
  await ui.unmount()
})

const NO_TOKENS = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
}

// Stands for the model and the toasts: `reply` answers every fork, with its
// result or, as `{ deny }`, with the reason the call rejects.
function pressable(on: On, reply: () => ModelForkResult | { deny: string }) {
  const seen = { forks: [] as string[], toasts: [] as string[] }
  on('model.fork', (_$, e) => {
    // Another effort than the session's can cost a write of the whole conversation.
    expect(e.effort).toBeUndefined()
    seen.forks.push(e.prompt)
    const r = reply()

    return 'deny' in r ? r : { value: r }
  })
  on('ui.toast', (_$, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })

  return seen
}

// The model's answer to a Keep warm that found the cache: all read, the
// request's own few tokens written.
const HIT = {
  isAnswered: true,
  text: 'ok',
  usage: {
    ...NO_TOKENS,
    input_tokens: 9,
    output_tokens: 1,
    cache_read_input_tokens: 186_000,
    cache_creation_input_tokens: 4,
  },
} satisfies ModelForkResult

test('Keep warm: one press is one small request; a toast says what it read and the row has the new time', async ($, on) => {
  let figures: Figures = { promptCache: warm('1h', 4 * MINUTE + 42 * SECOND) }
  const seen = pressable(on, () => {
    // The read started the hour again.
    figures = { promptCache: warm('1h', HOUR) }

    return HIT
  })
  await start($, on, () => figures)
  const ui = await $.ui.mount(BAND)

  expect(seen.forks).toEqual([])
  expect((await ui.find({ key: 'keep-warm' }))?.props.variant).toBe('secondary')
  await ui.press({ key: 'keep-warm' })
  expect(seen.forks).toEqual(['Reply with the single word: ok'])
  expect(seen.toasts).toEqual(['Cache kept warm: 186k tokens read'])
  // At once, with no tick of the clock; and nothing is left to keep warm.
  expect(await ui.find({ type: 'Text', text: /^60m$/ })).toBeDefined()
  expect(await ui.find({ key: 'keep-warm' })).toBeUndefined()
  await ui.unmount()
})

test('Keep warm: offered only in the last quarter of the lifetime, never while Claude works', async ($, on) => {
  let figures: Figures = { promptCache: warm('1h', 52 * MINUTE) }
  await start($, on, () => figures)
  const shown = async (band: typeof BAND | typeof WORKING) => {
    await $.session.measure(TURN_ENDED)
    const ui = await $.ui.mount(band)
    const found = await ui.find({ key: 'keep-warm' })
    await ui.unmount()

    return found !== undefined
  }

  expect(await shown(BAND)).toBe(false)
  // An hour: its last 15 minutes, well before the row says `about to lapse`.
  figures = { promptCache: warm('1h', 15 * MINUTE + SECOND) }
  expect(await shown(BAND)).toBe(false)
  figures = { promptCache: warm('1h', 15 * MINUTE) }
  expect(await shown(BAND)).toBe(true)
  expect(await shown(WORKING)).toBe(false)
  figures = { promptCache: warm('1h', 4 * MINUTE + 42 * SECOND) }
  expect(await shown(BAND)).toBe(true)
  // The 5 minute lifetime: its last 1:15.
  figures = { promptCache: warm('5m', 76 * SECOND) }
  expect(await shown(BAND)).toBe(false)
  figures = { promptCache: warm('5m', 75 * SECOND) }
  expect(await shown(BAND)).toBe(true)
  figures = { promptCache: COLD }
  expect(await shown(BAND)).toBe(false)
})

test('Keep warm pressed again before the answer: still one request', async ($, on) => {
  const seen = { forks: 0, toasts: [] as string[] }
  let answer = () => {}
  const held = new Promise<void>(resolve => {
    answer = resolve
  })
  let asked = () => {}
  const out = new Promise<void>(resolve => {
    asked = resolve
  })
  on('model.fork', async () => {
    seen.forks += 1
    asked()
    await held

    return { value: HIT }
  })
  on('ui.toast', (_$, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })
  await start($, on, { promptCache: warm('1h', 4 * MINUTE + 42 * SECOND) })
  const ui = await $.ui.mount(BAND)

  const first = ui.press({ key: 'keep-warm' })
  await out
  // The first request is out and unanswered: this press comes back without one.
  await ui.press({ key: 'keep-warm' })
  expect(seen.forks).toBe(1)
  answer()
  await first
  expect(seen.forks).toBe(1)
  expect(seen.toasts).toEqual(['Cache kept warm: 186k tokens read'])

  // Answered: the next press is a request again.
  await ui.press({ key: 'keep-warm' })
  expect(seen.forks).toBe(2)
  await ui.unmount()
})

test('Keep warm that missed the cache or hit the usage limit says so', async ($, on) => {
  let reply: ModelForkResult = {
    ...HIT,
    usage: { ...HIT.usage, cache_read_input_tokens: 0, cache_creation_input_tokens: 186_000 },
  }
  const seen = pressable(on, () => reply)
  await start($, on, { promptCache: warm('1h', 4 * MINUTE + 42 * SECOND) })
  const ui = await $.ui.mount(BAND)

  await ui.press({ key: 'keep-warm' })
  reply = { isAnswered: false, reason: 'api-error', status: 429, error: 'rate_limit', usage: NO_TOKENS }
  await ui.press({ key: 'keep-warm' })
  reply = { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: NO_TOKENS }
  await ui.press({ key: 'keep-warm' })
  // Most of it read, over a tenth written: said, not passed off as a hit.
  reply = {
    ...HIT,
    usage: { ...HIT.usage, cache_read_input_tokens: 150_000, cache_creation_input_tokens: 36_000 },
  }
  await ui.press({ key: 'keep-warm' })
  // No words in the reply: the cache was read all the same.
  reply = { isAnswered: false, reason: 'empty-reply', usage: HIT.usage }
  await ui.press({ key: 'keep-warm' })
  expect(seen.toasts).toEqual([
    'Keep warm missed the cache: 186k tokens were written again',
    'Keep warm hit the usage limit',
    'Keep warm failed: api-error',
    'Cache partly lost: 150k tokens read, 36k written again',
    'Cache kept warm: 186k tokens read',
  ])
  await ui.unmount()
})

test('Keep warm on a row that is behind: no request over a lapsed or unread cache', async ($, on) => {
  let figures: Figures | undefined = { promptCache: warm('1h', 10 * SECOND) }
  const seen = pressable(on, () => HIT)
  const clock = await start($, on, () => {
    if (figures === undefined) {
      throw new Error('no figures')
    }

    return figures
  })

  // The readings start to fail: the row keeps `0:10` and its button while the cache lapses.
  figures = undefined
  await clock.advance(50 * SECOND)
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ key: 'keep-warm' })).toBeDefined()
  await ui.press({ key: 'keep-warm' })
  expect(seen.toasts).toEqual(['Keep warm skipped: the cache could not be read'])

  figures = { promptCache: COLD }
  await ui.press({ key: 'keep-warm' })
  expect(seen.toasts[1]).toBe('Too late to keep warm: the cache has lapsed')
  expect(seen.forks).toEqual([])
  // The press brought the row up to date.
  expect(await ui.find({ type: 'Text', text: /^cold$/ })).toBeDefined()
  expect(await ui.find({ key: 'keep-warm' })).toBeUndefined()
  await ui.unmount()
})

test('Keep warm in the last five seconds is too late; with five left it is sent', async ($, on) => {
  let figures: Figures = { promptCache: warm('1h', 5 * SECOND) }
  const seen = pressable(on, () => HIT)
  await start($, on, () => figures)
  const ui = await $.ui.mount(BAND)

  await ui.press({ key: 'keep-warm' })
  expect(seen.forks.length).toBe(1)

  figures = { promptCache: warm('1h', 5 * SECOND - 1) }
  await ui.press({ key: 'keep-warm' })
  expect(seen.forks.length).toBe(1)
  expect(seen.toasts[1]).toBe('Too late to keep warm: the cache has lapsed')
  await ui.unmount()
})

test('Keep warm before the first turn has ended: said plainly, nothing fails', async ($, on) => {
  const seen = pressable(on, () => ({ isAnswered: false, reason: 'nothing-to-fork' }))
  await start($, on, { promptCache: warm('1h', 4 * MINUTE + 42 * SECOND) })
  const ui = await $.ui.mount(BAND)

  await ui.press({ key: 'keep-warm' })
  expect(seen.forks.length).toBe(1)
  expect(seen.toasts).toEqual(['Nothing to keep warm yet'])
  await ui.unmount()
})

test('Keep warm that throws: a toast says so and the countdown goes on', async ($, on) => {
  const seen = pressable(on, () => ({ deny: 'the engine refused' }))
  const clock = await start($, on, { promptCache: warm('1h', 4 * MINUTE + 42 * SECOND) })
  const ui = await $.ui.mount(BAND)

  await ui.press({ key: 'keep-warm' })
  expect(seen.toasts.length).toBe(1)
  expect(seen.toasts[0]).toMatch(/^Keep warm failed: .*the engine refused/)
  // A failed request does not leave the button dead.
  await ui.press({ key: 'keep-warm' })
  expect(seen.forks.length).toBe(2)
  await ui.unmount()

  await clock.advance(31 * SECOND)
  const later = await $.ui.mount(BAND)
  expect(await later.find({ type: 'Text', text: /^4:11$/ })).toBeDefined()
  await later.unmount()
})

test('the info note: a press on the glyph opens it under the row, another closes it', async ($, on) => {
  await start($, on, { promptCache: warm('1h', 30 * MINUTE) })
  const note = [
    /^Claude caches this conversation for 5 min or 1 h after each request\.$/,
    /^Warm: the next message reads it at 2\.5-10 % of the input price, depending on the model\. Cold: it is written again at 1\.25-2x\.$/,
    /^Keep warm restarts the clock with one small request\. Compact shrinks what is cached\.$/,
  ]

  // A press works where a pointer does not: the same on every surface.
  for (const surface of ['desktop', 'mobile', 'vscode', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ key: 'info' }))?.props).toMatchObject({ plain: true, dimColor: true })
    expect(await ui.find({ key: 'note' })).toBeUndefined()
    expect(await ui.find({ type: 'Link' })).toBeUndefined()

    await ui.press({ key: 'info' })
    for (const line of note) {
      expect((await ui.find({ type: 'Text', text: line }))?.props.size).toBe('footnote')
    }
    expect((await ui.find({ type: 'Link' }))?.props).toMatchObject({
      href: 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching',
      label: 'Prompt caching - Anthropic docs',
    })
    // The row itself says what it said.
    expect(await ui.find({ type: 'Text', text: /^30m$/ })).toBeDefined()

    await ui.press({ key: 'info' })
    expect(await ui.find({ key: 'note' })).toBeUndefined()
    expect(await ui.find({ type: 'Link' })).toBeUndefined()
    await ui.unmount()
  }
})

// What keeps the row whole at any width, from a phone (about 26 cells) to the
// app's full column (about 85): which groups there are and which of them gives way.
test('layout: the bar gives way before the button, the glyph stays with the last figure', async ($, on) => {
  await start($, on, {
    promptCache: warm('1h', 4 * MINUTE + 42 * SECOND),
    context: { window: 1_000_000, tokens: 186_000, percent: 19 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 14 },
      { kind: 'seven_day', percentUsed: 8 },
    ],
  })

  for (const surface of ['desktop', 'mobile', 'vscode', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const head = await ui.find({ key: 'head' })
    const figures = await ui.find({ key: 'figures' })
    const tail = await ui.find({ key: 'tail' })

    // The time, the bar and the buttons are one group; the note is outside, so it can go under them.
    expect(head?.text).toMatch(/4:42.*Keep warm/)
    expect(head?.text).not.toMatch(/about to lapse/)
    // Where two buttons do not fit beside the bar (a phone), they go under it.
    expect(head?.props.flexWrap).toBe('wrap')
    // In the apps the bar starts short and takes what the line has free, so
    // the figures leave the line last; the terminal keeps a bar of 18 cells.
    const [width, flexGrow] = surface === 'terminal' ? [18, 0] : [6, 1]
    expect(head?.props.flexGrow).toBe(flexGrow)
    // The chain that lets it: the cache's group takes the row's free width and
    // lets the note go under; each part of the bar takes its share; the time and
    // the buttons keep their size.
    expect((await ui.find({ key: 'cache' }))?.props).toMatchObject({ flexGrow: 1, flexWrap: 'wrap' })
    expect((await ui.find({ key: 'track-0' }))?.props.flexGrow).toBe(1)
    expect((await ui.find({ key: 'time' }))?.props.flexShrink).toBe(0)
    expect((await ui.find({ key: 'buttons' }))?.props.flexShrink).toBe(0)
    expect((await ui.find({ key: 'bar' }))?.props).toMatchObject({
      width,
      flexGrow,
      flexShrink: 1,
      minWidth: 0,
    })
    // The figures move down as one group; the glyph is never alone on a line.
    expect(figures?.text).toMatch(/ctx.*186k.*5h.*14%.*wk.*8%.*\u24D8/)
    expect(figures?.props).toMatchObject({
      flexWrap: 'wrap',
      // Closer together on a phone; VS Code's table turns the step into its cells.
      columnGap: surface === 'mobile' ? 2 : surface === 'vscode' ? 3 : 'lg',
    })
    expect(tail?.text).toMatch(/^\s*wk.*8%.*\u24D8/)
    expect(tail?.props.flexWrap).toBeUndefined()
    // The time, the note, the figures: all small; the time's digits of one width.
    await expectSmall(ui)
    expect((await ui.find({ type: 'Text', text: /^4:42$/ }))?.props.tabular).toBe(true)
    await ui.unmount()
  }
})

const COLD = { isWarm: false, ttl: '1h' } as const
const holding = (tokens: number) => ({ window: 1_000_000, tokens, percent: tokens / 10_000 })
const WORKING = { ...BAND, props: { ...BAND.props, isWorking: true } } as const

// Stands for the engine's `/compact` and the toasts: `reply` is what the run
// comes to - nothing as text when it compacted (engine 2.1.355), the reason
// as text when it could not; one that throws makes the call reject (the
// reason is then the kit's own). Any other command reaches no stand-in.
function compactable(on: On, reply: () => CommandRunResult) {
  const seen = { compacts: 0, toasts: [] as string[] }
  on('command.run', { command: 'compact' }, (_$, e) => {
    expect(e.args).toBe('')
    seen.compacts += 1

    return reply()
  })
  on('ui.toast', (_$, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })

  return seen
}

test('Compact: offered from 200k tokens, from 20k when cold, never while Claude works', async ($, on) => {
  let figures: Figures = { promptCache: warm('1h', 30 * MINUTE), context: holding(199_999) }
  await start($, on, () => figures)
  const quiet = await $.ui.mount(BAND)
  expect(await quiet.find({ key: 'compact' })).toBeUndefined()
  await quiet.unmount()

  // Too little to be worth it, or nothing known: just opened, just compacted.
  for (const context of [holding(19_999), undefined]) {
    figures = context ? { promptCache: COLD, context } : { promptCache: COLD }
    await $.session.measure(TURN_ENDED)
    const small = await $.ui.mount(BAND)
    expect(await small.find({ type: 'Text', text: /^cold$/ })).toBeDefined()
    expect(await small.find({ key: 'compact' })).toBeUndefined()
    await small.unmount()
  }

  figures = { promptCache: COLD, context: holding(20_000) }
  await $.session.measure(TURN_ENDED)
  const cold = await $.ui.mount(BAND)
  expect((await cold.find({ key: 'compact' }))?.props).toMatchObject({
    label: 'Compact',
    variant: 'secondary',
  })
  // Nothing to keep warm once it is cold.
  expect(await cold.find({ key: 'keep-warm' })).toBeUndefined()
  await cold.unmount()

  figures = { promptCache: warm('1h', 30 * MINUTE), context: holding(200_000) }
  await $.session.measure(TURN_ENDED)
  const big = await $.ui.mount(BAND)
  expect(await big.find({ key: 'compact' })).toBeDefined()
  await big.unmount()

  figures = { promptCache: warm('1h', 4 * MINUTE + 42 * SECOND), context: holding(200_000) }
  await $.session.measure(TURN_ENDED)
  const both = await $.ui.mount(BAND)
  // Both buttons ride in the line that keeps the time, the bar and them together.
  expect((await both.find({ key: 'head' }))?.text).toMatch(/Keep warm.*Compact/)
  await both.unmount()

  // While a turn runs neither button acts, so neither shows; the info glyph stays.
  const working = await $.ui.mount(WORKING)
  expect(await working.find({ key: 'compact' })).toBeUndefined()
  expect(await working.find({ key: 'keep-warm' })).toBeUndefined()
  expect(await working.find({ key: 'info' })).toBeDefined()
  await working.unmount()
})

test('Compact: the first press asks, the second within five seconds compacts, once', async ($, on) => {
  let figures: Figures = { promptCache: { ...COLD, recacheTokens: 99_000 }, context: holding(186_000) }
  const seen = compactable(on, () => {
    // As engine 2.1.355 reads after a compaction: a full lifetime, no size yet.
    figures = { promptCache: warm('1h', HOUR) }

    return {}
  })
  const clock = await start($, on, () => figures)
  const ui = await $.ui.mount(BAND)

  await ui.press({ key: 'compact' })
  expect((await ui.find({ key: 'compact' }))?.props.label).toBe('Confirm?')
  // A double click: the second press lands on the armed button too soon to count.
  await ui.press({ key: 'compact' })
  await clock.advance(499)
  await ui.press({ key: 'compact' })
  await clock.advance(1)
  expect((await ui.find({ key: 'compact' }))?.props.label).toBe('Confirm?')
  expect(seen.compacts).toBe(0)
  expect(seen.toasts).toEqual([])

  // Half a second after the first press.
  await ui.press({ key: 'compact' })
  // The command runs from a timer, once the press itself has returned.
  expect(seen.compacts).toBe(0)
  expect(await ui.find({ key: 'compact' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Compacting…$/ })).toBeDefined()
  await ui.unmount()
  await clock.advance(1)
  expect(seen.compacts).toBe(1)
  expect(seen.toasts).toEqual(['Conversation compacted'])

  // The row has the figures of the compacted conversation at once: no measure follows a compaction.
  const after = await $.ui.mount(BAND)
  expect(await after.find({ type: 'Text', text: /^59m$/ })).toBeDefined()
  expect(await after.find({ type: 'Text', text: /^ctx$/ })).toBeUndefined()
  expect(await after.find({ key: 'compact' })).toBeUndefined()
  expect(await after.find({ type: 'Text', text: /Compacting/ })).toBeUndefined()
  await after.unmount()
})

test('Compact confirmed twice at once, or pressed while it runs: still one /compact', async ($, on) => {
  const seen = { compacts: 0, forks: 0 }
  on('model.fork', () => {
    seen.forks += 1

    return { value: HIT }
  })
  let finish = () => {}
  const held = new Promise<void>(resolve => {
    finish = resolve
  })
  let said = () => {}
  const toasted = new Promise<void>(resolve => {
    said = resolve
  })
  on('command.run', { command: 'compact' }, async () => {
    seen.compacts += 1
    await held

    return {}
  })
  on('ui.toast', () => {
    said()

    return { value: undefined }
  })
  const clock = await start($, on, { promptCache: warm('1h', 14 * MINUTE), context: holding(250_000) })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'compact' })
  await clock.advance(500)
  // Both presses land on the armed button before it is drawn again.
  // Nor does Keep warm, pressed on that same draw, send its request over a
  // conversation about to be replaced.
  await Promise.all([
    ui.press({ key: 'compact' }),
    ui.press({ key: 'compact' }),
    ui.press({ key: 'keep-warm' }),
  ])
  expect(seen.forks).toBe(0)
  await ui.unmount()
  await clock.advance(1)
  expect(seen.compacts).toBe(1)

  // Running, for as long as it takes: the text stands where the buttons were,
  // also where the engine counts the compaction as work.
  await clock.advance(20 * SECOND)
  // A session start that is not a reload: the run is still on.
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  for (const site of [BAND, WORKING]) {
    const during = await $.ui.mount(site)
    expect(await during.find({ type: 'Text', text: /^Compacting…$/ })).toBeDefined()
    expect(await during.find({ key: 'compact' })).toBeUndefined()
    expect(await during.find({ key: 'keep-warm' })).toBeUndefined()
    await expectSmall(during)
    await during.unmount()
  }
  await clock.advance(1)
  expect(seen.compacts).toBe(1)

  // Done: a press asks again.
  finish()
  await toasted
  await clock.advance(1)
  const after = await $.ui.mount(BAND)
  expect(await after.find({ type: 'Text', text: /Compacting/ })).toBeUndefined()
  await after.press({ key: 'compact' })
  expect((await after.find({ key: 'compact' }))?.props.label).toBe('Confirm?')
  await after.unmount()
})

test('Compact armed again after a run waits its own five seconds', async ($, on) => {
  const seen = compactable(on, () => ({}))
  const clock = await start($, on, { promptCache: COLD, context: holding(186_000) })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'compact' })
  await clock.advance(500)
  await ui.press({ key: 'compact' })
  await ui.unmount()

  await clock.advance(3 * SECOND)
  expect(seen.compacts).toBe(1)
  const again = await $.ui.mount(BAND)
  await again.press({ key: 'compact' })
  await again.unmount()

  // Six and a half seconds after the first press, three after this one.
  await clock.advance(3 * SECOND)
  const still = await $.ui.mount(BAND)
  expect((await still.find({ key: 'compact' }))?.props.label).toBe('Confirm?')
  await still.unmount()
})

test('Compact left armed for five seconds asks again', async ($, on) => {
  const seen = compactable(on, () => ({}))
  const clock = await start($, on, { promptCache: COLD, context: holding(186_000) })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'compact' })
  await ui.unmount()

  await clock.advance(5 * SECOND - 100)
  const still = await $.ui.mount(BAND)
  expect((await still.find({ key: 'compact' }))?.props.label).toBe('Confirm?')
  await still.unmount()

  await clock.advance(100)
  const again = await $.ui.mount(BAND)
  expect((await again.find({ key: 'compact' }))?.props.label).toBe('Compact')
  await again.press({ key: 'compact' })
  expect((await again.find({ key: 'compact' }))?.props.label).toBe('Confirm?')
  expect(seen.compacts).toBe(0)
  await again.unmount()
})

test('Compact armed before a reload starts over unarmed', async ($, on) => {
  const seen = compactable(on, () => ({}))
  await start($, on, { promptCache: COLD, context: holding(186_000) })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'compact' })
  await ui.unmount()

  // A reload runs `session.start` again and keeps the state.
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const reloaded = await $.ui.mount(BAND)
  expect((await reloaded.find({ key: 'compact' }))?.props.label).toBe('Compact')
  expect(seen.compacts).toBe(0)
  await reloaded.unmount()
})

test('Compact that rejects or could not start: a toast says why and the countdown goes on', async ($, on) => {
  let reply: CommandRunResult | undefined
  const seen = compactable(on, () => {
    if (reply === undefined) {
      throw new Error('a turn is running')
    }

    return reply
  })
  const clock = await start($, on, {
    promptCache: warm('1h', 30 * MINUTE + 30 * SECOND),
    context: holding(250_000),
  })
  const ui = await $.ui.mount(BAND)

  await ui.press({ key: 'compact' })
  await clock.advance(500)
  await ui.press({ key: 'compact' })
  await clock.advance(1)
  expect(seen.toasts.length).toBe(1)
  expect(seen.toasts[0]).toMatch(/^Could not compact: \S/)

  // What engine 2.1.355 answers before the first turn: it resolves, with the reason as text.
  reply = { text: 'Error: No messages to compact' }
  await ui.press({ key: 'compact' })
  await clock.advance(500)
  await ui.press({ key: 'compact' })
  await clock.advance(1)
  expect(seen.toasts[1]).toBe('Compact: Error: No messages to compact')
  expect(seen.compacts).toBe(2)
  await ui.unmount()

  await clock.advance(31 * SECOND - 2)
  const later = await $.ui.mount(BAND)
  expect(await later.find({ type: 'Text', text: /^29m$/ })).toBeDefined()
  await later.unmount()
})

// What the mod's store holds of a session closed with `left` to go.
const closed = (left: number, id = 's1') =>
  new Map<string, unknown>([[`last:${id}`, { ...warm('1h', left), recacheTokens: 186_000 }]])
// What the engine says of a session opened again, before its first answer (2.1.358).
const reopened = { promptCache: undefined, context: holding(186_000) }

test('a session opened again shows the kept time before its first answer, then the live one', async ($, on) => {
  let live: Figures = reopened
  const clock = await start($, on, () => live, closed(14 * MINUTE))
  const ui = await $.ui.mount(BAND)

  await expectPlain(ui, /^14m$/)
  expect(await ui.find({ type: 'Text', text: /^186k$/ })).toBeDefined()
  // Nothing was sent yet in this session: there is no request for Keep warm to repeat.
  expect(await ui.find({ key: 'keep-warm' })).toBeUndefined()

  await clock.advance(MINUTE)
  expect(await ui.find({ type: 'Text', text: /^12m$|^13m$/ })).toBeDefined()

  live = { promptCache: warm('1h', 60 * MINUTE), context: holding(190_000) }
  await $.session.measure(TURN_ENDED)
  expect(await ui.find({ type: 'Text', text: /^5\dm$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^190k$/ })).toBeDefined()
  await ui.unmount()
})

test('a session opened after its cache lapsed says cold and what the next message rewrites', async ($, on) => {
  await start($, on, reopened, closed(-HOUR))
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: /^cold$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^next message rewrites 186k tokens$/ })).toBeDefined()
  expect(await ui.find({ key: 'compact' })).toBeDefined()
  await ui.unmount()
})

test("another session's figures are not shown", async ($, on) => {
  await start($, on, reopened, closed(14 * MINUTE, 's2'))
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: /^14m$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^empty band$/ })).toBeDefined()
  await ui.unmount()
})

test('the figures are kept once per change, for the last 200 sessions', async ($, on) => {
  const stored = new Map<string, unknown>(Array.from({ length: 201 }, (_, n) => [`last:old${n}`, 0]))
  const clock = await start(
    $,
    on,
    { promptCache: warm('1h', 50 * MINUTE), context: holding(186_000) },
    stored,
  )

  // 201 old ones and this one: the two first seen go.
  expect(stored.size).toBe(200)
  expect(stored.has('last:old1')).toBe(false)
  expect(stored.has('last:old2')).toBe(true)
  expect(stored.get('last:s1')).toMatchObject({ expiresAt: START + 50 * MINUTE, ttl: '1h' })

  // Nothing new to keep: the ticks that follow write nothing.
  stored.delete('last:s1')
  await clock.advance(3 * MINUTE)
  expect(stored.has('last:s1')).toBe(false)
})

test('a store that fails costs the row nothing', async ($, on) => {
  const clock = await start($, on, { promptCache: warm('1h', 4 * MINUTE + 42 * SECOND) }, null)
  const ui = await $.ui.mount(BAND)

  await expectPlain(ui, /^4:42$/)
  // Still by the second, not by the minute of a failed reading.
  await clock.advance(2 * SECOND)
  await expectPlain(ui, /^4:(40|39)$/)
  await ui.unmount()
})

test('a session opened again and compacted: the kept figures are not of it any more', async ($, on) => {
  let live: Figures = reopened
  const clock = await start($, on, () => live, closed(14 * MINUTE))
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /^14m$/ })).toBeDefined()

  // The engine has no context size from a compaction to the next answer.
  live = { promptCache: undefined }
  await clock.advance(MINUTE)
  expect(await ui.find({ type: 'Text', text: /^1\dm$/ })).toBeUndefined()
  await ui.unmount()
})

test('cold and large on the 1 hour cache: up to, since a summary may be ready', async ($, on) => {
  let cache: Figures['promptCache']
  await start($, on, () => ({ promptCache: cache }))

  for (const [ttl, size, note] of [
    ['1h', 286_000, 'next message rewrites up to 286k tokens'],
    ['1h', 200_000, 'next message rewrites up to 200k tokens'],
    ['1h', 199_000, 'next message rewrites 199k tokens'],
    ['5m', 286_000, 'next message rewrites 286k tokens'],
    ['1h', undefined, undefined],
  ] as const) {
    cache = { isWarm: false, ttl, recacheTokens: size }
    await $.session.measure(TURN_ENDED)
    const ui = await $.ui.mount(BAND)
    expect((await ui.find({ type: 'Text', text: /rewrites/ }))?.text).toBe(note)
    await ui.unmount()
  }
})

test('Keep warm: a part-lost cache is told from a kept one', async ($, on) => {
  let usage = HIT.usage
  const seen = pressable(on, () => ({ ...HIT, usage }))
  await start($, on, { promptCache: warm('1h', 4 * MINUTE + 42 * SECOND) })
  const ui = await $.ui.mount(BAND)

  const cases = [
    [186_000, 0, 'Cache kept warm: 186k tokens read'],
    [180_000, 6_000, 'Cache kept warm: 180k tokens read'],
    // A small chat: the last answer is always new.
    [12_000, 3_000, 'Cache kept warm: 12k tokens read'],
    [50_000, 9_999, 'Cache kept warm: 50k tokens read'],
    [50_000, 10_000, 'Cache partly lost: 50k tokens read, 10k written again'],
    // A tenth of all is still kept, a token more is not.
    [180_000, 20_000, 'Cache kept warm: 180k tokens read'],
    [180_000, 20_001, 'Cache partly lost: 180k tokens read, 20k written again'],
    [100_000, 86_000, 'Cache partly lost: 100k tokens read, 86k written again'],
    [90_000, 96_000, 'Keep warm missed the cache: 96k tokens were written again'],
    [0, 186_000, 'Keep warm missed the cache: 186k tokens were written again'],
  ] as const

  for (const [read, written] of cases) {
    usage = { ...usage, cache_read_input_tokens: read, cache_creation_input_tokens: written }
    await ui.press({ key: 'keep-warm' })
  }
  expect(seen.toasts).toEqual(cases.map(c => c[2]))
  await ui.unmount()
})

type Causes = NonNullable<NonNullable<Figures['promptCache']>['lastMissCauses']>
// A turn that ended warm, the engine's list of the latest miss as it stands then.
const after = (lastMissCauses?: Causes, recacheTokens = 182_000) =>
  ({ promptCache: { ...warm('1h', 58 * MINUTE), lastMissCauses, recacheTokens } }) satisfies Figures

test('a miss the row did not foretell: why, until the next turn starts', async ($, on) => {
  let figures: Figures = after()
  await start($, on, () => figures)
  const ui = await $.ui.mount(BAND)
  const note = async () => (await ui.find({ type: 'Text', text: /cache missed/ }))?.text
  const turn = async (agentId?: string) => {
    await $.turn.start({ text: '', turnId: 't', ...(agentId && { agentId }) })
  }

  expect(await note()).toBeUndefined()
  figures = after(['tools_changed'])
  await $.session.measure(TURN_ENDED)
  expect(await note()).toBe('cache missed: tools changed, up to 182k tokens written again')
  expect((await ui.find({ type: 'Text', text: /cache missed/ }))?.props).toMatchObject({
    color: 'inactive',
    size: 'footnote',
  })

  // A second reading of the same turn, and a subagent's turn, leave it.
  await $.session.measure(TURN_ENDED)
  await turn('agent-1')
  expect(await note()).toBeDefined()

  // The next turn clears it; the engine's list stays filled and is not told again.
  await turn()
  expect(await note()).toBeUndefined()
  await $.session.measure(TURN_ENDED)
  expect(await note()).toBeUndefined()

  // Two causes: both named.
  figures = after(['model_changed', 'system_prompt_changed'])
  await $.session.measure(TURN_ENDED)
  expect(await note()).toBe(
    'cache missed: model changed, system prompt changed, up to 182k tokens written again',
  )

  // A later miss takes its place, a foretold one takes it away.
  figures = after(['ttl_expired_1h'])
  await $.session.measure(TURN_ENDED)
  expect(await note()).toBeUndefined()
  await ui.unmount()
})

test('a miss over a cache the row called cold is no news, whatever the cause', async ($, on) => {
  let figures: Figures = after(['tools_changed'])
  await start($, on, () => figures)
  const ui = await $.ui.mount(BAND)
  const note = async () => (await ui.find({ type: 'Text', text: /cache missed/ }))?.text
  const read = async (next: Figures) => {
    figures = next
    await $.session.measure(TURN_ENDED)
  }
  const cold = (lastMissCauses: Causes): Figures => ({
    promptCache: { ...COLD, lastMissCauses, recacheTokens: 182_000 },
  })

  // Already there at the first reading (the mod was loaded late): not known to be new.
  expect(await note()).toBeUndefined()

  // Cold, then warm again: the list as it was, or with a change made over the pause.
  await read(cold(['tools_changed']))
  expect(await ui.find({ type: 'Text', text: /^next message rewrites 182k tokens$/ })).toBeDefined()
  await read(after(['tools_changed']))
  expect(await note()).toBeUndefined()
  await read(cold(['tools_changed']))
  await read(after(['model_changed']))
  expect(await note()).toBeUndefined()

  // Warm since: a new miss is news again. About to lapse is said in its place.
  await read(after(['effort_changed']))
  expect(await note()).toBeDefined()
  figures = { promptCache: { ...after(['effort_changed']).promptCache, ...warm('1h', 4 * MINUTE) } }
  await $.session.measure(TURN_ENDED)
  expect(await ui.find({ type: 'Text', text: /^about to lapse$/ })).toBeDefined()
  expect(await note()).toBeUndefined()

  // The conversation is gone (`/clear`): the row goes, nothing fails.
  await read({})
  expect(await ui.find({ type: 'Text', text: /^empty band$/ })).toBeDefined()
  await ui.unmount()
})

test('a miss: which causes are silent and how the unknown ones read', async ($, on) => {
  let figures: Figures = after()
  await start($, on, () => figures)
  const ui = await $.ui.mount(BAND)
  const vague = "cache missed on Anthropic's side or for an unknown reason"

  for (const [causes, size, text] of [
    [['ttl_expired_5m'], 182_000, undefined],
    [['ttl_expired_1h', 'tools_changed'], 182_000, undefined],
    [['messages_rewritten'], 182_000, undefined],
    [['tools_changed'], 19_999, undefined],
    [['tools_changed'], undefined, undefined],
    [['effort_changed'], 20_000, 'cache missed: effort changed, up to 20k tokens written again'],
    [['unknown'], 182_000, vague],
    [['likely_server_side'], 182_000, vague],
    [['unknown', 'tools_changed'], 182_000, 'cache missed: tools changed, up to 182k tokens written again'],
  ] as [Causes, number | undefined, string | undefined][]) {
    figures = after()
    await $.session.measure(TURN_ENDED)
    figures = { promptCache: { ...after(causes).promptCache, recacheTokens: size } }
    await $.session.measure(TURN_ENDED)
    expect((await ui.find({ type: 'Text', text: /cache missed/ }))?.text).toBe(text)
  }
  await ui.unmount()
})
