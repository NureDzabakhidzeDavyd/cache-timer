import { expect, mock, test } from 'claude-code/testing'
import type { Engine, Mounted } from 'claude-code/testing'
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
const WORKING = { ...BAND.props, isWorking: true }
const LAUNCH = { cwd: '/', surface: 'desktop', isInteractive: true } as const
// What the engine raises `session.measure` with after a turn.
const TURN_ENDED = {
  context: { window: 1_000_000 },
  rateLimits: [],
  changed: ['promptCache'],
} satisfies SessionMeasureInput

type Figures = Partial<SessionUsage>
type Cache = NonNullable<Figures['promptCache']>
type Causes = Cache['lastMissCauses']
type Reply = ModelForkResult | { deny: string }

const warm = (ttl: '5m' | '1h', left: number) => ({ isWarm: true, expiresAt: START + left, ttl }) as const
const COLD = { isWarm: false, ttl: '1h' } as const
// Keep warm shows.
const LAPSING = { promptCache: warm('1h', 4 * MINUTE + 42 * SECOND) }
const holding = (tokens: number) => ({ window: 1_000_000, tokens, percent: tokens / 10_000 })
const limit = (kind: string, percentUsed: number, resetsIn?: number) => ({
  kind,
  percentUsed,
  ...(resetsIn !== undefined && { resetsAt: new Date(START + resetsIn).toISOString() }),
})

const spent = (read: number, written: number) => ({
  input_tokens: 9,
  output_tokens: 1,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: written,
})
// The model's answer to a Keep warm: `read` from the cache, `written` to it.
const answered = (read: number, written: number): Reply => ({
  isAnswered: true,
  text: 'ok',
  usage: spent(read, written),
})

// A promise and the call that resolves it.
function gate() {
  let open = () => {}
  const passed = new Promise<void>(resolve => {
    open = resolve
  })

  return { open, passed }
}

// A session with the mod in it, and its row. The hooks here stand for the engine: its
// clock, figures, store, model, `/compact`, toasts, and the band it draws where the mod
// draws nothing. `stored` is what the mod's store holds; null is one that cannot be reached.
async function open($: Engine, on: On, first: Figures, stored: Map<string, unknown> | null = new Map()) {
  const engine = {
    clock: mock.clock(on, { now: START }),
    // Undefined: the reading fails.
    figures: first as Figures | undefined,
    readings: 0,
    fork: (): Reply | Promise<Reply> => answered(186_000, 4),
    forks: 0,
    compact: (): CommandRunResult | Promise<CommandRunResult> => ({}),
    compacts: 0,
    toasts: [] as string[],
  }
  const locked = { deny: 'locked' }
  on('store.get', (_$, e) => (stored ? { value: stored.get(e.key) } : locked))
  on('store.keys', () => (stored ? { value: [...stored.keys()] } : locked))
  on('store.set', (_$, e) => (stored ? { value: void stored.set(e.key, e.value) } : locked))
  on('store.delete', (_$, e) => (stored ? { value: void stored.delete(e.key) } : locked))
  on('session.id', () => ({ value: 's1' }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('session.usage', () => {
    engine.readings += 1

    if (engine.figures === undefined) {
      throw new Error('no figures this time')
    }

    return {
      value: { startedAt: START, context: { window: 1_000_000 }, rateLimits: [], ...engine.figures },
    }
  })
  on('model.fork', async (_$, e) => {
    expect(e.prompt).toBe('Reply with the single word: ok')
    // Another effort than the session's can cost a write of the whole conversation.
    expect(e.effort).toBeUndefined()
    engine.forks += 1
    const reply = await engine.fork()

    return 'deny' in reply ? reply : { value: reply }
  })
  // Any other command reaches no stand-in.
  on('command.run', { command: 'compact' }, async (_$, e) => {
    expect(e.args).toBe('')
    engine.compacts += 1

    return engine.compact()
  })
  on('ui.toast', (_$, e) => ({ value: void engine.toasts.push(e.text) }))
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return Text({ children: ['empty band'] })
  })
  await $.session.start(LAUNCH)
  const ui = await $.ui.mount(BAND)

  return Object.assign(engine, {
    ui,
    texts: () => textsOf(ui),
    // The labels of the buttons that show.
    buttons: async () => (await ui.findAll({ type: 'Button' })).map(b => b.props.label),
    press: (key: 'keep-warm' | 'compact') => ui.press({ key }),
    // A turn ends with these figures.
    measure: async (figures: Figures) => {
      engine.figures = figures
      await $.session.measure(TURN_ENDED)
    },
  })
}

// Every text of the row in order, a coloured one with its colour: `cold (inactive)`.
async function textsOf(ui: Pick<Mounted, 'findAll'>) {
  // Engine 2.1.355 lists the stand-in band of `open()` next to the mod's row.
  const texts = (await ui.findAll({ type: 'Text' })).filter(t => t.text !== 'empty band')
  // All of them a step smaller than the app's own text.
  expect(texts.filter(t => t.props.size !== 'footnote')).toEqual([])

  return texts.map(t => (t.props.color ? `${t.text} (${t.props.color})` : t.text))
}

test('the time and the note, state by state', async ($, on) => {
  const row = await open($, on, {})
  const lapsed = (ttl: '5m' | '1h', recacheTokens: number) => ({ isWarm: false, ttl, recacheTokens })
  const cold = 'cold (inactive)'
  const lapsing = 'about to lapse (inactive)'

  for (const [promptCache, ...texts] of [
    [warm('1h', 52 * MINUTE + 30 * SECOND), '52m'],
    [warm('1h', 5 * MINUTE + SECOND), '5m'],
    [warm('1h', 5 * MINUTE), '5:00', lapsing],
    [warm('1h', 3 * MINUTE + 41 * SECOND), '3:41', lapsing],
    [warm('5m', 3 * MINUTE), '3:00'],
    [warm('5m', MINUTE + SECOND), '1:01'],
    [warm('5m', MINUTE), '1:00', lapsing],
    [warm('5m', 9 * SECOND), '0:09', lapsing],
    [warm('1h', 0), cold],
    // Dropped before its time.
    [{ ...warm('1h', HOUR), isWarm: false }, cold],
    [lapsed('1h', 900), cold, 'next message rewrites 900 tokens (inactive)'],
    // From 200k on the 1 hour cache a summary may be ready.
    [lapsed('1h', 199_999), cold, 'next message rewrites 200k tokens (inactive)'],
    [lapsed('1h', 200_000), cold, 'next message rewrites up to 200k tokens (inactive)'],
    [lapsed('5m', 286_000), cold, 'next message rewrites 286k tokens (inactive)'],
  ] as [Cache, ...string[]][]) {
    await row.measure({ promptCache })
    expect(await row.texts()).toEqual(texts)
  }
})

test('figures: context and limits, coloured from 70 and 90 %, a reset time only then', async ($, on) => {
  const promptCache = warm('1h', 52 * MINUTE)
  const row = await open($, on, {
    promptCache,
    context: { tokens: 212_600, window: 1_000_000, percent: 21 },
    rateLimits: [
      limit('five_hour', 69.5, 3 * HOUR + 5 * MINUTE),
      limit('seven_day', 89.5, 4 * 24 * HOUR + 16 * HOUR),
      // A model's own week, and any window the mod does not know, read as words.
      limit('seven_day_opus', 69.4, 2 * HOUR),
      limit('seven_day_fable', 89.4, 41 * MINUTE),
      limit('spend_limit', 100),
      // Windows that have reset since the last response.
      limit('stale', 97, -HOUR),
      limit('just_reset', 97, 0),
    ],
  })

  expect(await row.texts()).toEqual([
    ...['52m', 'ctx', '213k'],
    ...['5h', '70% (warning)', '3h05m'],
    ...['wk', '90% (error)', '4d16h'],
    ...['wk opus', '69%'],
    ...['wk fable', '89% (warning)', '41m'],
    ...['spend limit', '100% (error)'],
  ])

  for (const [tokens, percent, text] of [
    [999, 69, '999'],
    [1000, 70, '1k (warning)'],
    [999_499, 89, '999k (warning)'],
    [999_500, 90, '1.0M (error)'],
    [1_240_000, undefined, '1.2M'],
  ] as const) {
    await row.measure({ promptCache, context: { tokens, percent, window: 2_000_000 } })
    expect(await row.texts()).toEqual(['52m', 'ctx', text])
  }
})

test('the bar: equal parts, burning down from the right, blue in every state', async ($, on) => {
  const row = await open($, on, {})

  for (const [promptCache, ...widths] of [
    [warm('1h', 52 * MINUTE + 30 * SECOND), 100, 100, 100, 100, 100, 25],
    [warm('1h', 2 * MINUTE + 30 * SECOND), 25, 0, 0, 0, 0, 0],
    [warm('5m', 2 * MINUTE + 30 * SECOND), 100, 100, 50, 0, 0],
    [COLD, 0, 0, 0, 0, 0, 0],
  ] as [Cache, ...number[]][]) {
    await row.measure({ promptCache, rateLimits: [limit('five_hour', 95)] })
    const parts = (await row.ui.findAll({ type: 'Box' })).filter(b => b.key?.startsWith('part-'))
    expect(parts.map(p => p.props.width)).toEqual(widths.map(w => `${w}%`))
    expect(parts.every(p => p.props.backgroundColor === '#4a9ff5')).toBe(true)
  }
})

test('no cache yet, or a survey in the band: the mod draws nothing of its own', async ($, on) => {
  const row = await open($, on, {})
  expect(await row.texts()).toEqual([])
  expect((await row.ui.find({ type: 'Text' }))?.text).toBe('empty band')

  await row.measure(LAPSING)
  expect(await row.texts()).not.toEqual([])
  await row.ui.redraw({ ...BAND.props, hasSurvey: true })
  expect(await row.texts()).toEqual([])
  expect((await row.ui.find({ type: 'Text' }))?.text).toBe('empty band')
})

test('the time counts down by itself, through a failed reading, by the second from 5:00', async ($, on) => {
  const row = await open($, on, { promptCache: warm('1h', 52 * MINUTE + 30 * SECOND) })
  const time = async () => (await row.texts())[0]

  // The shown minute changes 30 seconds on, not a whole minute on.
  await row.clock.advance(31 * SECOND)
  expect(await time()).toBe('51m')

  const { figures } = row
  row.figures = undefined
  await row.clock.advance(5 * MINUTE)
  expect(await time()).toBe('51m')
  row.figures = figures
  await row.clock.advance(MINUTE)
  expect(await time()).toBe('45m')

  await row.measure({ promptCache: warm('1h', 11 * MINUTE + 31 * SECOND) })
  expect(await time()).toBe('5:00')
  await row.clock.advance(SECOND + 100)
  expect(await time()).toBe('4:58')
  await row.clock.advance(5 * MINUTE)
  expect(await time()).toBe('cold (inactive)')
})

test('new figures show at once after a turn, within a minute without one, on one timer', async ($, on) => {
  const row = await open($, on, { promptCache: COLD })

  row.figures = { promptCache: warm('1h', HOUR) }
  await row.clock.advance(MINUTE + SECOND)
  expect(await row.texts()).toEqual(['58m'])

  await row.measure({ promptCache: COLD })
  row.figures = { promptCache: warm('1h', 2 * HOUR + MINUTE + SECOND) }
  row.readings = 0
  expect(await $.session.measure(TURN_ENDED)).toEqual({ changed: ['promptCache'] })
  expect(await row.texts()).toEqual(['120m'])

  // The turn, then one timer: 50 ms on and a minute after that. The timer the
  // turn replaced would add a reading of its own.
  await row.clock.advance(MINUTE + SECOND)
  expect(row.readings).toBe(3)
})

// What keeps the row whole at any width, from a phone (about 26 cells) to the
// app's full column (about 85): which groups there are and which of them gives way.
test('layout: the bar gives way before the buttons, the figures move down as one group', async ($, on) => {
  await open($, on, {
    ...LAPSING,
    context: holding(200_000),
    rateLimits: [limit('five_hour', 14), limit('seven_day', 8)],
  })

  for (const surface of ['desktop', 'mobile', 'vscode', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const box = async (key: string) => (await ui.find({ key }))?.props
    // In the apps the bar starts short and takes what the line has free; the
    // terminal keeps a bar of 18 cells, as high as the line.
    const [width, flexGrow, height, backgroundColor] =
      surface === 'terminal' ? [18, 0, 1, 'userMessageBackground'] : [6, 1, 0.2, 'promptBorder']
    const shrinks = { flexShrink: 1, minWidth: 0 }

    expect(await box('row')).toMatchObject({ flexWrap: 'wrap' })
    expect(await box('cache')).toMatchObject({ ...shrinks, flexGrow: 1, flexWrap: 'wrap' })
    expect(await box('head')).toMatchObject({ ...shrinks, flexGrow, flexWrap: 'wrap' })
    expect(await box('bar')).toMatchObject({ ...shrinks, flexGrow, width })
    expect(await box('track-0')).toMatchObject({ flexGrow: 1, height, backgroundColor })
    expect(await box('part-0')).toMatchObject({ height })
    expect(await box('time')).toMatchObject({ flexShrink: 0 })
    expect(await box('buttons')).toMatchObject({ flexShrink: 0 })
    // Closer together on a phone; VS Code's table turns the step into its cells.
    const columnGap = surface === 'mobile' ? 2 : surface === 'vscode' ? 3 : 'lg'
    expect(await box('figures')).toMatchObject({ flexWrap: 'wrap', columnGap })

    // The time, the bar and the buttons are one group; the note can go under them.
    expect((await ui.find({ key: 'head' }))?.text).toMatch(/^4:42.*Keep warm.*Compact$/)
    expect((await ui.find({ key: 'cache' }))?.text).toMatch(/about to lapse$/)
    expect((await ui.find({ key: 'figures' }))?.text).toMatch(/^ctx.*200k.*5h.*14%.*wk.*8%$/)
    // Digits of one width: the row does not twitch.
    const time = await ui.find({ type: 'Text', text: /^4:42$/ })
    expect(time?.props).toMatchObject({ tabular: true, bold: true })
    const dim = (await ui.findAll({ type: 'Text' })).filter(t => t.props.dimColor)
    expect(dim.map(t => t.text)).toEqual(['ctx', '5h', 'wk'])
    await ui.unmount()
  }
})

test('which buttons show: only where a press is worth it, none while Claude works', async ($, on) => {
  const row = await open($, on, {})

  for (const [promptCache, tokens, ...buttons] of [
    [warm('1h', 15 * MINUTE + SECOND), 199_999],
    // The last quarter of the lifetime.
    [warm('1h', 15 * MINUTE), 199_999, 'Keep warm'],
    [warm('5m', 76 * SECOND), 0],
    [warm('5m', 75 * SECOND), 0, 'Keep warm'],
    [warm('1h', 30 * MINUTE), 200_000, 'Compact'],
    [warm('1h', 15 * MINUTE), 200_000, 'Keep warm', 'Compact'],
    [COLD, 19_999],
    [COLD, 20_000, 'Compact'],
    [COLD, undefined],
  ] as [Cache, number | undefined, ...string[]][]) {
    await row.measure({ promptCache, ...(tokens !== undefined && { context: holding(tokens) }) })
    expect(await row.buttons()).toEqual(buttons)
    await row.ui.redraw(WORKING)
    expect(await row.buttons()).toEqual([])
    await row.ui.redraw(BAND.props)
  }
})

test('Keep warm: one press is one request, a second one before the answer is none', async ($, on) => {
  const row = await open($, on, LAPSING)
  const asked = gate()
  const answer = gate()
  row.fork = async () => {
    asked.open()
    await answer.passed
    // The read started the hour again.
    row.figures = { promptCache: warm('1h', HOUR) }

    return answered(186_000, 4)
  }
  expect((await row.ui.find({ key: 'keep-warm' }))?.props.variant).toBe('secondary')
  expect(row.forks).toBe(0)

  const first = row.press('keep-warm')
  await asked.passed
  await row.press('keep-warm')
  answer.open()
  await first
  expect(row.forks).toBe(1)
  expect(row.toasts).toEqual(['Cache kept warm: 186k tokens read'])
  // At once, with no tick of the clock; and nothing is left to keep warm.
  expect(await row.texts()).toEqual(['60m'])
  expect(await row.buttons()).toEqual([])
})

test('Keep warm: a toast says what each press came to, and the next one works again', async ($, on) => {
  const row = await open($, on, LAPSING)
  const failed = { isAnswered: false, reason: 'api-error', usage: spent(0, 0) } as const
  const cases: [Reply, string | RegExp][] = [
    [answered(180_000, 6_000), 'Cache kept warm: 180k tokens read'],
    // A small chat: the last answer is always new.
    [answered(50_000, 9_999), 'Cache kept warm: 50k tokens read'],
    [answered(50_000, 10_000), 'Cache partly lost: 50k tokens read, 10k written again'],
    // A tenth of all is still kept, a token more is not.
    [answered(180_000, 20_000), 'Cache kept warm: 180k tokens read'],
    [answered(180_000, 20_001), 'Cache partly lost: 180k tokens read, 20k written again'],
    [answered(90_000, 90_000), 'Cache partly lost: 90k tokens read, 90k written again'],
    [answered(90_000, 90_001), 'Keep warm missed the cache: 90k tokens were written again'],
    // No words in the reply: the cache was read all the same.
    [{ isAnswered: false, reason: 'empty-reply', usage: spent(20, 4) }, 'Cache kept warm: 20 tokens read'],
    [{ isAnswered: false, reason: 'nothing-to-fork' }, 'Nothing to keep warm yet'],
    [{ ...failed, status: 429, error: 'rate_limit' }, 'Keep warm hit the usage limit'],
    [{ ...failed, status: 529, error: 'overloaded' }, 'Keep warm failed: api-error'],
    [{ deny: 'the engine refused' }, /^Keep warm failed: .*the engine refused/],
  ]

  for (const [reply, toast] of cases) {
    row.fork = () => reply
    await row.press('keep-warm')
    expect(row.toasts.pop()).toMatch(toast)
  }
  expect(row.forks).toBe(cases.length)
  await row.clock.advance(31 * SECOND)
  expect((await row.texts())[0]).toBe('4:11')
})

test('Keep warm looks first: no request over a cache unread or with under 5 seconds left', async ($, on) => {
  const row = await open($, on, LAPSING)
  const tooLate = 'Too late to keep warm: the cache has lapsed'

  row.figures = undefined
  await row.press('keep-warm')
  row.figures = { promptCache: warm('1h', 5 * SECOND - 1) }
  await row.press('keep-warm')
  expect(row.forks).toBe(0)
  row.figures = { promptCache: warm('1h', 5 * SECOND) }
  await row.press('keep-warm')
  row.figures = { promptCache: COLD }
  await row.press('keep-warm')
  expect(row.forks).toBe(1)
  expect(row.toasts).toEqual([
    'Keep warm skipped: the cache could not be read',
    tooLate,
    'Cache kept warm: 186k tokens read',
    tooLate,
  ])
  // The press brought the row up to date.
  expect(await row.texts()).toEqual(['cold (inactive)'])
  expect(await row.buttons()).toEqual([])
})

test('Compact: the first press asks, one from half a second on compacts, once', async ($, on) => {
  const row = await open($, on, { promptCache: COLD, context: holding(186_000) })
  // As engine 2.1.355 reads after a compaction: a full lifetime, no size yet.
  row.compact = () => {
    row.figures = { promptCache: warm('1h', HOUR) }

    return {}
  }
  expect((await row.ui.find({ key: 'compact' }))?.props.variant).toBe('secondary')

  await row.press('compact')
  // A double click: the second press lands on the armed button too soon to count.
  await row.press('compact')
  await row.clock.advance(499)
  await row.press('compact')
  await row.clock.advance(1)
  expect(await row.buttons()).toEqual(['Confirm?'])
  expect(row.compacts).toBe(0)

  await row.press('compact')
  // The command runs from a timer, once the press itself has returned.
  expect(row.compacts).toBe(0)
  expect(await row.buttons()).toEqual([])
  expect(await row.texts()).toContain('Compacting…')
  await row.clock.advance(1)
  expect(row.compacts).toBe(1)
  expect(row.toasts).toEqual(['Conversation compacted'])
  // The figures of the compacted conversation at once: no measure follows a compaction.
  expect(await row.texts()).toEqual(['59m'])
})

test('Compact confirmed twice at once, or pressed while it runs: still one /compact', async ($, on) => {
  const row = await open($, on, { promptCache: warm('1h', 14 * MINUTE), context: holding(250_000) })
  const done = gate()
  row.compact = async () => {
    await done.passed

    return {}
  }
  await row.press('compact')
  await row.clock.advance(500)
  // All land on the armed button's draw. Keep warm sends no request over a
  // conversation about to be replaced.
  await Promise.all([row.press('compact'), row.press('compact'), row.press('keep-warm')])
  expect(row.forks).toBe(0)

  // Running, for as long as it takes and over a session start that is no reload: the text
  // stands where the buttons were, also where the engine counts the compaction as work.
  await row.clock.advance(20 * SECOND)
  await $.session.start(LAUNCH)
  for (const props of [WORKING, BAND.props]) {
    await row.ui.redraw(props)
    expect(await row.texts()).toEqual(['13m', 'Compacting…', 'ctx', '250k'])
    expect(await row.buttons()).toEqual([])
  }
  expect(row.compacts).toBe(1)

  // Done: a press asks again.
  done.open()
  await row.clock.advance(1)
  expect(await row.buttons()).toEqual(['Keep warm', 'Compact'])
  await row.press('compact')
  expect(await row.buttons()).toEqual(['Keep warm', 'Confirm?'])
})

test('Compact left armed asks again: after five seconds of its own, and after a reload', async ($, on) => {
  const row = await open($, on, { promptCache: COLD, context: holding(186_000) })
  await row.press('compact')
  await row.clock.advance(5 * SECOND - 1)
  expect(await row.buttons()).toEqual(['Confirm?'])
  await row.clock.advance(1)
  expect(await row.buttons()).toEqual(['Compact'])

  // A run, then armed again: the timer of the press before it is off.
  await row.press('compact')
  await row.clock.advance(500)
  await row.press('compact')
  await row.clock.advance(3 * SECOND)
  expect(row.compacts).toBe(1)
  await row.press('compact')
  await row.clock.advance(3 * SECOND)
  expect(await row.buttons()).toEqual(['Confirm?'])

  // A reload runs `session.start` again and keeps the state.
  await $.session.start(LAUNCH)
  expect(await row.buttons()).toEqual(['Compact'])
  expect(row.compacts).toBe(1)
})

test('Compact that rejects or could not start: a toast says why and the button is back', async ($, on) => {
  const row = await open($, on, { promptCache: COLD, context: holding(186_000) })

  for (const [compact, toast] of [
    // The reason of a call that rejects is the kit's own.
    [() => Promise.reject(new Error('a turn is running')), /^Could not compact: \S/],
    // Engine 2.1.355 before the first turn: it resolves, with the reason as text.
    [() => ({ text: 'Error: No messages to compact' }), /^Compact: Error: No messages to compact$/],
  ] as const) {
    row.compact = compact
    await row.press('compact')
    await row.clock.advance(500)
    await row.press('compact')
    await row.clock.advance(1)
    expect(row.toasts.pop()).toMatch(toast)
    expect(await row.buttons()).toEqual(['Compact'])
  }
  expect(row.compacts).toBe(2)
})

// What the mod's store holds of a session closed with `left` to go.
const closed = (left: number, id = 's1') =>
  new Map<string, unknown>([[`last:${id}`, { ...warm('1h', left), recacheTokens: 186_000 }]])
// What the engine says of a session opened again, before its first answer (2.1.358).
const REOPENED = { promptCache: undefined, context: holding(186_000) }

test('a session opened again shows the kept time until its first answer or a compaction', async ($, on) => {
  const row = await open($, on, REOPENED, closed(14 * MINUTE))
  expect(await row.texts()).toEqual(['14m', 'ctx', '186k'])
  // Nothing was sent yet in this session: there is no request for Keep warm to repeat.
  expect(await row.buttons()).toEqual([])
  await row.clock.advance(MINUTE)
  expect((await row.texts())[0]).toBe('13m')

  // The engine has no context size from a compaction to the next answer.
  await row.measure({ promptCache: undefined })
  expect(await row.texts()).toEqual([])
  await row.measure(LAPSING)
  expect(await row.buttons()).toEqual(['Keep warm'])
})

test('a session opened after its cache lapsed says cold and what a message rewrites', async ($, on) => {
  const row = await open($, on, REOPENED, closed(-HOUR))
  const note = 'next message rewrites 186k tokens (inactive)'
  expect(await row.texts()).toEqual(['cold (inactive)', note, 'ctx', '186k'])
  expect(await row.buttons()).toEqual(['Compact'])
})

test("another session's figures are not shown", async ($, on) => {
  const row = await open($, on, REOPENED, closed(14 * MINUTE, 's2'))
  expect(await row.texts()).toEqual([])
})

test('the figures are kept once per change, for the last 200 sessions', async ($, on) => {
  const stored = new Map<string, unknown>(Array.from({ length: 201 }, (_, n) => [`last:old${n}`, 0]))
  const promptCache = { ...warm('1h', 50 * MINUTE), recacheTokens: 186_000 }
  const row = await open($, on, { promptCache }, stored)

  // 201 old ones and this one: the two first seen go.
  expect(stored.size).toBe(200)
  expect(stored.has('last:old1')).toBe(false)
  expect(stored.has('last:old2')).toBe(true)
  expect(stored.get('last:s1')).toEqual(promptCache)

  // Nothing new to keep: the ticks that follow write nothing.
  stored.delete('last:s1')
  await row.clock.advance(3 * MINUTE)
  expect(stored.has('last:s1')).toBe(false)
})

test('a store that fails costs the row nothing', async ($, on) => {
  const row = await open($, on, LAPSING, null)
  expect((await row.texts())[0]).toBe('4:42')
  // Still by the second, not by the minute of a failed reading.
  await row.clock.advance(2 * SECOND)
  expect((await row.texts())[0]).toMatch(/^4:(40|39)$/)
  await row.press('keep-warm')
  expect(row.toasts).toEqual(['Cache kept warm: 186k tokens read'])
})

// A turn that ended warm, the engine's list of the latest miss as it stands then.
const after = (lastMissCauses?: Causes, recacheTokens?: number): Figures => ({
  promptCache: { ...warm('1h', 58 * MINUTE), lastMissCauses, recacheTokens },
})
const TOOLS = 'cache missed: tools changed, up to 182k tokens written again (inactive)'

test('a miss the row did not foretell: why, until the next turn starts', async ($, on) => {
  const row = await open($, on, after())
  await row.measure(after(['tools_changed'], 182_000))
  expect(await row.texts()).toEqual(['58m', TOOLS])

  // A second reading of the same turn, and a subagent's turn, leave it.
  await row.measure(after(['tools_changed'], 182_000))
  await $.turn.start({ text: '', turnId: 't', agentId: 'agent-1' })
  expect(await row.texts()).toEqual(['58m', TOOLS])

  // The next turn clears it; the engine's list stays filled and is not told again.
  await $.turn.start({ text: '', turnId: 't' })
  expect(await row.texts()).toEqual(['58m'])
  await row.measure(after(['tools_changed'], 182_000))
  expect(await row.texts()).toEqual(['58m'])

  // About to lapse is said in its place.
  await row.measure(after(['effort_changed'], 182_000))
  expect((await row.texts()).length).toBe(2)
  await row.measure({ promptCache: { ...LAPSING.promptCache, lastMissCauses: ['effort_changed'] } })
  expect(await row.texts()).toEqual(['4:42', 'about to lapse (inactive)'])

  // The conversation is gone (`/clear`): the row goes, nothing fails.
  await row.measure({})
  expect(await row.texts()).toEqual([])
})

test('a miss over a cache the row called cold is no news, whatever the cause', async ($, on) => {
  // Already there at the first reading (the mod was loaded late): not known to be new.
  const row = await open($, on, after(['tools_changed'], 182_000))
  expect(await row.texts()).toEqual(['58m'])

  // Warm again after a pause: the list as it was, or with a change made meanwhile.
  for (const cause of ['tools_changed', 'model_changed'] as const) {
    await row.measure({ promptCache: { ...COLD, lastMissCauses: ['tools_changed'] } })
    await row.measure(after([cause], 182_000))
    expect(await row.texts()).toEqual(['58m'])
  }
})

test('a miss: which causes and sizes are silent, and how the causes read', async ($, on) => {
  const row = await open($, on, after())
  const vague = "cache missed on Anthropic's side or for an unknown reason (inactive)"

  for (const [causes, size, ...note] of [
    [['tools_changed'], 182_000, TOOLS],
    // A foretold one takes the note of the one before away.
    [['ttl_expired_5m'], 182_000],
    [['ttl_expired_1h', 'tools_changed'], 182_000],
    [['messages_rewritten'], 182_000],
    [['tools_changed'], 19_999],
    [['model_changed'], undefined],
    [['effort_changed'], 20_000, 'cache missed: effort changed, up to 20k tokens written again (inactive)'],
    [['unknown'], 182_000, vague],
    // The list is empty again.
    [undefined, 182_000],
    [['likely_server_side'], 182_000, vague],
    [['unknown', 'tools_changed'], 182_000, TOOLS],
    [
      ['model_changed', 'system_prompt_changed'],
      182_000,
      'cache missed: model changed, system prompt changed, up to 182k tokens written again (inactive)',
    ],
  ] as [Causes, number | undefined, ...string[]][]) {
    await row.measure(after(causes, size))
    expect(await row.texts()).toEqual(['58m', ...note])
  }
})
