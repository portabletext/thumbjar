import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {runOnDevice} from '../../driver.ts'

const realFetch = globalThis.fetch
const fetched: string[] = []
beforeEach(() => {
  fetched.length = 0
  vi.stubGlobal('fetch', (input: string | URL | Request) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    fetched.push(url)
    if (url.includes('nonexistent')) {
      return Promise.resolve(new Response('Not Found', {status: 404}))
    }
    return Promise.resolve(new Response('OK', {status: 200}))
  })
})
afterEach(() => {
  vi.stubGlobal('fetch', realFetch)
})

test('Scenario: Default page uses the project page', async (context) => {
  vi.useFakeTimers()
  gboardDevice.reset()
  const running = runOnDevice(context, {
    steps: [{type: 'page', action: 'load', args: 'foo'}, {type: 'enter'}],
  })
  await vi.runAllTimersAsync()
  const run = await running
  expect(run.text).toEqual('foo\n')
})

test('Scenario: Sibling page resolves to the same directory', async (context) => {
  vi.useFakeTimers()
  gboardDevice.reset()
  const running = runOnDevice(context, {
    page: 'plain.html',
    steps: [{type: 'page', action: 'load', args: 'bar'}, {type: 'enter'}],
  })
  await vi.runAllTimersAsync()
  const run = await running
  expect(run.text).toEqual('bar\n')
  expect(fetched).toEqual(['http://localhost:8765/plain.html'])
})

test('Scenario: Subdirectory page resolves under the served directory', async (context) => {
  vi.useFakeTimers()
  gboardDevice.reset()
  const running = runOnDevice(context, {
    page: 'sub/page.html',
    steps: [{type: 'page', action: 'load', args: 'baz'}, {type: 'enter'}],
  })
  await vi.runAllTimersAsync()
  const run = await running
  expect(run.text).toEqual('baz\n')
  expect(fetched).toEqual(['http://localhost:8765/sub/page.html'])
})

test.for([
  '../outside.html',
  '%2e%2e/outside.html',
  '.%2e/outside.html',
  '%2E./outside.html',
  '..\\outside.html',
  '%2e%2e%2foutside.html',
  'sub/../../outside.html',
  '..?x',
  '..#x',
  '/abs.html',
  ' /abs.html',
  '\\abs.html',
  '//evil.com/page.html',
  'http://evil.com/page.html',
  'http://probe.invalid/dir/outside.html',
  '//probe.invalid/dir/outside.html',
  'http://localhost:8765/outside.html',
  ' http://localhost:8765/outside.html',
  'C:\\page.html',
  '%E0%A4%A.html',
])(
  'Scenario: Page %j outside the page directory is rejected before device activity',
  async (page, context) => {
    gboardDevice.reset()
    await expect(
      runOnDevice(context, {page, steps: [{type: 'enter'}]}),
    ).rejects.toThrow(
      `page ${JSON.stringify(page)} must be a relative URL inside the project page's directory`,
    )
    expect(fetched).toEqual([])
    expect(gboardDevice.calls).toEqual([])
  },
)

test('Scenario: A query or fragment is kept and not read as a path', async (context) => {
  vi.useFakeTimers()
  gboardDevice.reset()
  const running = runOnDevice(context, {
    page: 'plain.html?next=/../other#a/../',
    steps: [{type: 'page', action: 'load', args: 'q'}, {type: 'enter'}],
  })
  await vi.runAllTimersAsync()
  await running
  expect(fetched).toEqual([
    'http://localhost:8765/plain.html?next=/../other#a/../',
  ])
})

test('Scenario: A page whose file name has a # or % is given encoded, as the project page is', async (context) => {
  vi.useFakeTimers()
  gboardDevice.reset()
  for (const page of ['my%20page%231.html', '100%25.html']) {
    const running = runOnDevice(context, {
      page,
      steps: [{type: 'page', action: 'load', args: 'e'}, {type: 'enter'}],
    })
    await vi.runAllTimersAsync()
    await running
  }
  expect(fetched).toEqual([
    'http://localhost:8765/my%20page%231.html',
    'http://localhost:8765/100%25.html',
  ])
})

test('Scenario: Missing page fails before device activity', async (context) => {
  vi.useFakeTimers()
  gboardDevice.reset()
  const running = runOnDevice(context, {
    page: 'nonexistent.html',
    steps: [{type: 'enter'}],
  }).catch((error: Error) => error.message)
  await vi.runAllTimersAsync()
  const error = await running
  expect(error).toMatch(/^No test page at /)
  expect(gboardDevice.calls).toEqual([])
})

test('Scenario: An unsupported step with a missing page is skipped without fetching', async (context) => {
  gboardDevice.reset()
  await runOnDevice(context, {
    page: 'nonexistent.html',
    steps: [{type: 'compose', letters: '💥'}],
  })
  expect(fetched).toEqual([])
  expect(gboardDevice.calls).toEqual([])
})
