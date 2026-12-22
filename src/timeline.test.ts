import {
  mkdtempSync,
  readFileSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {JSDOM} from 'jsdom'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {collectArtifacts, withDeadline} from './device/util.ts'
import {connectJar} from './page.ts'
import {Timeline} from './timeline.ts'

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {...fs, writeSync: vi.fn(fs.writeSync)}
})

let out: string
let field: HTMLTextAreaElement
let disconnect: () => void
const model = vi.fn(() => '')
const send = vi.fn(async (expression: string) => await window.eval(expression))
const files = () =>
  readdirSync(out, {recursive: true})
    .filter((file) => String(file).endsWith('timeline.jsonl'))
    .map((file) => join(out, String(file)))
const rows = () =>
  readFileSync(files()[0]!, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
function mount() {
  disconnect = connectJar({field, getText: model, timeline: true})
}

beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), 'jar-timeline-'))
  const dom = new JSDOM('<textarea></textarea>', {runScripts: 'outside-only'})
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  for (const key of [
    'HTMLTextAreaElement',
    'HTMLInputElement',
    'InputEvent',
    'CompositionEvent',
  ] as const) {
    vi.stubGlobal(key, dom.window[key])
  }
  field = document.querySelector('textarea')!
  mount()
})
afterEach(() => {
  disconnect()
  window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  rmSync(out, {recursive: true, force: true})
})

test('a lost reply after acknowledgement retries only the read across a remount', async () => {
  const timeline = new Timeline(out, 'call', 1, send)
  const artifacts: string[] = []
  await collectArtifacts(
    (path) => artifacts.push(path),
    () => timeline.checkpoint('baseline'),
  )
  expect(artifacts).toEqual(files())
  timeline.step = 1
  field.dispatchEvent(new CompositionEvent('compositionstart'))
  disconnect()
  mount()
  field.dispatchEvent(new CompositionEvent('compositionend'))
  send.mockImplementationOnce(async (expression) => {
    await window.eval(expression)
    throw new Error('lost reply')
  })
  await timeline.checkpoint('boundary')
  send
    .mockImplementationOnce(async (expression) => await window.eval(expression))
    .mockRejectedValueOnce(new Error('lost ack'))
  await timeline.checkpoint('finish')
  expect(model).toHaveBeenCalledTimes(2)
  expect(rows().map((row) => [row.seq, row.kind, row.generation])).toEqual([
    [1, 'baseline', 1],
    [2, 'start', 1],
    [3, 'event', 1],
    [4, 'disconnect', 1],
    [5, 'event', 2],
    [6, 'boundary', 2],
    [7, 'complete', undefined],
  ])
})

test.each(['bytes', 'entries'])(
  'timeline bounds %s including metadata and stops sampling',
  async (limit) => {
    const timeline = new Timeline(out, 'call', 1, send)
    await timeline.checkpoint('baseline')
    const data = limit === 'bytes' ? '日'.repeat(5000) : ''
    for (let index = 0; index < 1100; index++) {
      field.dispatchEvent(new CompositionEvent('compositionupdate', {data}))
    }
    timeline.step = 1
    await timeline.checkpoint('boundary')
    const saved = rows()
    expect(readFileSync(files()[0]!).length).toBeLessThanOrEqual(1048576)
    expect(saved.length).toBeLessThanOrEqual(1024)
    expect(saved.at(-1).kind).toEqual('incomplete')
    expect(saved.at(-1).dropped).toEqual(1104 - saved.length)
    expect(model).toHaveBeenCalledOnce()
  },
)

test.each(['abort', 'disconnect', 'transport'])(
  'a lost tail retains the durable prefix: %s',
  async (reason) => {
    const controller = new AbortController()
    const timeline = new Timeline(out, 'call', 1, send, controller.signal)
    await timeline.checkpoint('baseline')
    if (reason === 'abort') {
      controller.abort()
    }
    if (reason === 'disconnect') {
      disconnect()
    }
    if (reason === 'transport') {
      send.mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error())
    }
    await timeline.checkpoint('failed')
    expect(rows().map((row) => row.kind)).toEqual([
      'baseline',
      'start',
      'incomplete',
    ])
    if (reason === 'abort') {
      expect(send).toHaveBeenCalledOnce()
    }
  },
)

test('aborting a hung recovery seals the prefix without another device request', async () => {
  const controller = new AbortController()
  const timeline = new Timeline(out, 'call', 1, send, controller.signal)
  await timeline.checkpoint('baseline')
  const hung = Promise.withResolvers<void>()
  send.mockImplementationOnce(() => hung.promise)
  const recovery = timeline.checkpoint('failed')
  controller.abort()
  await recovery
  hung.reject(new Error('late transport loss'))
  await timeline.checkpoint('finish')
  expect(send).toHaveBeenCalledTimes(2)
  expect(rows().at(-1).reason).toEqual('aborted')
})

test('a short write warns without acknowledging or resuming the partial file on retry', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const timeline = new Timeline(out, 'call', 1, send)
  await timeline.checkpoint('baseline')
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
  vi.mocked(writeSync).mockImplementationOnce((file, data) =>
    fs.writeSync(file, Buffer.from(data).subarray(0, 4)),
  )
  timeline.step = 1
  await timeline.checkpoint('boundary')
  await timeline.checkpoint('finish')
  const first = files()[0]!
  const partial = readFileSync(first, 'utf8')
  expect(partial.endsWith('\n')).toBe(false)
  expect(partial).not.toContain('"complete"')
  expect(send).toHaveBeenCalledTimes(2)
  expect(warning).toHaveBeenCalledWith('Could not write timeline.jsonl')
  const retry = new Timeline(out, 'call-retry', 0, send)
  await retry.checkpoint('baseline')
  await retry.checkpoint('finish')
  expect(files()).toHaveLength(2)
  expect(readFileSync(first, 'utf8')).toEqual(partial)
  expect(
    readFileSync(
      files().find((file) => file !== first)!,
      'utf8',
    ),
  ).toContain('"complete"')
})

test('timeline output refuses path escapes and symlinks', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  symlinkSync(out, join(out, 'link'))
  for (const name of ['../call', 'link/call', join(out, 'absolute')]) {
    await new Timeline(out, name, 0, send).checkpoint('baseline')
  }
  expect(warning).toHaveBeenCalledTimes(3)
  expect(send).not.toHaveBeenCalled()
  expect(readdirSync(out)).toEqual(['link'])
})

test('a recording takes the stem of its call and keeps its attempt id in the rows', async () => {
  const directory = join(out, 'ja-JP', 'case', '1')
  mkdirSync(directory, {recursive: true})
  const stem = join('ja-JP', 'case', '1', 'case')
  for (const name of [stem, `${stem}-retry`]) {
    await new Timeline(out, name, 0, send).checkpoint('baseline')
  }
  expect(readdirSync(directory)).toEqual([
    'case-retry.timeline.jsonl',
    'case.timeline.jsonl',
  ])
  const attempts = readdirSync(directory).map(
    (file) =>
      JSON.parse(readFileSync(join(directory, file), 'utf8').split('\n')[0]!)
        .attempt,
  )
  expect(new Set(attempts).size).toBe(2)
})

test.each(['out is a link', 'an ancestor of out is a link'])(
  'a timeline is written when %s',
  async (where) => {
    const real = join(out, 'real')
    mkdirSync(join(real, 'out', 'call'), {recursive: true})
    symlinkSync(real, join(out, 'link'))
    symlinkSync(join(real, 'out'), join(out, 'out-link'))
    const root =
      where === 'out is a link'
        ? join(out, 'out-link')
        : join(out, 'link', 'out')
    await new Timeline(root, join('call', 'call'), 0, send).checkpoint(
      'baseline',
    )
    expect(readdirSync(join(realpathSync(real), 'out', 'call'))).toEqual([
      'call.timeline.jsonl',
    ])
  },
)

test('a link below out is refused and a recording is never overwritten', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  mkdirSync(join(out, 'real'))
  symlinkSync(join(out, 'real'), join(out, 'below'))
  await new Timeline(out, 'below/call', 0, send).checkpoint('baseline')
  expect(readdirSync(join(out, 'real'))).toEqual([])
  await new Timeline(out, 'call', 0, send).checkpoint('baseline')
  const saved = readFileSync(files()[0]!, 'utf8')
  await new Timeline(out, 'call', 0, send).checkpoint('baseline')
  expect(readFileSync(files()[0]!, 'utf8')).toEqual(saved)
  expect(warning).toHaveBeenCalledTimes(2)
})

test('a deadline that expires during an exchange ends the recording as a deadline', async () => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  try {
    const call = withDeadline('call', 60, async () => {
      const timeline = new Timeline(out, 'call', 1, send)
      await timeline.checkpoint('baseline')
      send.mockImplementationOnce(() => new Promise(() => {}))
      timeline.step = 1
      await timeline.checkpoint('boundary')
      await timeline.checkpoint('finish')
    })
    const settled = call.catch(() => {})
    await vi.advanceTimersByTimeAsync(61_000)
    await settled
  } finally {
    vi.useRealTimers()
  }
  expect(send).toHaveBeenCalledTimes(2)
  expect(rows().map((row) => row.kind)).toEqual([
    'baseline',
    'start',
    'incomplete',
  ])
  expect(rows().at(-1)).toEqual({
    version: 1,
    attempt: rows()[0].attempt,
    seq: 3,
    step: 1,
    kind: 'incomplete',
    reason: 'deadline',
  })
})

test('an exchange is not cut off at a second when the transport still answers', async () => {
  const timeline = new Timeline(out, 'call', 1, send)
  await timeline.checkpoint('baseline')
  send.mockImplementationOnce(async (expression) => {
    await new Promise((resolve) => setTimeout(resolve, 1200))
    return await window.eval(expression)
  })
  timeline.step = 1
  await timeline.checkpoint('boundary')
  await timeline.checkpoint('finish')
  expect(rows().map((row) => row.kind)).toEqual([
    'baseline',
    'start',
    'boundary',
    'complete',
  ])
})

test('exchanges keep one abort listener on the call signal', async () => {
  const controller = new AbortController()
  const add = vi.spyOn(controller.signal, 'addEventListener')
  const combine = vi.spyOn(AbortSignal, 'any')
  const timeline = new Timeline(out, 'call', 3, send, controller.signal)
  await timeline.checkpoint('baseline')
  for (const step of [1, 2, 3]) {
    timeline.step = step
    await timeline.checkpoint('boundary')
  }
  await timeline.checkpoint('finish')
  expect(add).toHaveBeenCalledTimes(1)
  expect(combine).not.toHaveBeenCalled()
})

test('aborting a hung final acknowledgement releases the original failure', async () => {
  const controller = new AbortController()
  const timeline = new Timeline(out, 'call', 1, send, controller.signal)
  await timeline.checkpoint('baseline')
  const sent = Promise.withResolvers<void>()
  send
    .mockImplementationOnce(async (expression) => await window.eval(expression))
    .mockImplementationOnce(() => {
      sent.resolve()
      return new Promise(() => {})
    })
  const recovery = timeline.checkpoint('failed')
  await sent.promise
  controller.abort()
  expect(
    await Promise.race([
      recovery.then(() => 'released'),
      new Promise((resolve) => setImmediate(() => resolve('blocked'))),
    ]),
  ).toEqual('released')
  expect(send).toHaveBeenCalledTimes(3)
  expect(rows().at(-1).kind).toEqual('complete')
})
