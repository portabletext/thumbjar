import {join} from 'node:path'
import {jar} from 'thumbjar/vitest'
import {expect, test, vi} from 'vitest'
import {readSession, writeSession} from '../../src/session.ts'

test('Scenario: Typing into a short field leaves its box unchanged', async (context) => {
  const session = readSession(process.env.THUMBJAR_SESSION!)!
  const file = join(session.out, 'short-field-session.json')
  writeSession(file, {
    ...session,
    pageUrl: new URL('short-field.html', session.pageUrl).href,
  })
  vi.stubEnv('THUMBJAR_SESSION', file)
  context.onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const run = await jar(context).thumb.type('ab').run()
  const {initial, current, touches} = run.state as {
    initial: {height: number}
    current: unknown
    touches: number
  }
  expect(initial.height).toBe(30)
  expect(current).toEqual(initial)
  expect(touches).toBeGreaterThan(0)
  expect(run.text).toBe('ab')
})
