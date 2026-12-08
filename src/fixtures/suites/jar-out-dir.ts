import {expect, test} from 'vitest'
import {jar} from '../../vitest/jar.ts'

test('Scenario: A run without the out directory global setup provides', async (context) => {
  await expect(jar(context).thumb.enter().run()).rejects.toThrow(
    "`jar(context).run()` needs the out directory thumbjar's global setup provides; define the project with `jarProject`.",
  )
})
