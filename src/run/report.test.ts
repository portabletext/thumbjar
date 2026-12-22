import {mkdtempSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect, test} from 'vitest'
import {
  appendCall,
  appendTest,
  RECORD_VERSION,
  type CallRecord,
  type TestRecord,
} from '../records.ts'
import {writeReport} from './report.ts'

const EXCEPTION =
  'Uncaught in `window.__thumbjar.state()`: Error: getSnapshot failed'

const call = (id: string, overrides: Partial<CallRecord> = {}): CallRecord => ({
  version: RECORD_VERSION,
  id,
  name: id,
  started: 0,
  ended: 1,
  platform: 'android',
  keyboard: 'en-US',
  outcome: 'failed',
  note: EXCEPTION,
  state: 'page-exception',
  fails: true,
  pageException: EXCEPTION,
  artifacts: [],
  ...overrides,
})

/** A call that completed: no note and no page exception. */
const healthy = (id: string): CallRecord => {
  const {
    note: _note,
    pageException: _pageException,
    ...rest
  } = call(id, {
    outcome: 'passed',
    state: 'complete',
  })
  return rest
}

const matched = (callId: string) => ({
  kind: 'page-exception' as const,
  pattern: {source: 'getSnapshot failed', flags: 'g'},
  callId,
  decision: 'matched' as const,
})

test('grants an expected failure only for a matched declaration its own calls bear out, and reads records without one as before', () => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-report-'))
  for (const each of [
    call('a'),
    call('b'),
    call('c'),
    call('d', {pageException: 'Error: boom', note: 'Error: boom'}),
    healthy('e'),
    call('f', {pageException: 'Error: earlier', note: 'Error: earlier'}),
    healthy('g'),
    call('h'),
  ]) {
    appendCall(out, each)
  }
  const tests: Array<[string, string[], TestRecord['expectation']]> = [
    ['matched', ['a'], matched('a')],
    ['old record', ['b'], undefined],
    ['foreign call', ['c'], matched('x')],
    ['inconsistent message', ['d'], matched('d')],
    ['earlier undeclared exception', ['f', 'g', 'h'], matched('h')],
    ['missing raw record', ['y'], matched('y')],
  ]
  for (const [name, calls, expectation] of tests) {
    appendTest(out, {
      version: RECORD_VERSION,
      project: '',
      platform: 'android',
      file: 'editor.test.ts',
      root: out,
      name,
      state: 'passed',
      fails: true,
      calls,
      ...(expectation === undefined ? {} : {expectation}),
    })
  }
  const summary = writeReport({out, status: 0})
  const verdict = JSON.parse(
    readFileSync(join(out, 'verdict.json'), 'utf8'),
  ) as {
    tests: Array<{name: string; outcome?: string; reason?: string}>
  }
  const unborne = (name: string) =>
    `"${name}" recorded a matched page exception that its calls do not show.`

  expect({
    verdict: verdict.tests.map(({name, outcome, reason}) => ({
      name,
      outcome,
      reason,
    })),
    rows: summary?.split('\n').filter((line) => /^\| \d/.test(line)),
  }).toEqual({
    verdict: [
      {name: 'matched', outcome: 'expected failure', reason: EXCEPTION},
      {name: 'old record', outcome: 'failed', reason: EXCEPTION},
      {
        name: 'foreign call',
        outcome: 'failed',
        reason: unborne('foreign call'),
      },
      {
        name: 'inconsistent message',
        outcome: 'failed',
        reason: unborne('inconsistent message'),
      },
      // An undeclared page exception fails the test wherever it came, not only on its last call.
      {
        name: 'earlier undeclared exception',
        outcome: 'failed',
        reason: 'Error: earlier',
      },
      {
        name: 'missing raw record',
        outcome: 'failed',
        reason: unborne('missing raw record'),
      },
    ],
    rows: [
      "| 1 | matched | expected failure |  | Uncaught in 'window.__thumbjar.state()': Error: getSnapshot failed |",
      "| 2 | old record | failed |  | Uncaught in 'window.__thumbjar.state()': Error: getSnapshot failed |",
      `| 3 | foreign call | failed |  | ${unborne('foreign call')} |`,
      `| 4 | inconsistent message | failed |  | ${unborne('inconsistent message')} |`,
      '| 5 | earlier undeclared exception | failed |  | Error: earlier |',
      `| 6 | missing raw record | failed |  | ${unborne('missing raw record')} |`,
    ],
  })
})

/** Write `tests` and `calls` to a fresh out directory and read back what the report made of each test. */
function reported(
  calls: CallRecord[],
  tests: Array<{
    name: string
    calls: string[]
    expectation?: unknown
    state?: TestRecord['state']
  }>,
) {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-report-'))
  for (const each of calls) {
    appendCall(out, each)
  }
  for (const {name, calls: ids, expectation, state} of tests) {
    appendTest(out, {
      version: RECORD_VERSION,
      project: '',
      platform: 'android',
      file: 'editor.test.ts',
      root: out,
      name,
      state: state ?? 'passed',
      fails: true,
      calls: ids,
      ...(expectation === undefined ? {} : {expectation}),
    } as TestRecord)
  }
  writeReport({out, status: 0})
  const verdict = JSON.parse(
    readFileSync(join(out, 'verdict.json'), 'utf8'),
  ) as {tests: Array<{name: string; outcome?: string; reason?: string}>}
  return verdict.tests.map(({name, outcome, reason}) => ({
    name,
    outcome,
    reason,
  }))
}

test('revalidates split declarations and fails skipped tests with unaccepted calls', () => {
  const split = {
    ...healthy('split'),
    state: 'composition-split',
    keyboard: 'ja-JP',
    outcome: 'failed',
    reason: 'second start',
    note: 'second start',
  } as const
  const expectation = {
    kind: 'composition-split',
    decision: 'matched',
    callId: 'split',
  }
  const forged = [
    {...split, id: 'ios', platform: 'ios' as const},
    {...split, id: 'passed', outcome: 'passed' as const},
    call('page'),
    {...split, id: 'other keyboard', keyboard: 'en-US' as const},
  ]
  const entries = reported(
    [split, ...forged, healthy('done')],
    [
      {name: 'matched', calls: ['split'], expectation},
      {name: 'caught', calls: ['split', 'done']},
      {name: 'skipped', state: 'not run', calls: ['split', 'done']},
      {
        name: 'wrong id',
        calls: ['split'],
        expectation: {...expectation, callId: 'other'},
      },
      {
        name: 'unknown',
        calls: ['split'],
        expectation: {...expectation, kind: 'composition'},
      },
      {
        name: 'pattern',
        calls: ['split'],
        expectation: {...expectation, pattern: {}},
      },
      {name: 'not last', calls: ['split', 'done'], expectation},
      {name: 'missing', calls: ['missing', 'split'], expectation},
      ...forged.map(({id}) => ({
        name: id,
        calls: [id],
        expectation: {...expectation, callId: id},
      })),
    ],
  )
  expect(entries[0]).toEqual({
    name: 'matched',
    outcome: 'expected failure',
    reason: split.reason,
  })
  expect(entries.slice(1).map((entry) => entry.outcome)).toEqual(
    Array(11).fill('failed'),
  )
  expect(entries.slice(1, 3).map((entry) => entry.reason)).toEqual([
    split.reason,
    split.reason,
  ])
})

test('fails a skipped test whose only unaccepted call is an undeclared page exception', () => {
  expect(
    reported(
      [call('thrown', {pageException: 'Error: thrown', note: 'Error: thrown'})],
      [{name: 'skipped', state: 'not run', calls: ['thrown']}],
    ),
  ).toEqual([{name: 'skipped', outcome: 'failed', reason: 'Error: thrown'}])
})

test('revalidates conversion-row-gone against the last call, including not run decisions', () => {
  const reason =
    'The conversion row is no longer shown in step 3 for 今日 with きょう in the field.'
  const ended = {
    ...healthy('ended'),
    state: 'conversion-row-gone',
    outcome: 'failed',
    reason,
    note: reason,
    keyboard: 'ja-JP',
  } as const
  const expectation = {
    kind: 'conversion-row-gone',
    decision: 'matched',
    callId: 'ended',
  }
  expect(
    reported(
      [ended, call('page'), healthy('done')],
      [
        {name: 'matched', calls: ['ended'], expectation},
        {name: 'undeclared', calls: ['ended', 'done']},
        {
          name: 'wrong kind',
          calls: ['page'],
          expectation: {...expectation, callId: 'page'},
        },
        {name: 'not last', calls: ['ended', 'done'], expectation},
        {
          name: 'observed',
          calls: ['ended'],
          state: 'not run',
          expectation: {kind: 'conversion-row-gone', decision: 'not run'},
        },
        {
          name: 'skipped',
          calls: [],
          state: 'not run',
          expectation: {kind: 'conversion-row-gone', decision: 'not run'},
        },
      ],
    ),
  ).toEqual([
    {name: 'matched', outcome: 'expected failure', reason},
    {name: 'undeclared', outcome: 'failed', reason},
    {
      name: 'wrong kind',
      outcome: 'failed',
      reason: expect.stringContaining('matched'),
    },
    {
      name: 'not last',
      outcome: 'failed',
      reason: expect.stringContaining('matched'),
    },
    {
      name: 'observed',
      outcome: 'failed',
      reason: expect.stringContaining('not run'),
    },
    {name: 'skipped', outcome: undefined, reason: undefined},
  ])
})

test('fails a test whose last claimed call has no record, though an earlier one matches', () => {
  expect(
    reported(
      [call('a')],
      [
        {
          name: 'missing final',
          calls: ['a', 'missing'],
          expectation: matched('a'),
        },
      ],
    ),
  ).toEqual([
    {
      name: 'missing final',
      outcome: 'failed',
      reason:
        '"missing final" recorded a matched page exception that its calls do not show.',
    },
  ])
})

test('fails a test whose recorded expectation is malformed, and reads one that is whole', () => {
  const diagnostic = (name: string) =>
    `"${name}" recorded a page exception expectation that is not well formed.`
  const whole = matched('a')
  const cases: Array<[string, unknown]> = [
    ['null', null],
    ['a string', 'matched'],
    ['a number', 7],
    ['an array', []],
    ['no decision', {pattern: whole!.pattern, callId: 'a'}],
    [
      'a renamed decision',
      {pattern: whole!.pattern, callId: 'a', result: 'matched'},
    ],
    [
      'an unknown decision',
      {pattern: whole!.pattern, callId: 'a', decision: 'accepted'},
    ],
    ['no pattern', {callId: 'a', decision: 'matched'}],
    [
      'a renamed pattern',
      {regex: whole!.pattern, callId: 'a', decision: 'matched'},
    ],
    [
      'a pattern that is a string',
      {pattern: 'getSnapshot', callId: 'a', decision: 'matched'},
    ],
    [
      'a pattern without flags',
      {
        pattern: {source: 'getSnapshot failed'},
        callId: 'a',
        decision: 'matched',
      },
    ],
    [
      'a call id that is a number',
      {pattern: whole!.pattern, callId: 1, decision: 'matched'},
    ],
    [
      'a diagnostic that is a number',
      {pattern: whole!.pattern, decision: 'rejected', diagnostic: 1},
    ],
  ]
  expect(
    reported(
      [call('a')],
      cases.map(([name, expectation]) => ({
        name,
        calls: ['a'],
        expectation,
      })),
    ),
  ).toEqual(
    cases.map(([name]) => ({
      name,
      outcome: 'failed',
      reason: diagnostic(name),
    })),
  )
})

test('never matches a pattern whose source or flags are malformed, and matches valid g and y', () => {
  const withFlags = (flags: string) => ({
    pattern: {source: 'getSnapshot failed', flags},
    callId: 'a',
    decision: 'matched' as const,
  })
  const flags = ['g', 'y', 'gy', 'gg', 'yy', 'gyg', 'ii', 'x']
  const named = [
    ...flags.map((each) => [`flags ${each}`, withFlags(each)] as const),
    [
      'a source that is not a pattern',
      {...withFlags(''), pattern: {source: '(', flags: ''}},
    ] as const,
  ]
  expect(
    reported(
      [call('a')],
      named.map(([name, expectation]) => ({name, calls: ['a'], expectation})),
    ).map(({name, outcome}) => [name, outcome]),
  ).toEqual([
    ['flags g', 'expected failure'],
    ['flags y', 'expected failure'],
    ['flags gy', 'expected failure'],
    ['flags gg', 'failed'],
    ['flags yy', 'failed'],
    ['flags gyg', 'failed'],
    ['flags ii', 'failed'],
    ['flags x', 'failed'],
    ['a source that is not a pattern', 'failed'],
  ])
})

test('fails a test recorded as run whose stored decision is `not run`, and accepts one recorded as skipped', () => {
  const stored = {
    pattern: {source: 'getSnapshot failed', flags: ''},
    decision: 'not run',
  }
  const diagnostic = (name: string) =>
    `"${name}" recorded a page exception expectation that its test's state contradicts: the decision is \`not run\` for a test that ran.`
  expect(
    reported(
      [healthy('a'), healthy('b')],
      [
        {name: 'passed', calls: ['a'], expectation: stored, state: 'passed'},
        {name: 'failed', calls: ['b'], expectation: stored, state: 'failed'},
        {name: 'skipped', calls: [], expectation: stored, state: 'not run'},
      ],
    ),
  ).toEqual([
    {name: 'passed', outcome: 'failed', reason: diagnostic('passed')},
    {name: 'failed', outcome: 'failed', reason: diagnostic('failed')},
    {name: 'skipped', outcome: undefined, reason: undefined},
  ])
})

test('accepts a stored `not run` for a test that claimed no call or whose last call was unsupported, and fails it when that call observed something', () => {
  const stored = {
    pattern: {source: 'getSnapshot failed', flags: ''},
    decision: 'not run',
  }
  const {pageException: _pageException, ...rest} = call('u', {
    outcome: 'unsupported',
    state: 'complete',
    note: 'Gboard cannot drive step 1',
  })
  const unsupported: CallRecord = rest
  const diagnostic = (name: string) =>
    `"${name}" recorded a page exception expectation that its calls contradict: the decision is \`not run\` for a test whose call observed the page.`
  expect(
    reported(
      [healthy('a'), unsupported],
      [
        {name: 'observed', calls: ['a'], expectation: stored, state: 'not run'},
        {
          name: 'unsupported',
          calls: ['u'],
          expectation: stored,
          state: 'not run',
        },
        {name: 'no calls', calls: [], expectation: stored, state: 'not run'},
      ],
    ),
  ).toEqual([
    {name: 'observed', outcome: 'failed', reason: diagnostic('observed')},
    {name: 'unsupported', outcome: undefined, reason: undefined},
    {name: 'no calls', outcome: undefined, reason: undefined},
  ])
})

test('fails a test recorded as not run whose expectation was rejected or is malformed, and leaves a valid `not run` one without an outcome', () => {
  const pattern = {source: 'getSnapshot failed', flags: ''}
  const rejected = {
    pattern,
    decision: 'rejected',
    diagnostic: 'refused: retry',
  }
  expect(
    reported(
      [],
      [
        {name: 'rejected', calls: [], expectation: rejected, state: 'not run'},
        {
          name: 'malformed',
          calls: [],
          expectation: {decision: 'maybe'},
          state: 'not run',
        },
        {
          name: 'contradictory',
          calls: [],
          expectation: {pattern, callId: 'a', decision: 'matched'},
          state: 'not run',
        },
        {
          name: 'valid',
          calls: [],
          expectation: {pattern, decision: 'not run'},
          state: 'not run',
        },
        {name: 'undeclared', calls: [], state: 'not run'},
      ],
    ),
  ).toEqual([
    {name: 'rejected', outcome: 'failed', reason: 'refused: retry'},
    {
      name: 'malformed',
      outcome: 'failed',
      reason:
        '"malformed" recorded a page exception expectation that is not well formed.',
    },
    {
      name: 'contradictory',
      outcome: 'failed',
      reason:
        '"contradictory" recorded a matched page exception that its calls do not show.',
    },
    {name: 'valid', outcome: undefined, reason: undefined},
    {name: 'undeclared', outcome: undefined, reason: undefined},
  ])
})

/** A call a refused touch ended as a mistake in the case. */
const mistake = (
  id: string,
  overrides: Partial<CallRecord> = {},
): CallRecord => {
  const {pageException: _pageException, ...rest} = call(id, {
    note: 'text is selected',
    state: 'case-mistake',
    reason: 'text is selected',
    ...overrides,
  })
  return rest
}

test('fails a test whose call ended as a mistake in the case, whatever the test did with the rejection, and quotes the call’s reason', () => {
  const entries = reported(
    [
      mistake('refused'),
      mistake('caught'),
      healthy('after'),
      mistake('skipped'),
      mistake('under-fails'),
    ],
    [
      {name: 'fails', calls: ['under-fails'], state: 'failed'},
      {name: 'caught, then passed', calls: ['caught'], state: 'passed'},
      {
        name: 'caught, then a healthy call and an assertion',
        calls: ['refused', 'after'],
        state: 'failed',
      },
      {name: 'caught, then skipped', calls: ['skipped'], state: 'not run'},
    ],
  )
  expect(entries).toEqual([
    {name: 'fails', outcome: 'failed', reason: 'text is selected'},
    {
      name: 'caught, then passed',
      outcome: 'failed',
      reason: 'text is selected',
    },
    {
      name: 'caught, then a healthy call and an assertion',
      outcome: 'failed',
      reason: 'text is selected',
    },
    {
      name: 'caught, then skipped',
      outcome: 'failed',
      reason: 'text is selected',
    },
  ])
})

test('fails a test that skipped after a mistake in the case and an undeclared page exception, in either order, and says why', () => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-report-'))
  appendCall(out, mistake('refused'))
  appendCall(out, call('thrown'))
  appendCall(out, call('thrown-first'))
  appendCall(out, mistake('refused-second'))
  for (const [name, calls] of [
    ['mistake, then exception', ['refused', 'thrown']],
    ['exception, then mistake', ['thrown-first', 'refused-second']],
  ] as const) {
    appendTest(out, {
      version: RECORD_VERSION,
      project: '',
      platform: 'android',
      file: 'editor.test.ts',
      root: out,
      name,
      state: 'not run',
      calls: [...calls],
    })
  }
  writeReport({out, status: 1})
  const verdict = JSON.parse(
    readFileSync(join(out, 'verdict.json'), 'utf8'),
  ) as {
    counts: {failed: number}
    tests: Array<{name: string; outcome?: string; reason?: string}>
  }
  expect(verdict.counts.failed).toBe(2)
  expect(
    verdict.tests.map(({name, outcome, reason}) => ({
      name,
      outcome,
      reason: reason === undefined ? undefined : 'a reason',
    })),
  ).toEqual([
    {name: 'mistake, then exception', outcome: 'failed', reason: 'a reason'},
    {name: 'exception, then mistake', outcome: 'failed', reason: 'a reason'},
  ])
})

test('says the call’s reason, not a later assertion, in the summary of a test that caught a mistake in the case', () => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-report-'))
  appendCall(out, mistake('refused'))
  appendCall(out, healthy('after'))
  appendTest(out, {
    version: RECORD_VERSION,
    project: '',
    platform: 'android',
    file: 'editor.test.ts',
    root: out,
    name: 'caught',
    state: 'failed',
    errorMessage: 'an unrelated assertion',
    calls: ['refused', 'after'],
  })
  expect(writeReport({out, status: 1})).toContain(
    '| 1 | caught | failed |  | text is selected |',
  )
})

test('keeps an earlier mistake in the case failed beside a declared page exception that matched', () => {
  expect(
    reported(
      [mistake('refused'), call('declared')],
      [
        {
          name: 'earlier mistake',
          calls: ['refused', 'declared'],
          expectation: matched('declared'),
        },
      ],
    ),
  ).toEqual([
    {name: 'earlier mistake', outcome: 'failed', reason: 'text is selected'},
  ])
})

test('still accepts a declared page exception that matched when no call ended as a mistake in the case', () => {
  expect(
    reported(
      [healthy('before'), call('declared')],
      [
        {
          name: 'declared',
          calls: ['before', 'declared'],
          expectation: matched('declared'),
        },
      ],
    ),
  ).toEqual([
    {name: 'declared', outcome: 'expected failure', reason: EXCEPTION},
  ])
})

test('fails a call a mistake in the case ended when the run wrote no test records', () => {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-report-'))
  appendCall(out, mistake('refused'))
  writeReport({out, status: 0})
  const verdict = JSON.parse(
    readFileSync(join(out, 'verdict.json'), 'utf8'),
  ) as {tests: Array<{outcome?: string}>}
  expect(verdict.tests.map(({outcome}) => outcome)).toEqual(['failed'])
})
