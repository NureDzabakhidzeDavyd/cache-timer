import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, SessionMeasureInput, SessionUsage } from 'claude-code'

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
async function start($: Engine, on: On, figures: Figures | (() => Figures)) {
  const clock = mock.clock(on, { now: START })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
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
async function expectPlain(ui: Mounted, text: RegExp) {
  const found = await ui.find({ type: 'Text', text })

  expect(found).toBeDefined()
  expect(found?.props.color).toBeUndefined()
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

  expect((await ui.find({ type: 'Text', text: /^3:41$/ }))?.props.color).toBe('warning')
  expect((await ui.find({ type: 'Text', text: /^about to lapse$/ }))?.props.color).toBe('warning')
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

  await clock.advance(2 * MINUTE + 10 * SECOND)
  const late = await $.ui.mount(BAND)

  expect((await late.find({ type: 'Text', text: /^0:50$/ }))?.props.color).toBe('warning')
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

  expect((await ui.find({ type: 'Text', text: /^cold$/ }))?.props.color).toBe('error')
  expect(
    await ui.find({ type: 'Text', text: /^next message rewrites 120k tokens$/ }),
  ).toBeDefined()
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
  expect((await lapsed.find({ type: 'Text', text: /^cold$/ }))?.props.color).toBe('error')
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
  expect((await sharp.find({ type: 'Text', text: /^5:00$/ }))?.props.color).toBe('warning')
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
  // A window the mod has no short name for keeps the engine's.
  expect(await ui.find({ type: 'Text', text: /^seven_day_fable$/ })).toBeDefined()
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

test('the bar: six parts of ten minutes, burning down from the right', async ($, on) => {
  const clock = await start($, on, {
    promptCache: warm('1h', 52 * MINUTE + 30 * SECOND),
    rateLimits: [{ kind: 'five_hour', percentUsed: 74 }],
  })

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const last = await ui.find({ key: 'part-5' })

    // 52.5 minutes: five parts whole, 2.5 minutes of the sixth; the brand
    // colour while all is well, whatever the limits say.
    expect((await ui.find({ key: 'part-0' }))?.props.width).toBe('100%')
    expect((await ui.find({ key: 'part-4' }))?.props.width).toBe('100%')
    expect(last?.props.width).toBe('25%')
    expect(last?.props.backgroundColor).toBe('claude')
    expect(await ui.find({ key: 'part-6' })).toBeUndefined()
    await ui.unmount()
  }

  await clock.advance(50 * MINUTE)
  const lapsing = await $.ui.mount(BAND)
  const first = await lapsing.find({ key: 'part-0' })
  expect(first?.props.width).toBe('25%')
  expect(first?.props.backgroundColor).toBe('warning')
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
