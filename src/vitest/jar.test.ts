import {mkdtempSync, readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, test, vi} from 'vitest'
import type {Step} from '../steps.ts'
import {runSuite, writeSuiteSession} from '../suite.test-support.ts'
import {
  expectConversionRowGone,
  expectFailure,
  expectPageException,
  jar,
} from './jar.ts'

const submitted = vi.hoisted(() => ({steps: [] as unknown[]}))

// Each `.run()` drives the steps through the core's chain; this records them in place of driving, so a
// test reads what the chain submits. The fixture suites run in their own Vitest, where this mock does not
// apply.
vi.mock(import('../chain.ts'), async (importOriginal) => {
  const {createChain} = await importOriginal()
  return {
    ...(await importOriginal()),
    createChain: (drive: (steps: Step[]) => Promise<unknown>) =>
      createChain((steps) => {
        submitted.steps = structuredClone(steps)
        void drive
        return Promise.resolve({
          steps: [],
          text: '',
          selection: null,
          events: [],
        })
      }),
  }
})

/** The steps the chain's `.run()` submits. */
async function submittedSteps(chain: {run(): Promise<unknown>}) {
  submitted.steps = []
  await chain.run()
  return submitted.steps
}

const root = fileURLToPath(new URL('../..', import.meta.url))

// The device `thumbjar run` prepared for these suites, which `openJar` reads.
const EN_SESSION = writeSuiteSession({
  device: 'android',
  keyboard: 'en-US',
  out: mkdtempSync(join(tmpdir(), 'thumbjar-jar-')),
})

/** A context the chain can hold without a test to report to. */
function fakeContext(fails = false) {
  return {
    signal: new AbortController().signal,
    skip: () => {},
    task: {name: 'a test', fails},
    onTestFinished: () => {},
  } as never
}

describe(jar.name, () => {
  test('builds the steps of the chain, page side and finger side', async () => {
    const chain = jar(fakeContext())
      .page('load', 'x')
      .thumb.keys('kyou')
      .pick('今日')
      .keys('kyo')
      .page('remoteBold')
      .thumb.keys('u')
      .space()
      .keys('desu')
      .type('# **bold**')
      .enter()
      .backspace()
      .backspace(3)
      .page('clear')
      .steps([{type: 'enter'}])

    expect(await submittedSteps(chain)).toEqual([
      {type: 'page', name: 'load', args: 'x'},
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'compose', letters: 'kyo', commit: 'none'},
      {type: 'page', name: 'remoteBold'},
      {type: 'compose', letters: 'u', commit: 'space'},
      {type: 'compose', letters: 'desu', commit: 'none'},
      {type: 'type', text: '# **bold**'},
      {type: 'enter'},
      {type: 'backspace', times: 1},
      {type: 'backspace', times: 3},
      {type: 'page', name: 'clear'},
      {type: 'enter'},
    ] satisfies Step[])
  })

  test('returns the same builder from every method, so a shared prefix cannot branch', () => {
    const chain = jar(fakeContext())
    const thumb = chain.thumb
    const keyed = thumb.keys('a')

    expect([thumb, keyed, keyed.pick('あ'), chain.page('x')]).toEqual(
      Array(4).fill(chain),
    )
    expect(
      [thumb, keyed, chain.steps([]), thumb.enter()].map((builder) =>
        Object.is(builder, chain),
      ),
    ).toEqual([true, true, true, true])
  })

  test('tapCaret adds its step and, like enter, ends the place where pick and space may commit', async () => {
    const after = jar(fakeContext())
      .thumb.keys('kyou')
      .tapCaret() as unknown as {
      space: () => unknown
    }

    expect(() => after.space()).toThrow(
      '`.pick` and `.space` commit the word `.keys` typed, so they go directly after `.keys`',
    )
    const tapped = jar(fakeContext()).thumb.keys('a').tapCaret()
    // @ts-expect-error `.space` commits the word `.keys` typed, and `.tapCaret` came between
    expect(() => tapped.space()).toThrow()
    expect(
      await submittedSteps(
        jar(fakeContext()).thumb.keys('kyou').tapCaret().keys('a').space(),
      ),
    ).toEqual([
      {type: 'compose', letters: 'kyou', commit: 'none'},
      {type: 'tapCaret'},
      {type: 'compose', letters: 'a', commit: 'space'},
    ])
  })

  test('tap and longPress add their steps with the grapheme they touch and, like tapCaret, end the place where pick and space may commit', async () => {
    const tapped = jar(fakeContext()).thumb.keys('a').tap(0)
    const pressed = jar(fakeContext()).thumb.keys('a').longPress(0)
    // @ts-expect-error `.space` commits the word `.keys` typed, and `.tap` came between
    expect(() => tapped.space()).toThrow(
      '`.pick` and `.space` commit the word `.keys` typed, so they go directly after `.keys`',
    )
    // @ts-expect-error `.pick` commits the word `.keys` typed, and `.longPress` came between
    expect(() => pressed.pick('今日')).toThrow(
      '`.pick` and `.space` commit the word `.keys` typed, so they go directly after `.keys`',
    )
    expect(
      await submittedSteps(
        jar(fakeContext())
          .page('load', 'hello world')
          .thumb.tap(6)
          .longPress(8)
          .doubleTap(8)
          .tapPage('#annotate')
          .type('x'),
      ),
    ).toEqual([
      {type: 'page', name: 'load', args: 'hello world'},
      {type: 'tap', at: 6},
      {type: 'longPress', at: 8},
      {type: 'doubleTap', at: 8},
      {type: 'tapPage', selector: '#annotate'},
      {type: 'type', text: 'x'},
    ])
  })

  test('pick and space only follow keys, at runtime too', () => {
    const afterEnter = jar(fakeContext()).thumb.enter() as unknown as {
      pick: (candidate: string) => unknown
      space: () => unknown
    }
    const twice = jar(fakeContext()).thumb.keys('a').space() as unknown as {
      space: () => unknown
    }
    // An untyped caller can reach `.thumb` after `.keys`, which the types leave out.
    const afterThumb = (
      jar(fakeContext()).thumb.keys('a') as unknown as {
        thumb: {space: () => unknown}
      }
    ).thumb

    expect(() => afterEnter.pick('今日')).toThrow(
      '`.pick` and `.space` commit the word `.keys` typed, so they go directly after `.keys`',
    )
    expect(() => twice.space()).toThrow(
      '`.pick` and `.space` commit the word `.keys` typed, so they go directly after `.keys`',
    )
    expect(() => afterThumb.space()).toThrow(
      '`.pick` and `.space` commit the word `.keys` typed, so they go directly after `.keys`',
    )
  })

  test('the types allow pick and space only directly after keys', () => {
    const chain = jar(fakeContext())
    // @ts-expect-error `.pick` commits the word `.keys` typed
    expect(() => chain.thumb.enter().pick('今日')).toThrow()
    // @ts-expect-error `.space` commits the word `.keys` typed
    expect(() => chain.thumb.keys('a').space().space()).toThrow()
    // @ts-expect-error `.pick` is on the finger side only
    expect(() => jar(fakeContext()).page('load').pick('今日')).toThrow()
  })

  test('steps copies the plain Step data it is given', async () => {
    const list: Step[] = [{type: 'enter'}]
    const chain = jar(fakeContext()).steps(list)
    list.push({type: 'backspace'})

    expect(await submittedSteps(chain)).toEqual([{type: 'enter'}])
  })

  test('all routes share the declaration counter in either order', () => {
    const routes = [
      (context: never) => expectFailure(context, {kind: 'composition-split'}),
      (context: never) => expectFailure(context, {kind: 'conversion-row-gone'}),
      (context: never) =>
        expectFailure(context, {kind: 'page-exception', message: /boom/}),
      (context: never) => expectPageException(context, /boom/),
      (context: never) => expectConversionRowGone(context),
    ]
    for (const first of routes) {
      for (const second of routes) {
        const context = fakeContext(true)
        first(context)
        expect(() => second(context)).toThrow('a test declares one')
      }
    }
  })

  test('expectFailure refuses malformed declarations', () => {
    for (const value of [
      null,
      undefined,
      [],
      {},
      {kind: 'unknown'},
      {kind: ['composition-split']},
      {kind: 'page-exception', message: 'boom'},
      {kind: 'composition-split', message: /boom/},
      {kind: 'conversion-row-gone', pattern: {}},
    ]) {
      expect(() => expectFailure(fakeContext(), value as never)).toThrow(
        /expectFailure.*(kind|RegExp)/,
      )
    }
    expect(() =>
      expectFailure(null as never, {kind: 'composition-split'}),
    ).toThrow(/context Vitest passes/)
  })

  test('the module exports `jar` and the expectation helpers', async () => {
    expect(Object.keys(await import('./jar.ts')).sort()).toEqual([
      'expectConversionRowGone',
      'expectFailure',
      'expectPageException',
      'jar',
    ])
  })

  test('runs once, and fails a test whose chain never ran', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/jar-chain.ts',
        setupFiles: ['src/fixtures/suites/run-faults-once.ts'],
        session: EN_SESSION,
      }),
    ).toEqual({
      file: 'failed',
      errors: [],
      tests: [
        {name: 'Scenario: Pressing Enter through the chain', state: 'passed'},
        {name: 'Scenario: A chain that never runs', state: 'failed'},
        {
          name: 'Scenario: A chain that never runs, in a test that also failed',
          state: 'failed',
        },
        {name: 'Scenario: Running a chain twice', state: 'passed'},
        {
          name: 'Scenario: A chain built after a skipped step check',
          state: 'skipped',
          note: "Gboard cannot drive step 1 (compose): committing with a candidate needs a Japanese keyboard such as 'ja-JP'",
        },
        {name: 'Scenario: The errors of the chains', state: 'passed'},
      ],
    })
  }, 30_000)

  test('fails the file for a chain that never ran in a `test.fails` test, also after another chain ran', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/jar-chain-fails.ts',
        setupFiles: [
          'src/fixtures/suites/run-faults-once.ts',
          'src/vitest/setup.ts',
        ],
        session: EN_SESSION,
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        'A `jar(context)` chain in "Scenario: A forgotten second chain in a test marked fails" never ran. A `jar(context)` chain in "Scenario: A forgotten second chain in a test marked fails whose assertion also fails" never ran. These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
      ],
      tests: [
        {
          name: 'Scenario: A forgotten second chain in a test marked fails',
          state: 'passed',
        },
        {
          name: 'Scenario: A forgotten second chain in a test marked fails whose assertion also fails',
          state: 'passed',
        },
        {
          name: 'Scenario: A chain in a test skipped as it ran',
          state: 'skipped',
        },
        {
          name: 'Scenario: A forgotten chain in a concurrent test',
          state: 'failed',
        },
        {
          name: 'Scenario: A chain that ran in a concurrent test',
          state: 'passed',
        },
      ],
    })
  }, 30_000)

  test('fails a test that ended before its `.run()` finished, and the file for a `test.fails` one', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/jar-chain-unawaited.ts',
        setupFiles: [
          'src/fixtures/suites/run-faults-twice.ts',
          'src/vitest/setup.ts',
        ],
        session: EN_SESSION,
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        'A `jar(context)` chain in "Scenario: A run not awaited in a test marked fails" started `.run()` without awaiting what it returns. The driver ended on a driver fault in "Scenario: A run not awaited in a test marked fails". These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
      ],
      tests: [
        {name: 'Scenario: A run the test does not await', state: 'failed'},
        {
          name: 'Scenario: A run not awaited in a test marked fails',
          state: 'passed',
        },
        {name: 'Scenario: An awaited run that rejects', state: 'passed'},
        {name: 'Scenario: The errors of the unawaited runs', state: 'passed'},
      ],
    })
  }, 30_000)

  test('fails a test that never awaits a run that rejects at once, and the file for a `test.fails` one', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/jar-chain-unawaited-rejects-at-once.ts',
        setupFiles: ['src/vitest/setup.ts'],
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        'A `jar(context)` chain in "Scenario: An unawaited run that rejects at once, in a test marked fails" started `.run()` without awaiting what it returns. No driver call was recorded for "Scenario: An unawaited run that rejects at once, in a test marked fails". These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
      ],
      tests: [
        {
          name: 'Scenario: An unawaited run that rejects at once',
          state: 'failed',
        },
        {
          name: 'Scenario: An unawaited run that rejects at once, in a test marked fails',
          state: 'passed',
        },
      ],
    })
  }, 30_000)

  test('leaves a skipped test skipped and a timed-out test with its own error, also in `test.fails`', async () => {
    expect(
      await runSuite({
        root,
        file: 'src/fixtures/suites/jar-chain-ends-early.ts',
        setupFiles: [
          'src/fixtures/suites/typing-hangs.ts',
          'src/vitest/setup.ts',
        ],
        session: EN_SESSION,
      }),
    ).toEqual({
      file: 'failed',
      errors: [
        'The driver never returned a result and cleaned up in "Scenario: A test marked fails that times out while its awaited run is in flight", the test timed out or its cleanup failed. These tests are marked `test.fails`, which counts any error as the expected failure, so they say nothing about the editor.',
      ],
      tests: [
        {
          name: 'Scenario: A chain in a test that skips itself before running it',
          state: 'skipped',
        },
        {
          name: 'Scenario: A test that times out while its awaited run is in flight',
          state: 'failed',
        },
        {
          name: 'Scenario: A chain in a test marked fails that skips itself before running it',
          state: 'skipped',
        },
        {
          name: 'Scenario: A test marked fails that times out while its awaited run is in flight',
          state: 'passed',
        },
        {
          name: 'Scenario: The errors of the tests that ended early',
          state: 'passed',
        },
      ],
    })
  }, 30_000)

  test('without a session, says to use `thumbjar run` and writes nothing to THUMBJAR_OUT_DIR', async () => {
    const environmentOut = mkdtempSync(join(tmpdir(), 'thumbjar-env-'))
    vi.stubEnv('THUMBJAR_OUT_DIR', environmentOut)
    let result: Awaited<ReturnType<typeof runSuite>>
    try {
      result = await runSuite({
        root,
        file: 'src/fixtures/suites/jar-out-dir.ts',
        setupFiles: [],
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect({result, written: readdirSync(environmentOut)}).toEqual({
      result: {
        file: 'passed',
        errors: [],
        tests: [
          {
            name: 'Scenario: A run without the device session thumbjar run prepares',
            state: 'passed',
          },
        ],
      },
      written: [],
    })
  })
})

describe('a case the keyboard cannot drive', () => {
  // `jar(context)` catches the core's `UnsupportedStepsError` and skips the test with its note, where the
  // core alone rejects with it. The note, the records, the device turn and the artifacts are the same
  // either way: the core refuses the case at the driver's step check, before it takes the device's turn.
  test.each([
    {
      device: 'android' as const,
      note: "Gboard cannot drive step 1 (compose): committing with a candidate needs a Japanese keyboard such as 'ja-JP'",
    },
    {
      device: 'ios' as const,
      note: 'The iOS keyboard cannot drive step 1 (compose): iOS backend does not pick English candidates',
    },
  ])(
    "skips the test with the $device keyboard's own note, and nothing else happens",
    async ({device, note}) => {
      expect(
        await runSuite({
          root,
          file: 'src/fixtures/suites/unsupported-skip.ts',
          setupFiles: [],
          // The iOS core loads `webdriverio` to reach its step check, and a cold import of it is slow.
          testTimeout: 20_000,
          session: writeSuiteSession({
            device,
            keyboard: 'en-US',
            out: mkdtempSync(join(tmpdir(), 'thumbjar-skip-')),
          }),
        }),
      ).toEqual({
        file: 'passed',
        errors: [],
        tests: [
          {
            name: 'Scenario: A case the keyboard cannot drive skips the test',
            state: 'skipped',
            note,
          },
          {
            name: 'Scenario: The skipped case recorded no driver call and wrote no artifact',
            state: 'passed',
          },
        ],
      })
    },
    30_000,
  )
})
