import {spawn} from 'node:child_process'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, onTestFinished, test, vi} from 'vitest'
import {
  appendCall,
  appendTest,
  CALLS_FILE,
  readCalls,
  readTests,
  RECORD_VERSION,
  TESTS_FILE,
  type CallRecord,
  type TestRecord,
} from './records.ts'

function workspace() {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-records-'))
  onTestFinished(() => rmSync(directory, {recursive: true, force: true}))
  return directory
}

/** A settled call, as the driver writes one. */
function call(fields: Partial<CallRecord> = {}): CallRecord {
  return {
    version: RECORD_VERSION,
    id: 'call-1',
    name: 'Scenario: Typing kyou',
    started: 1700000000000,
    ended: 1700000001000,
    platform: 'android',
    keyboard: 'en-US',
    outcome: 'passed',
    state: 'complete',
    artifacts: [],
    ...fields,
  }
}

/** A test that ended, as a runner's adapter writes one. */
function endedTest(fields: Partial<TestRecord> = {}): TestRecord {
  return {
    version: RECORD_VERSION,
    project: 'en-US',
    platform: 'android',
    file: 'tests/en-US.test.ts',
    root: '/project/',
    name: 'Scenario: Typing kyou',
    state: 'passed',
    calls: ['call-1'],
    ...fields,
  }
}

describe(appendCall.name, () => {
  test('appends one line per call and reads them back in the order they were written', () => {
    const out = workspace()
    appendCall(out, call({id: 'a'}))
    appendCall(out, call({id: 'b', outcome: 'driver fault', state: 'faulted'}))

    expect({
      lines: readFileSync(join(out, CALLS_FILE), 'utf8').split('\n').length,
      read: readCalls(out).map(({id, outcome}) => `${id} ${outcome}`),
    }).toEqual({
      // Two records and the trailing newline of the second.
      lines: 3,
      read: ['a passed', 'b driver fault'],
    })
  })

  test('makes the out directory when the first call of a run writes before anything else does', () => {
    const out = join(workspace(), 'out')
    appendCall(out, call())

    expect(readCalls(out).map((record) => record.id)).toEqual(['call-1'])
  })

  test('never fails the call it describes when the file cannot be written', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const out = workspace()
    // A directory where the file goes, which no append can write through.
    mkdirSync(join(out, CALLS_FILE))

    expect(() => appendCall(out, call())).not.toThrow()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not written'))
  })
})

describe(readCalls.name, () => {
  test('answers no calls for a run that wrote none', () => {
    expect(readCalls(workspace())).toEqual([])
  })

  test('skips a half-written last line, as a killed worker leaves, and a line of another version', () => {
    const out = workspace()
    appendCall(out, call({id: 'a'}))
    appendFileSync(
      join(out, CALLS_FILE),
      `${JSON.stringify({...call({id: 'old'}), version: RECORD_VERSION + 1})}\n`,
    )
    appendCall(out, call({id: 'b'}))
    // The line a worker was killed in the middle of writing.
    appendFileSync(join(out, CALLS_FILE), '{"version":1,"id":"half')

    expect(readCalls(out).map((record) => record.id)).toEqual(['a', 'b'])
  })

  test('keeps the complete call another worker appends after a torn line, which is its own to lose', () => {
    const out = workspace()
    // The worker that was killed mid-write, leaving a line it never ended.
    appendFileSync(join(out, CALLS_FILE), '{"version":1,"id":"torn')
    appendCall(out, call({id: 'after'}))

    expect(readCalls(out).map((record) => record.id)).toEqual(['after'])
  })

  test('recovers the call behind a torn line that was itself cut inside a nested object', () => {
    const out = workspace()
    // Cut inside `firstDivergingStep`, so the fragment holds an unclosed `{` of its own.
    appendFileSync(
      join(out, CALLS_FILE),
      '{"version":1,"id":"torn","firstDivergingStep":{"index":0,"keys":["k',
    )
    appendCall(out, call({id: 'after'}))
    appendCall(out, call({id: 'later'}))

    expect(readCalls(out).map((record) => record.id)).toEqual([
      'after',
      'later',
    ])
  })

  test('skips a torn last line that ends on a whole object nested in the call', () => {
    const out = workspace()
    // Cut right after one page event's `}`: the event parses on its own, and a page event may carry any field.
    appendFileSync(
      join(out, CALLS_FILE),
      '{"version":1,"id":"torn","firstDivergingStep":{"index":0,"events":[{"type":"input","version":1}',
    )

    expect(readCalls(out)).toEqual([])
  })
})

describe(readTests.name, () => {
  test('tells a run whose adapter wrote tests from one that wrote none', () => {
    const out = workspace()
    const without = readTests(out)
    appendTest(out, endedTest())

    expect({
      without,
      with: readTests(out)?.map((record) => record.name),
    }).toEqual({
      without: undefined,
      with: ['Scenario: Typing kyou'],
    })
  })

  test('answers no test records for a file whose every line was skipped, as none survived', () => {
    const out = workspace()
    // The one record a killed worker never ended, which is all the file holds.
    appendFileSync(join(out, TESTS_FILE), '{"version":1,"name":"torn')

    expect(readTests(out)).toBeUndefined()
  })

  test('keeps the complete test another worker appends after a torn line, which is its own to lose', () => {
    const out = workspace()
    // The worker that was killed mid-write, leaving a line it never ended.
    appendFileSync(join(out, TESTS_FILE), '{"version":1,"name":"torn')
    appendTest(out, endedTest({name: 'Scenario: After the torn line'}))

    expect(readTests(out)?.map((record) => record.name)).toEqual([
      'Scenario: After the torn line',
    ])
  })

  test('keeps the fields only the runner knows', () => {
    const out = workspace()
    appendTest(
      out,
      endedTest({
        state: 'failed',
        fails: true,
        duration: 1234,
        errorMessage: "expected 'foo' to equal 'bar'",
        openChains: ['A `jar(context)` chain in "x" never ran.'],
      }),
    )

    expect(readTests(out)).toEqual([
      {
        version: RECORD_VERSION,
        project: 'en-US',
        platform: 'android',
        file: 'tests/en-US.test.ts',
        root: '/project/',
        name: 'Scenario: Typing kyou',
        state: 'failed',
        fails: true,
        duration: 1234,
        errorMessage: "expected 'foo' to equal 'bar'",
        calls: ['call-1'],
        openChains: ['A `jar(context)` chain in "x" never ran.'],
      },
    ])
  })
})

describe('several worker processes appending at once', () => {
  test('loses no line and splits none, since each is one write through O_APPEND', async () => {
    const out = workspace()
    const processes = 6
    const perProcess = 150
    // Each worker writes a record whose name is long enough that two interleaved writes would show, and
    // all start at the same moment so their writes overlap.
    const script = `
      const {appendCall} = await import(process.argv[1])
      const [out, worker, count, start] = process.argv.slice(2)
      while (Date.now() < Number(start)) {}
      for (let n = 0; n < Number(count); n++) {
        appendCall(out, {
          version: ${RECORD_VERSION},
          id: worker + '-' + n,
          name: worker.repeat(200),
          started: 1, ended: 2,
          platform: 'android', keyboard: 'en-US',
          outcome: 'passed', state: 'complete', artifacts: [],
        })
      }
    `
    const start = String(Date.now() + 1000)
    const exits = await Promise.all(
      Array.from(
        {length: processes},
        (_, worker) =>
          new Promise<string>((done) => {
            const child = spawn(
              process.execPath,
              [
                '--input-type=module',
                '--eval',
                script,
                fileURLToPath(new URL('records.ts', import.meta.url)),
                out,
                `w${worker}`,
                String(perProcess),
                start,
              ],
              {stdio: ['ignore', 'ignore', 'pipe']},
            )
            let stderr = ''
            child.stderr.on('data', (chunk) => (stderr += String(chunk)))
            child.on('close', (code) => done(`${code} ${stderr}`.trim()))
          }),
      ),
    )
    const records = readCalls(out)

    expect({
      exits,
      records: records.length,
      // A record whose name is not one worker's letters repeated is two writes that tore into each other.
      whole: records.every(
        (record) => record.name === record.id.split('-')[0]!.repeat(200),
      ),
      ids: new Set(records.map((record) => record.id)).size,
    }).toEqual({
      exits: Array.from({length: processes}, () => '0'),
      records: processes * perProcess,
      whole: true,
      ids: processes * perProcess,
    })
  }, 60_000)

  test('keeps the tests of several workers in one tests.jsonl', async () => {
    const out = workspace()
    const processes = 4
    const perProcess = 100
    const script = `
      const {appendTest} = await import(process.argv[1])
      const [out, worker, count, start] = process.argv.slice(2)
      while (Date.now() < Number(start)) {}
      for (let n = 0; n < Number(count); n++) {
        appendTest(out, {
          version: ${RECORD_VERSION},
          project: worker, platform: 'android',
          file: 'tests/' + worker + '.test.ts', root: '/project/',
          name: worker.repeat(200) + n,
          state: 'passed', calls: [],
        })
      }
    `
    const start = String(Date.now() + 1000)
    const exits = await Promise.all(
      Array.from(
        {length: processes},
        (_, worker) =>
          new Promise<string>((done) => {
            const child = spawn(
              process.execPath,
              [
                '--input-type=module',
                '--eval',
                script,
                fileURLToPath(new URL('records.ts', import.meta.url)),
                out,
                `w${worker}`,
                String(perProcess),
                start,
              ],
              {stdio: ['ignore', 'ignore', 'pipe']},
            )
            let stderr = ''
            child.stderr.on('data', (chunk) => (stderr += String(chunk)))
            child.on('close', (code) => done(`${code} ${stderr}`.trim()))
          }),
      ),
    )
    const records = readTests(out) ?? []

    expect({
      exits,
      records: records.length,
      whole: records.every((record) => record.name.startsWith(record.project)),
      file: readFileSync(join(out, TESTS_FILE), 'utf8').endsWith('\n'),
    }).toEqual({
      exits: Array.from({length: processes}, () => '0'),
      records: processes * perProcess,
      whole: true,
      file: true,
    })
  }, 60_000)
})
