import {test} from 'vitest'
import {jar} from '../../vitest/jar.ts'

// Run without `jarProject`'s provided context, so `.run()` rejects before its first wait.

test('Scenario: An unawaited run that rejects at once', (context) => {
  void jar(context).thumb.enter().run()
})

test.fails('Scenario: An unawaited run that rejects at once, in a test marked fails', (context) => {
  void jar(context).thumb.enter().run()
})
