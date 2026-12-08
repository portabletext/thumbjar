import {expect, test} from 'vitest'
import {jar} from '../../vitest/jar.ts'

test('Scenario: A run the test does not await', (context) => {
  void jar(context).thumb.enter().run()
})

test.fails('Scenario: A run not awaited in a test marked fails', (context) => {
  void jar(context).thumb.enter().run()
})

test('Scenario: An awaited run that rejects', async (context) => {
  await expect(jar(context).thumb.enter().run()).rejects.toThrow(
    'no Gboard enter key',
  )
})

test('Scenario: The errors of the unawaited runs', (context) => {
  const errors = Object.fromEntries(
    context.task.file.tasks.flatMap((task) =>
      task.type === 'test' && task.result?.state === 'fail'
        ? [[task.name, task.result.errors?.map((error) => error.message)]]
        : [],
    ),
  )

  expect(errors).toEqual({
    'Scenario: A run the test does not await': [
      'A `jar(context)` chain in "Scenario: A run the test does not await" started `.run()` without awaiting what it returns. Await what `.run()` returns.',
    ],
  })
})
