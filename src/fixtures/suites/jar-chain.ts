import {expect, test} from 'vitest'
import {jar} from '../../vitest/jar.ts'

test('Scenario: Pressing Enter through the chain', async (context) => {
  const run = await jar(context).thumb.enter().run()

  expect(run.text).toEqual('foo\n')
})

test('Scenario: A chain that never runs', (context) => {
  jar(context).thumb.enter()
})

test('Scenario: A chain that never runs, in a test that also failed', (context) => {
  jar(context).thumb.enter()
  throw new Error('the editor failed')
})

test('Scenario: Running a chain twice', async (context) => {
  const chain = jar(context).thumb.enter()
  await chain.run()

  expect(() => chain.run()).toThrow(
    'This `jar(context)` chain already ran. Start another one with `jar(context)`.',
  )
  expect(() => chain.enter()).toThrow(
    'This `jar(context)` chain already ran. Start another one with `jar(context)`.',
  )
})

test('Scenario: A chain built after a skipped step check', async (context) => {
  await jar(context).thumb.keys('kyou').pick('今日').run()
})

test('Scenario: The errors of the chains', (context) => {
  const errors = Object.fromEntries(
    context.task.file.tasks.flatMap((task) =>
      task.type === 'test' && task.result?.state === 'fail'
        ? [[task.name, task.result.errors?.map((error) => error.message)]]
        : [],
    ),
  )

  expect(errors).toEqual({
    'Scenario: A chain that never runs': [
      'A `jar(context)` chain in "Scenario: A chain that never runs" never ran. End it with `.run()` and await what it returns.',
    ],
    'Scenario: A chain that never runs, in a test that also failed': [
      'the editor failed',
    ],
  })
})
