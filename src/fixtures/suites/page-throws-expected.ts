import {test, vi} from 'vitest'
import {expectPageException} from '../../vitest/index.ts'

test.fails('Scenario: The editor throws the exception the test expects', async (context) => {
  vi.useFakeTimers()
  const typing = expectPageException(context, /getSnapshot failed/)
    .thumb.keys('kyou')
    .space()
    .run()
  await Promise.allSettled([typing, vi.runAllTimersAsync()])
  await typing
})
