import {test} from 'vitest'
import {expectPageException} from '../../vitest/jar.ts'

// Tests that catch the refusal of a declaration made wrongly, then skip. The refusal stays on the file.

/** Declare, catch the refusal named by `part`, and skip as a test whose case is unavailable would. */
function declareThenSkip(
  context: Parameters<typeof expectPageException>[0],
  part: string,
) {
  try {
    expectPageException(context, /getSnapshot failed/)
    if (part === 'again') {
      expectPageException(context, /getSnapshot failed/)
    }
  } catch (error) {
    if (!String(error).includes(part)) {
      throw error
    }
    context.skip('unavailable case')
  }
}

test.fails(
  'Scenario: A retry count, caught, then skipped',
  {retry: 1},
  (context) => declareThenSkip(context, 'more than once'),
)

test.fails(
  'Scenario: A retry object, caught, then skipped',
  {retry: {count: 1}},
  (context) => declareThenSkip(context, 'more than once'),
)

test.fails(
  'Scenario: A repeat, caught, then skipped',
  {repeats: 1},
  (context) => declareThenSkip(context, 'more than once'),
)

test('Scenario: A declaration outside test.fails, caught, then skipped', (context) =>
  declareThenSkip(context, 'only goes in'))

test.fails('Scenario: A second declaration, caught, then skipped', (context) =>
  declareThenSkip(context, 'again'))
