import {expect, test} from 'vitest'
import {jar} from '../../vitest/jar.ts'

test('Scenario: A chain in a test that skips itself before running it', (context) => {
  jar(context).thumb.enter()
  context.skip()
})

test('Scenario: A test that times out while its awaited run is in flight', async (context) => {
  await jar(context).thumb.enter().run()
}, 300)

test.fails('Scenario: A chain in a test marked fails that skips itself before running it', (context) => {
  jar(context).thumb.enter()
  context.skip()
})

test.fails('Scenario: A test marked fails that times out while its awaited run is in flight', async (context) => {
  await jar(context).thumb.enter().run()
}, 300)

test('Scenario: The errors of the tests that ended early', (context) => {
  const errors = Object.fromEntries(
    context.task.file.tasks.flatMap((task) =>
      task.type === 'test' && task.result?.errors?.length
        ? [[task.name, task.result.errors.map((error) => error.message)]]
        : [],
    ),
  )

  expect(errors).toEqual({
    'Scenario: A test that times out while its awaited run is in flight': [
      'Test timed out in 300ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".',
    ],
  })
})
