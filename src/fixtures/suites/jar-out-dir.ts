import {expect, test} from 'vitest'
import {jar} from '../../vitest/jar.ts'

test('Scenario: A run without the device session thumbjar run prepares', async (context) => {
  await expect(jar(context).thumb.enter().run()).rejects.toThrow(
    'Start the command with `thumbjar run`, which prepares the device and names its session in THUMBJAR_SESSION.',
  )
})
