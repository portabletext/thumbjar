// The Vitest adapter's bookkeeping: once a test file's tests have ended, it writes one line per test to
// `<out>/tests.jsonl`, naming the calls each test made and any declared failure, and fails the file
// for a `test.fails` test that says nothing about the editor, and for a call that ended as a mistake in
// the case, whatever its test did with the rejection.
//
// Only the runner knows a test's state, whether it is marked `test.fails`, how long it took and what it
// failed on. The calls are the core's, which wrote `calls.jsonl` as each settled. `thumbjar run` reads the
// two files back once the command has exited and builds `verdict.json` and the job summary from them, so
// nothing of Vitest's shapes what a run reports.
//
// `jarProject` names this file as `thumbjar/vitest/setup`; the package does not document it.

import {afterAll, type RunnerTask, type RunnerTestCase} from 'vitest'
import {unstoppedProcesses} from '../device/adb.ts'
import {
  driverRuns,
  lastDriverRun,
  openChainSentences,
  taskCallIds,
} from '../driver.ts'
import {flushCalls} from '../open-jar.ts'
import {
  appendTest,
  RECORD_VERSION,
  type Expectation,
  type TestRecord,
} from '../records.ts'
import {readSession} from '../session.ts'
import {tapsBlock} from '../summary.ts'
import {decide, isAcceptedRun} from './expectation.ts'

// oxlint-disable-next-line no-empty-pattern -- Vitest reads a hook's first argument as the fixtures it uses and takes only an object pattern, and this hook uses none
afterAll(({}, file) => {
  // Each declared failure decided once the file's tests ended, before the records that carry the
  // decisions and the gates that read them.
  const expectations = new Map(
    leafTests(file.tasks).map((test) => [test, decide(test)]),
  )
  // Once the file's tests ended, so a test's final state is known and an expected failure prints nothing.
  for (const test of leafTests(file.tasks)) {
    const taps = lastDriverRun(test)?.taps
    if (test.result?.state === 'fail' && taps !== undefined) {
      console.error(tapsBlock(test.name, taps))
    }
  }
  // The records are a diagnostic, so failing to write them never fails the file.
  try {
    // The lines of the calls that never settled, before the tests that made them are written: a test its
    // timeout cut off ends while the driver still cleans up after its call, and this is the last moment
    // the runner can say that call was this test's.
    flushCalls()
    // The device `thumbjar run` prepared, which the calls of this file typed on.
    const session =
      process.env.THUMBJAR_SESSION === undefined
        ? undefined
        : readSession(process.env.THUMBJAR_SESSION)
    const platform = session?.device === 'ios' ? 'ios' : 'android'
    // The hook of a setup file runs for the test file itself.
    const {projectName, filepath} = file.file
    const outDir = session?.out
    if (outDir === undefined) {
      throw new Error(
        'the out directory of the device session `thumbjar run` writes is missing',
      )
    }
    for (const test of leafTests(file.tasks)) {
      appendTest(outDir, {
        version: RECORD_VERSION,
        project: projectName ?? '',
        platform,
        file: file.name,
        // Vitest names the file relative to the project's root.
        root: filepath.endsWith(file.name)
          ? filepath.slice(0, filepath.length - file.name.length)
          : process.cwd(),
        name: test.fullTestName,
        ...(test.fullTestName === test.name ? {} : {shortName: test.name}),
        state: testState(test),
        ...(test.fails ? {fails: true as const} : {}),
        ...(test.result?.duration === undefined
          ? {}
          : {duration: test.result.duration}),
        ...(test.result?.errors?.[0]?.message === undefined
          ? {}
          : {errorMessage: test.result.errors[0].message}),
        calls: taskCallIds(test),
        ...(openChainSentences(test).length === 0
          ? {}
          : {openChains: openChainSentences(test)}),
        ...expectationField(expectations.get(test)),
      } satisfies TestRecord)
    }
  } catch (error) {
    console.warn(`tests.jsonl not written: ${String(error)}`)
  }
  // A call that ended as a mistake in the case fails the file, in a `test.fails` test where the rejection is
  // the expected failure and in a test that caught it and went on. Vitest's own state of the test and its
  // record stay as they were; `thumbjar run` derives the failed outcome. Its sentence goes after the first
  // gate that fires, so the case's mistake shows beside it.
  const caseMistakes = driverRuns
    .filter((run) => run.state === 'case-mistake')
    .map((run) => `"${run.test}": ${run.reason}`)
  const caseMistakeSentence =
    caseMistakes.length > 0
      ? `A call ended as a mistake in the case, not in the page, so its test fails whatever it did with the rejection: ${caseMistakes.join(', ')}.`
      : undefined
  const fail = (message: string): never => {
    throw new Error(
      caseMistakeSentence === undefined
        ? message
        : `${message} ${caseMistakeSentence}`,
    )
  }
  const unstopped = unstoppedProcesses()
  if (unstopped.length > 0) {
    fail(
      `${unstopped.join(', ')} outlived SIGKILL and may still have touched the device during later tests, so no result in this file can be trusted.`,
    )
  }
  // A declaration that was not met fails the file, whether `test.fails` passed the test on another error
  // or the test skipped after its call. Only a body that passed is left to Vitest, which fails an
  // unexpected pass itself.
  const unmet = [...expectations]
    .filter(
      ([test, expectation]) =>
        expectation?.decision === 'rejected' ||
        (expectation?.decision === 'missing' && test.result?.state !== 'fail'),
    )
    .map(([, expectation]) => expectation!.diagnostic)
  if (unmet.length > 0) {
    fail(unmet.join(' '))
  }
  // A page exception its test declared and matched is that test's expected
  // failure. Every other one fails the file.
  const pageExceptions = driverRuns.filter(
    (run) => run.state === 'page-exception' && !isAcceptedRun(run),
  )
  if (pageExceptions.length > 0) {
    fail(
      `The page threw while the driver typed, which can be an editor failure, so it is not retried: ${pageExceptions.map((run) => `"${run.test}": ${run.pageException}`).join(', ')}.`,
    )
  }
  const ended = driverRuns.filter(
    (run) => run.state === 'conversion-row-gone' && !isAcceptedRun(run),
  )
  if (ended.length > 0) {
    throw new Error(
      `The conversion row is no longer shown while the page still records an open composition, which can be an editor failure, so it is not retried: ${ended.map((run) => `"${run.test}": ${run.reason}`).join(', ')}.`,
    )
  }
  const splits = driverRuns.filter(
    (run) => run.state === 'composition-split' && !isAcceptedRun(run),
  )
  if (splits.length > 0) {
    fail(
      `A second compositionstart was recorded after a page step without a recorded compositionend for the open reading. This can be a page failure, so it is not retried: ${splits.map((run) => `"${run.test}": ${run.reason}`).join(', ')}.`,
    )
  }
  const unresolved = driverRuns
    .filter(
      (run) =>
        run.fails &&
        (run.state === 'inconclusive' || run.state === 'device-offline'),
    )
    .map((run) =>
      run.state === 'inconclusive'
        ? `In "${run.test}" the driver ended inconclusive: ${run.reason}.`
        : `In "${run.test}" ${run.reason}.`,
    )
  const faulted = driverRuns
    .filter((run) => run.fails && run.state === 'faulted')
    .map((run) => `"${run.test}"`)
  const incomplete = driverRuns
    .filter(
      (run) =>
        run.fails && (run.state === 'driving' || run.state === 'aborted'),
    )
    .map((run) => `"${run.test}"`)
  const withoutDriverCall = leafTests(file.tasks)
    .filter(
      (test) =>
        test.fails &&
        (test.result?.state === 'pass' || test.result?.state === 'fail') &&
        lastDriverRun(test) === undefined,
    )
    .map((test) => `"${test.name}"`)
  const unrun = leafTests(file.tasks)
    .filter(
      (test) =>
        test.fails &&
        (test.result?.state === 'pass' || test.result?.state === 'fail'),
    )
    .flatMap((test) => openChainSentences(test))
  const problems = [
    ...unrun,
    ...unresolved,
    ...(faulted.length > 0
      ? [`The driver ended on a driver fault in ${faulted.join(', ')}.`]
      : []),
    ...(incomplete.length > 0
      ? [
          `The driver never returned a result and cleaned up in ${incomplete.join(', ')}, the test timed out or its cleanup failed.`,
        ]
      : []),
    ...(withoutDriverCall.length > 0
      ? [`No driver call was recorded for ${withoutDriverCall.join(', ')}.`]
      : []),
  ]
  if (problems.length > 0) {
    fail(
      `${problems.join(' ')} These tests are marked \`test.fails\`, which counts any error as the expected failure, so they say nothing about the editor.`,
    )
  }
  if (caseMistakeSentence !== undefined) {
    throw new Error(caseMistakeSentence)
  }
})

/** The `expectation` field of a test's record, for a test that declared a failure. */
function expectationField(
  expectation: Expectation | undefined,
): Pick<TestRecord, 'expectation'> {
  return expectation === undefined ? {} : {expectation}
}

/** A test's state as a record holds it. A skipped or todo test, or one skipped as it ran, ran nothing. */
function testState(test: RunnerTestCase): TestRecord['state'] {
  return test.result?.state === 'pass'
    ? 'passed'
    : test.result?.state === 'fail'
      ? 'failed'
      : 'not run'
}

function leafTests(tasks: readonly RunnerTask[]): RunnerTestCase[] {
  return tasks.flatMap((task) =>
    task.type === 'test'
      ? [task]
      : task.type === 'suite'
        ? leafTests(task.tasks)
        : [],
  )
}
