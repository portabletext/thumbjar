// The simulator's mocks apply to the modules imported after it, so it comes first.
import '../fixtures/suites/ios-simulator.ts'
import {readdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {JSDOM} from 'jsdom'
import {expect, test, vi} from 'vitest'
import {PageExceptionError} from '../device/cdp.ts'
import {sleep} from '../device/util.ts'
import {
  callArtifacts,
  callDirectory,
  driverRuns,
  failedStepRecords,
  slug,
  testArtifacts,
  thrownFault,
} from '../driver.ts'
import {
  bridge,
  callArtifact,
  device,
  pageActions,
  safariError,
  walkedMap,
} from '../fixtures/suites/ios-simulator.ts'
import {unsupportedNote} from '../gboard/support.ts'
import {openJar} from '../open-jar.ts'
import {connectJar} from '../page.ts'
import {runSteps} from '../run-steps.test-support.ts'
import type {Json, PageEvent, Step} from '../steps.ts'
import {summaryLines, testOutcome} from '../summary.ts'
import {verdictTest} from '../verdict.ts'
import {jar} from '../vitest/jar.ts'
import {dumped, simulator, type Page} from './simulator.test-support.ts'
import {runOnSimulator, simulatorUnsupportedNote} from './typing.ts'

test('skips the whole case before opening a session when a later step is unsupported', async (context) => {
  device.keyboard = 'en-US'
  for (const step of [
    {type: 'type', text: 'foo'},
    {type: 'compose', letters: 'foo', commit: 'none'},
    {type: 'compose', letters: 'foo', commit: {candidate: 'bar'}},
  ] satisfies Step[]) {
    const skip = vi.fn((reason?: string | boolean) => {
      throw new Error(String(reason))
    })
    await expect(
      runSteps({...context, skip}, [
        {type: 'compose', letters: 'foo', commit: 'space'},
        step,
      ]),
    ).rejects.toThrow('step 2')
    expect(skip.mock.calls.length).toEqual(1)
  }
  expect(device.remote.mock.calls).toEqual([])
})

test('fails a case with a malformed step after a valid one before opening a session, with the shape check Android uses', async (context) => {
  device.keyboard = 'ja-JP'
  const malformed = [
    {type: 'compose', letters: 'kyou'},
    {type: 'page', action: 'load'},
    {type: 'page', name: ''},
    {type: 'compose', text: 'foo', commit: 'space'},
    {type: 'compose', letters: 'kyou', commit: 'enter'},
    {type: 'compose', letters: 'Hello', commit: 'space'},
    {type: 'type', text: null},
    {type: 'backspace', times: 0},
    null,
    {type: 'moveCaret'},
  ]
  const failures: string[] = []
  const skip = vi.fn((reason?: string | boolean) => {
    throw new Error(String(reason))
  })
  for (const step of malformed) {
    failures.push(
      await runSteps({...context, skip}, [
        {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
        step as never,
      ]).then(
        () => 'ran',
        (error: Error) => error.message,
      ),
    )
  }
  expect({
    failures,
    skips: skip.mock.calls.length,
    sessions: device.remote.mock.calls,
    taps: device.taps,
  }).toEqual({
    failures: [
      "Malformed step 2 (compose): a `compose` step needs a `commit`: {candidate}, 'space' or 'none'",
      'Malformed step 2 (page): a `page` step needs a nonempty action `name`',
      'Malformed step 2 (page): a `page` step needs a nonempty action `name`',
      'Malformed step 2 (compose): a `compose` step taps `letters`, and a `type` step types `text`',
      "Malformed step 2 (compose): unknown commit 'enter'",
      "Malformed step 2 (compose): `letters` names keys by their lowercase letter a to z, and 'H' is not one, so pass that text to `.type(text)`",
      'Malformed step 2 (type): `text` is None, not a string',
      'Malformed step 2 (backspace): `times` is 0, not a positive integer',
      'Malformed step 2: None is not a step',
      "Malformed step 2: unknown step type 'moveCaret'",
    ],
    skips: 0,
    sessions: [],
    taps: [],
  })
})

test('a missing Japanese candidate fails the step and skips later steps without tapping Space', async (context) => {
  // The letters reached the page, so the keys are not at fault and the failure names what the keyboard
  // did offer. Listing those candidates means querying the keyboard, which answers only in the native
  // context: the read of the page that ruled the keys out has to leave the session there.
  await expect(
    runOnSimulator(context, {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'ja-JP',
      steps: [
        {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: device.out,
    }).catch((error: Error) => error.message),
  ).resolves.toEqual(
    "iOS keyboard did not offer the candidate '今日' in step 1, candidates ['きょう']\nSteps:\n  1. compose: failed (Error: iOS keyboard did not offer the candidate '今日' in step 1, candidates ['きょう']), textAfter 'kyou', keys k y o u\n  2. compose: skipped (step 1 failed), textAfter None, keys none",
  )
  expect(device.taps).toEqual(['k', 'y', 'o', 'u'])
  expect(device.candidate.mock.calls).toEqual([[], [], [], [], [], [], []])
  expect(vi.mocked(sleep).mock.calls).toEqual([
    [0.5],
    [0.5],
    [0.5],
    [0.5],
    [0.5],
    [0.5],
  ])
})

test('waits for a required Japanese candidate that appears on the second lookup', async (context) => {
  device.candidate.mockReturnValueOnce(false).mockReturnValue(true)
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    out: device.out,
  })
  expect(run).toEqual({
    text: 'kyou今日',
    selection: {anchor: 6, focus: 6},
    state: {foo: 'bar'},
    events: [
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'compositionend'},
    ],
    steps: [
      {
        type: 'compose',
        status: 'done',
        textAfter: 'kyou今日',
        selectionAfter: {anchor: 6, focus: 6},
        focusedAfter: true,
        stateAfter: {foo: 'bar'},
        events: [
          {type: 'input'},
          {type: 'input'},
          {type: 'input'},
          {type: 'input'},
          {type: 'compositionend'},
        ],
        keys: ['k', 'y', 'o', 'u', '今日'],
      },
    ],
  })
  expect(device.candidate.mock.calls).toEqual([[], []])
  expect(vi.mocked(sleep).mock.calls).toEqual([[0.5]])
  expect(device.taps).toEqual(['k', 'y', 'o', 'u', '今日'])
})

test('stops waiting for a required Japanese candidate when the signal aborts', async (context) => {
  const controller = new AbortController()
  const reason = new Error('candidate wait aborted')
  device.candidate.mockReturnValueOnce(false).mockReturnValue(true)
  vi.mocked(sleep).mockImplementationOnce(() => {
    controller.abort(reason)
    return Promise.resolve()
  })

  await expect(
    runOnSimulator(
      {...context, signal: controller.signal},
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'ja-JP',
        steps: [
          {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
        ],
        out: device.out,
      },
    ).catch((error: Error) => error.cause),
  ).resolves.toEqual(reason)
  expect.soft(device.candidate.mock.calls).toEqual([[]])
  expect.soft(device.taps).toEqual(['k', 'y', 'o', 'u'])
})

test('a Japanese compose step records both ends of a composition iOS closed twice', async (context) => {
  // A candidate picked into an empty field commits the word with a `compositionend` and then closes the
  // composition a second time, with an end that carries no data and leaves the field's text as the first
  // left it. That second end reaches the page while the read of the step's boundary is in flight, so the
  // step that composed the word has already fixed its events when it lands. Both ends close that step's
  // composition; the step after it, picking into a field that now holds a word, ends once.
  device.candidate.mockReturnValue(true)
  // The step waits for the commit, which is one read, and then reads its boundary. The second end lands
  // behind that boundary's answer, too late for the step whose composition it closes to see it.
  pickingKeyboard({afterReads: 2})

  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    ],
    out: device.out,
  })

  expect(
    run.steps.map((step) =>
      step.events.filter((event) => event.type === 'compositionend'),
    ),
  ).toEqual([
    [
      {type: 'compositionend', data: '今日', text: 'kyou今日'},
      {type: 'compositionend', data: '', text: 'kyou今日'},
    ],
    [{type: 'compositionend', data: '今日', text: 'kyou今日kyou今日'}],
  ])
})

test('a Japanese compose step records an end iOS fired behind the last boundary of the run', async (context) => {
  // The second end lands after the last step read its boundary, which is the last read the run used to
  // take. No step after it reads the page, so nothing but the run itself can hand that end back.
  device.candidate.mockReturnValue(true)
  pickingKeyboard({afterReads: 2})

  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    out: device.out,
  })

  const ends = (events: PageEvent[]) =>
    events.filter((event) => event.type === 'compositionend')
  expect({
    step: run.steps.map((step) => ends(step.events)),
    run: ends(run.events),
  }).toEqual({
    step: [
      [
        {type: 'compositionend', data: '今日', text: 'kyou今日'},
        {type: 'compositionend', data: '', text: 'kyou今日'},
      ],
    ],
    run: [
      {type: 'compositionend', data: '今日', text: 'kyou今日'},
      {type: 'compositionend', data: '', text: 'kyou今日'},
    ],
  })
})

test('a late end goes to the step that composed the word, across a step that recorded nothing', async (context) => {
  // The second end lands behind the boundary of a page step that recorded nothing of its own, so the step
  // after it is the first to read it. The composition it closes is the pick's, two steps back.
  device.candidate.mockReturnValue(true)
  pickingKeyboard({afterReads: 3})
  pageActions({idle: () => {}})

  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'page', name: 'idle'},
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    ],
    out: device.out,
  })

  expect(
    run.steps.map((step) =>
      step.events.filter((event) => event.type === 'compositionend'),
    ),
  ).toEqual([
    [
      {type: 'compositionend', data: '今日', text: 'kyou今日'},
      {type: 'compositionend', data: '', text: 'kyou今日'},
    ],
    [],
    [{type: 'compositionend', data: '今日', text: 'kyou今日kyou今日'}],
  ])
})

test("a late end that lands before the next step's key goes to the step that composed the word, and the key stays with its own step", async (context) => {
  device.candidate.mockReturnValue(true)
  pickingKeyboard({afterReads: 2})
  const key = {type: 'keydown', key: 'Enter', keyCode: 13}
  device.onReturn = () => {
    device.events.push(key)
  }

  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'enter'},
    ],
    out: device.out,
  })

  expect(
    run.steps.map((step) =>
      step.events.filter(
        (event) => event.type === 'compositionend' || event.type === 'keydown',
      ),
    ),
  ).toEqual([
    [
      {type: 'compositionend', data: '今日', text: 'kyou今日'},
      {type: 'compositionend', data: '', text: 'kyou今日'},
    ],
    [key],
  ])
})

test('a release and the late end behind it stay together on the composition step', async (context) => {
  device.candidate.mockReturnValue(true)
  const release = {type: 'keyup', key: 'Unidentified', keyCode: 229}
  pickingKeyboard({afterReads: 2, release})
  const key = {type: 'keydown', key: 'Enter', keyCode: 13}
  const up = {...key, type: 'keyup'}
  device.onReturn = () => {
    device.events.push(key, up)
  }

  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'enter'},
    ],
    out: device.out,
  })

  expect(
    run.steps.map((step) =>
      step.events.filter(
        (event) =>
          event.type === 'compositionend' ||
          event.type === 'keydown' ||
          event.type === 'keyup',
      ),
    ),
  ).toEqual([
    [
      {type: 'compositionend', data: '今日', text: 'kyou今日'},
      release,
      {type: 'compositionend', data: '', text: 'kyou今日'},
    ],
    [key, up],
  ])
  expect(run.steps.flatMap((step) => step.events)).toEqual(run.events)
})

test("a keyup and a late end that first show in the run's last read of the page both land in the record", async (context) => {
  // The release and the second end land after the compose step read its boundary, so only the run's own
  // read after the last step sees them. The record keeps the end, the release and the duplicate, in order.
  device.candidate.mockReturnValue(true)
  const release = {type: 'keyup', key: 'Unidentified', keyCode: 229}
  pickingKeyboard({afterReads: 2, release})

  const run = await runSteps(context, [
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
  ])

  const tail = [
    {type: 'compositionend', data: '今日', text: 'kyou今日'},
    release,
    {type: 'compositionend', data: '', text: 'kyou今日'},
  ]
  const wanted = (events: PageEvent[]) =>
    events.filter(
      (event) => event.type === 'compositionend' || event.type === 'keyup',
    )
  expect(wanted(run.events)).toEqual(tail)
  expect(run.steps.flatMap((step) => step.events)).toEqual(run.events)
})

test("a late end that lands behind the next step's key fails the run, since thumbjar can't tell which step it belongs to", async (context) => {
  // The second end lands after the enter step read its boundary, so the enter step's key sits between
  // the end and the composition it closes. Moving the end back would carry the key with it; leaving it
  // would put the pick's end in the next step.
  device.candidate.mockReturnValue(true)
  pickingKeyboard({afterReads: 3})
  device.onReturn = () => {
    device.events.push({type: 'keydown', key: 'Enter', keyCode: 13})
  }

  const error = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'enter'},
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    ],
    out: device.out,
  }).catch((thrown: Error) => thrown)

  expect(String(error)).toMatch(
    /^Error: iOS closed a composition after the next step's key reached the page; thumbjar can't attribute that end\nSteps:\n {2}1\. compose: done, .*\n {2}2\. enter: done, .*\n {2}3\. compose: failed/,
  )
})

test("a late end that lands behind the last step's key fails that step and keeps what the page recorded", async (context) => {
  // The second end lands after the enter step read its boundary, so only the run's read after the last
  // step sees it, with the enter step's key between it and the composition it closes.
  device.candidate.mockReturnValue(true)
  pickingKeyboard({afterReads: 3})
  const key = {type: 'keydown', key: 'Enter', keyCode: 13}
  device.onReturn = () => {
    device.events.push(key)
  }

  const error = await runSteps(context, [
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    {type: 'enter'},
  ]).catch((thrown: Error) => thrown)

  const refusal =
    "iOS closed a composition after the next step's key reached the page; thumbjar can't attribute that end"
  expect(String(error)).toMatch(
    new RegExp(
      `^Error: ${refusal}\\nSteps:\\n {2}1\\. compose: done, .*\\n {2}2\\. enter: failed`,
    ),
  )
  const records = failedStepRecords(driverRuns.at(-1)!)
  expect(
    records?.map(({status, reason, events}) => ({
      status,
      reason,
      events: events.filter(
        (event) => event.type === 'compositionend' || event.type === 'keydown',
      ),
    })),
  ).toEqual([
    {
      status: 'done',
      reason: undefined,
      events: [{type: 'compositionend', data: '今日', text: 'kyou今日'}],
    },
    {
      status: 'failed',
      reason: `Error: ${refusal}`,
      events: [key, {type: 'compositionend', data: '', text: 'kyou今日'}],
    },
  ])
})

test("an abort during the run's last read of the page ends the run with the abort reason", async (context) => {
  // After the last step, the run reads the page once more for an end that landed behind that step's
  // boundary. A page that answers nothing leaves the run as read, but the test's abort is not a page
  // that answers nothing: the run ends with its reason instead of returning as complete.
  const controller = new AbortController()
  const reason = new Error('aborted during the last read')
  device.candidate.mockReturnValue(true)
  let picked = false
  let reads = 0
  device.onKey = (name) => {
    device.text += name
    if (name === '今日') {
      picked = true
      device.events.push({
        type: 'compositionend',
        data: name,
        text: device.text,
      })
    }
  }
  device.onRead = () => {
    if (!picked) {
      return
    }
    reads += 1
    // The step waits for the commit, then reads its boundary; the third read is the run's own.
    if (reads === 3) {
      controller.abort(reason)
    }
  }

  await expect(
    runOnSimulator(
      {...context, signal: controller.signal},
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'ja-JP',
        steps: [
          {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
        ],
        out: device.out,
      },
    ),
  ).rejects.toBe(reason)
  expect(reads).toBe(3)
})
/**
 * Make the fake keyboard pick a candidate the way the iOS Romaji keyboard does when the word goes into an
 * empty field: the pick commits the word with a `compositionend`, and the composition then closes a second
 * time, `afterReads` reads of the page later, with an end that carries no data and leaves the field's text
 * where the commit left it. That second end is in flight while the reads around it answer, so which read
 * first sees it is what `afterReads` says. Only the first pick ends twice, since only it picks into an
 * empty field. A letter key opens the composition or extends the open one.
 */
function pickingKeyboard({
  afterReads,
  release,
}: {
  afterReads: number
  release?: PageEvent
}) {
  let open = false
  let picks = 0
  let reads: number | undefined
  device.onKey = (name) => {
    if (name !== '今日') {
      if (!open) {
        open = true
        device.events.push({type: 'compositionstart'})
      }
      device.text += name
      device.events.push({type: 'input', inputType: 'insertCompositionText'})
      return
    }
    open = false
    picks += 1
    device.text += name
    device.events.push({type: 'compositionend', data: name, text: device.text})
    if (picks === 1) {
      reads = 0
    }
  }
  device.onRead = () => {
    if (reads === undefined) {
      return
    }
    reads += 1
    if (reads < afterReads) {
      return
    }
    reads = undefined
    if (release) {
      device.events.push(release)
    }
    device.events.push({type: 'compositionend', data: '', text: device.text})
  }
}

/**
 * Make the fake keyboard compose the way the iOS Romaji keyboard does: a letter key opens a composition or
 * extends the open one, and Return commits the open one, which the page records as `compositionend` and
 * which adds no newline. Return with no composition open types a newline instead, as it does on the
 * simulator, so a driver that taps it when nothing is open leaves one in the field.
 *
 * `space` is what the Space key does to the composition, which is what these tests vary: `converts` picks
 * a conversion and leaves the composition open, `commits` closes it, and `types nothing` is a Space the
 * page records nothing for. `after` delays what Space does by that many milliseconds, as a keyboard whose
 * conversion reaches the page after the tap answered. `spread` records Space's events that many
 * milliseconds apart rather than all at once, as the keyboard's own burst arrives.
 */
function romajiKeyboard({
  space,
  after = 0,
  spread = 0,
}: {
  space: 'converts' | 'commits' | 'types nothing'
  after?: number
  spread?: number
}) {
  let open = false
  const end = () => {
    open = false
    device.events.push({type: 'compositionend'})
  }
  const onSpace = () => {
    if (space === 'types nothing') {
      return
    }
    device.events.push({type: 'compositionupdate'})
    if (space !== 'commits') {
      return
    }
    if (spread === 0) {
      end()
      return
    }
    // The rest of the burst lands later, so a reader that answered on the first event of it would see a
    // composition this Space goes on to close.
    setTimeout(end, spread)
  }
  device.onKey = (name) => {
    if (name === 'space') {
      if (after === 0) {
        onSpace()
      } else {
        setTimeout(onSpace, after)
      }
      return
    }
    if (!open) {
      open = true
      device.events.push({type: 'compositionstart'})
    }
    device.text += name
    device.events.push({type: 'input', inputType: 'insertCompositionText'})
  }
  device.onReturn = () => {
    if (open) {
      end()
      return
    }
    device.text += '\n'
    device.events.push(
      {type: 'beforeinput', inputType: 'insertParagraph'},
      {type: 'input', inputType: 'insertParagraph'},
    )
  }
}

/** Run one Japanese `kyou` compose step committed with Space, which is the path these tests are about. */
function composeKyouWithSpace(context: Parameters<typeof runOnSimulator>[0]) {
  return runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'compose', letters: 'kyou', commit: 'space'}],
    out: device.out,
  })
}

for (const spaceName of [' ', 'space']) {
  test(`compose commits after existing text with a key named ${JSON.stringify(spaceName)}`, async (context) => {
    device.keyboard = 'en-US'
    device.spaceName = spaceName
    device.start = spaceName === ' ' ? 'ipad-letters' : 'english-letters'
    device.text = 'before '
    device.onKey = (name) => {
      device.text += name === 'space' ? ' ' : name
      device.events.push({type: 'input', inputType: 'insertText'})
    }

    const run = await runOnSimulator(context, {
      url: 'http://localhost:8765/editor.html',
      keyboard: device.keyboard,
      steps: [{type: 'compose', letters: 'the', commit: 'space'}],
      out: device.out,
    })

    expect(run.text).toBe('before the ')
    expect(run.steps[0]?.keys).toEqual(['t', 'h', 'e', 'space'])
  })
}

test('compose reports the keyboard when no key occupies the space position', async (context) => {
  device.keyboard = 'en-US'
  device.spaceName = ''
  await expect(
    runSteps(context, [{type: 'compose', letters: 'the', commit: 'space'}]),
  ).rejects.toThrow(/no single space key.*more.*Return/)
  expect(device.taps).toEqual(['t', 'h', 'e'])
})

for (const spaceName of ['空白', '次候補']) {
  test(`compose commits with a key named ${spaceName}`, async (context) => {
    device.spaceName = spaceName
    const converts = spaceName === '次候補'
    romajiKeyboard({space: converts ? 'converts' : 'commits'})

    const run = await composeKyouWithSpace(context)

    expect(run.text).toBe('kyou')
    expect(run.steps[0]?.keys).toEqual([
      'k',
      'y',
      'o',
      'u',
      'space',
      ...(converts ? ['Return'] : []),
    ])
    expect(run.steps[0]?.events.at(-1)).toEqual({type: 'compositionend'})
  })
}

test('a Japanese compose step taps Return to commit the conversion Space left open', async (context) => {
  romajiKeyboard({space: 'converts'})

  const run = await composeKyouWithSpace(context)

  expect({taps: device.taps, text: run.text}).toEqual({
    taps: ['k', 'y', 'o', 'u', 'space', 'Return'],
    text: 'kyou',
  })
  expect(run.steps[0]?.events.at(-1)).toEqual({type: 'compositionend'})
})

test('a Japanese compose step whose Space committed the word taps no Return, which would type a newline', async (context) => {
  // The page says the composition is closed, so there is nothing left for Return to commit and its tap
  // would only insert a line break into the field the case asserts on.
  romajiKeyboard({space: 'commits'})

  const run = await composeKyouWithSpace(context)

  expect({taps: device.taps, text: run.text}).toEqual({
    taps: ['k', 'y', 'o', 'u', 'space'],
    text: 'kyou',
  })
})

test('a Japanese compose step the page recorded no composition for taps no Return, and fails for want of a commit with the field as the keys left it', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  // A field that takes the Japanese keys as plain text, so no composition ever opens. The step has no
  // commit to wait for either way, and the failure is about that, not about a newline the driver typed.
  device.onKey = (name) => {
    device.text += name === 'space' ? ' ' : name
    device.events.push({type: 'input', inputType: 'insertText'})
  }

  const ended = composeKyouWithSpace(context).catch(
    (error: Error) => error.message,
  )
  await vi.advanceTimersByTimeAsync(20_000)

  expect(await ended).toMatch(
    /^the page did not record the step's input within 5000 ms/,
  )
  expect({taps: device.taps, text: device.text}).toEqual({
    taps: ['k', 'y', 'o', 'u', 'space'],
    text: 'kyou ',
  })
})

test('a Japanese compose step reads the composition the step itself left open, not one an earlier step already closed', async (context) => {
  // The log still holds the first word's `compositionstart`, which a reader that stopped at the first one
  // would take for an open composition and commit with a Return nothing is left to commit.
  romajiKeyboard({space: 'converts'})

  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [
      {type: 'compose', letters: 'kyou', commit: 'space'},
      {type: 'compose', letters: 'ka', commit: 'space'},
    ],
    out: device.out,
  })

  expect({taps: device.taps, text: run.text}).toEqual({
    taps: ['k', 'y', 'o', 'u', 'space', 'Return', 'k', 'a', 'space', 'Return'],
    text: 'kyouka',
  })
})

test('a Japanese compose step waits for the page to record the Space before it decides whether to tap Return', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  // The conversion reaches the page 300 ms after the tap answered. A driver that read the page at once
  // would still see the composition the letters opened and commit a word Space had already committed.
  romajiKeyboard({space: 'commits', after: 300})

  const ended = composeKyouWithSpace(context)
  await vi.advanceTimersByTimeAsync(20_000)
  const run = await ended

  expect({taps: device.taps, text: run.text}).toEqual({
    taps: ['k', 'y', 'o', 'u', 'space'],
    text: 'kyou',
  })
})

test("a Japanese compose step waits out the Space's whole burst of events before it decides whether to tap Return", async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  // Space records its conversion first and closes the composition 300 ms later, as the keyboard's events
  // reach the page in a burst. A driver that answered on the first event of the burst would see the
  // composition still open and tap a Return that types a newline.
  romajiKeyboard({space: 'commits', spread: 300})

  const ended = composeKyouWithSpace(context)
  await vi.advanceTimersByTimeAsync(20_000)
  const run = await ended

  expect({taps: device.taps, text: run.text}).toEqual({
    taps: ['k', 'y', 'o', 'u', 'space'],
    text: 'kyou',
  })
})

test('records page boundaries and taps each letter once in each compose step', async (context) => {
  device.keyboard = 'en-US'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [
      {type: 'compose', letters: 'foo', commit: 'space'},
      {type: 'compose', letters: 'foo', commit: 'space'},
    ],
    out: device.out,
  })
  expect(device.candidate.mock.calls).toEqual([])
  expect(vi.mocked(sleep).mock.calls).toEqual([])
  expect(run).toEqual({
    text: 'foospacefoospace',
    selection: {anchor: 16, focus: 16},
    state: {foo: 'bar'},
    events: [
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
      {type: 'input'},
    ],
    steps: [
      {
        type: 'compose',
        status: 'done',
        textAfter: 'foospace',
        selectionAfter: {anchor: 8, focus: 8},
        focusedAfter: true,
        stateAfter: {foo: 'bar'},
        events: [
          {type: 'input'},
          {type: 'input'},
          {type: 'input'},
          {type: 'input'},
        ],
        keys: ['f', 'o', 'o', 'space'],
      },
      {
        type: 'compose',
        status: 'done',
        textAfter: 'foospacefoospace',
        selectionAfter: {anchor: 16, focus: 16},
        focusedAfter: true,
        stateAfter: {foo: 'bar'},
        events: [
          {type: 'input'},
          {type: 'input'},
          {type: 'input'},
          {type: 'input'},
        ],
        keys: ['f', 'o', 'o', 'space'],
      },
    ],
  })
})

test('a dropped first tap fails with the letter missing instead of tapping it again', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.dropped = true
  device.keyboard = 'en-US'
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [
      {type: 'compose', letters: 'foo', commit: 'space'},
      {type: 'compose', letters: 'bar', commit: 'space'},
    ],
    out: device.out,
  }).catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(10_000)
  await expect(ended).resolves.toEqual(
    "the page did not record the step's input within 5000 ms\nSteps:\n  1. compose: failed (Error: the page did not record the step's input within 5000 ms), textAfter 'oospace', keys f o o space\n  2. compose: skipped (step 1 failed), textAfter None, keys none",
  )
  expect(device.taps).toEqual(['f', 'o', 'o', 'space'])
  expect(device.text).toEqual('oospace')
})

test('switches to the Japanese keyboard on a simulator whose globe key is 次のキーボード', async (context) => {
  // A simulator set to Japanese names the globe key 次のキーボード and has no 'Next keyboard'.
  device.globe = '次のキーボード'
  device.layout = 'en'
  device.candidate.mockReturnValue(true)
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    out: device.out,
  })
  expect(run.text).toEqual('kyou今日')
  expect(device.taps).toEqual(['次のキーボード', 'k', 'y', 'o', 'u', '今日'])
})

test("dismisses the keyboard tip the first globe tap opens, and types once it's gone", async (context) => {
  // A simulator nobody has used yet opens iOS's one-time keyboard tip on the first globe tap. It covers
  // the keyboard, so every key after it is found and clicked and types nothing.
  device.globe = '次のキーボード'
  device.layout = 'en'
  device.tipOnGlobe = true
  device.candidate.mockReturnValue(true)
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    out: device.out,
  })
  expect(run.text).toEqual('kyou今日')
  // Dismissed on the globe tap that opened it, before the first letter.
  expect(device.dismissed).toEqual([{tip: 'keyboard', afterTaps: 1}])
  expect(device.taps).toEqual(['次のキーボード', 'k', 'y', 'o', 'u', '今日'])
})

test("dismisses Safari's tip popover before the first tap", async (context) => {
  // The popover swallows every tap under it, so a dismissal that came after the first key would leave
  // the field empty.
  device.keyboard = 'en-US'
  device.safariTip = true
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'compose', letters: 'foo', commit: 'space'}],
    out: device.out,
  })
  expect(run.text).toEqual('foospace')
  expect(device.dismissed).toEqual([{tip: 'safari', afterTaps: 0}])
  expect(device.taps).toEqual(['f', 'o', 'o', 'space'])
})

test('taps that type nothing fail the step naming them, instead of a later failure about the page', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  // As when something covers the keyboard: the keys are found and clicked, and the field stays empty.
  device.onKey = () => {}
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'compose', letters: 'foo', commit: 'space'}],
    out: device.out,
  }).catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toEqual(
    "the keys f o o space typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard\nSteps:\n  1. compose: failed (Error: the keys f o o space typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard), textAfter '', keys f o o space",
  )
  expect(device.taps).toEqual(['f', 'o', 'o', 'space'])
})

test("a Japanese candidate the keyboard never saw the letters for fails on the keys, not on the keyboard's dictionary", async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.onKey = () => {}
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'compose', letters: 'kyou', commit: {candidate: '今日'}}],
    out: device.out,
  }).catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toEqual(
    "the keys k y o u typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard\nSteps:\n  1. compose: failed (Error: the keys k y o u typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard), textAfter '', keys k y o u",
  )
  expect(device.taps).toEqual(['k', 'y', 'o', 'u'])
})

test('a backspace step whose Delete keys remove nothing fails naming them', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  device.onDelete = () => {}
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace', times: 2}],
    out: device.out,
  }).catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toEqual(
    "the keys delete delete typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard\nSteps:\n  1. backspace: failed (Error: the keys delete delete typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard), textAfter 'foo', keys delete delete",
  )
  expect(device.taps).toEqual(['delete', 'delete'])
})

test('a backspace step with only uncancelled Delete downs and ups still fails naming them', async (context) => {
  // The keys arrived, but nothing was typed or deleted and the page did not consume them: as covered as
  // a key the page never heard.
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  device.onDelete = () => {
    device.events.push({
      type: 'keydown',
      key: 'Backspace',
      keyCode: 8,
      cancelable: true,
      defaultPrevented: false,
    })
    device.events.push({type: 'keyup', key: 'Backspace', keyCode: 8})
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace', times: 2}],
    out: device.out,
  }).catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toEqual(
    "the keys delete delete typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard\nSteps:\n  1. backspace: failed (Error: the keys delete delete typed nothing in step 1: the page recorded no input from them; something may be covering the iOS keyboard), textAfter 'foo', keys delete delete",
  )
})

test('a backspace step whose Delete key the page cancelled in keydown is done, since the page consumed it', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  const key = {
    type: 'keydown',
    key: 'Backspace',
    keyCode: 8,
    cancelable: true,
    defaultPrevented: true,
  }
  const release = {type: 'keyup', key: 'Backspace', keyCode: 8}
  device.onDelete = () => {
    device.events.push(key, release)
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace'}],
    out: device.out,
  }).then((run) =>
    run.steps.map(({status, textAfter, events}) => ({
      status,
      textAfter,
      events,
    })),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toEqual([
    {status: 'done', textAfter: 'foo', events: [key, release]},
  ])
})

test('a late release belongs to the next step and alone does not count as input', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  const down = {
    type: 'keydown',
    key: 'Backspace',
    keyCode: 8,
    defaultPrevented: true,
  }
  const up = {type: 'keyup', key: 'Backspace', keyCode: 8}
  device.onDelete = () => {
    device.events.push(down)
    device.onDelete = () => {
      device.events.push(up)
    }
  }
  const ended = runSteps(context, [
    {type: 'backspace'},
    {type: 'backspace'},
  ]).catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toMatch(
    /the keys delete typed nothing in step 2/,
  )
  expect(
    failedStepRecords(driverRuns.at(-1)!)?.map((step) => step.events),
  ).toEqual([[down], [up]])
})

test('a compose step whose letters reach the page as keydown only fails on the keys, not on the commit', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.onKey = (name) => {
    device.events.push({type: 'keydown', key: name, keyCode: 229})
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'compose', letters: 'foo', commit: 'space'}],
    out: device.out,
  }).catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toMatch(
    /^the keys f o o space typed nothing in step 1: the page recorded no input from them/,
  )
})

test('a backspace step succeeds when the page reports no selection, since the caret may be where Delete removes nothing', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  device.noSelection = true
  device.onDelete = () => {}
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace'}],
    out: device.out,
  }).then((run) =>
    run.steps.map(({type, status, textAfter}) => ({type, status, textAfter})),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toEqual([
    {type: 'backspace', status: 'done', textAfter: 'foo'},
  ])
  expect(device.taps).toEqual(['delete'])
})

test('a backspace step on an empty field succeeds, since Delete there removes nothing by right', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.onDelete = () => {}
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace'}],
    out: device.out,
  }).then((run) => run.steps)
  await vi.advanceTimersByTimeAsync(20_000)
  await expect(ended).resolves.toEqual([
    {
      type: 'backspace',
      status: 'done',
      textAfter: '',
      selectionAfter: {anchor: 0, focus: 0},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [],
      keys: ['delete'],
    },
  ])
})
test('an iOS session fault before a typing tap ends faulted', async (context) => {
  device.keyboard = 'en-US'
  device.remote.mockRejectedValueOnce(new Error('session failed'))
  await expect(
    runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}]),
  ).rejects.toThrow('session failed')
  expect(driverRuns.at(-1)?.state).toEqual('faulted')
  expect(device.taps).toEqual([])
})

test('an iOS session turns on autocorrect and predictive text before typing', async (context) => {
  device.keyboard = 'en-US'
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  expect(device.settings).toEqual({
    keyboardAutocorrection: true,
    keyboardPrediction: true,
  })
  // Before the page opens and the field is focused, so the keyboard comes up with them on.
  expect(device.calls.slice(0, 4)).toEqual([
    'getOrientation',
    'updateSettings',
    'getSettings',
    'url',
  ])
})

test.for([
  ['LANDSCAPE', 'landscape'],
  [
    'UIA_DEVICE_ORIENTATION_LANDSCAPERIGHT',
    'uia_device_orientation_landscaperight',
  ],
])(
  'an iOS session in %s is refused before any setting, page or tap',
  async ([value, shown], context) => {
    device.keyboard = 'en-US'
    device.udid = 'AAAA-1111'
    device.orientation = value
    await expect(
      runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}]),
    ).rejects.toThrow(
      new Error(
        `The iOS simulator AAAA-1111 is in ${shown}, and thumbjar only types in portrait. Rotate it to portrait (Device › Rotate Left in Simulator, or Rotate Right) and run again.`,
      ),
    )
    expect(device.calls).toEqual(['getOrientation'])
    expect(device.taps).toEqual([])
    expect(device.deleteSession).toHaveBeenCalledTimes(1)
  },
)

test('an iOS session whose orientation cannot be read is refused', async (context) => {
  device.keyboard = 'en-US'
  device.udid = 'AAAA-1111'
  device.orientationError = new Error('unknown command')
  await expect(
    runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}]),
  ).rejects.toThrow(
    'thumbjar could not read the orientation of the iOS simulator AAAA-1111 (unknown command), so it does not know where the keys are. It refuses rather than guessing: check that the simulator is booted and in portrait, then run again.',
  )
  expect(device.calls).toEqual(['getOrientation'])
  expect(device.taps).toEqual([])
  expect(device.deleteSession).toHaveBeenCalledTimes(1)
})

test('an iOS session whose orientation is not a string is refused', async (context) => {
  device.keyboard = 'en-US'
  device.udid = 'AAAA-1111'
  device.orientation = undefined
  await expect(
    runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}]),
  ).rejects.toThrow(
    'thumbjar could not read the orientation of the iOS simulator AAAA-1111 (it answered undefined)',
  )
  expect(device.calls).toEqual(['getOrientation'])
})

test('an iOS session gives POST /session at least as long as Appium may launch WebDriverAgent', async (context) => {
  device.keyboard = 'en-US'
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  const [options] = device.remote.mock.calls.at(-1)!
  // Appium answers `POST /session` only once WebDriverAgent is up. A client that gave up first would ask
  // for a second session while the first one's launch was still running, and that one fails with
  // "WebDriverAgent is not initialized".
  expect(options.connectionRetryTimeout).toBeGreaterThanOrEqual(
    options.capabilities['appium:wdaLaunchTimeout'],
  )
})

test('an iOS session asks for no launch arguments of its own', async (context) => {
  device.keyboard = 'en-US'
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  const [options] = device.remote.mock.calls.at(-1)!
  // A session carrying `processArguments` has the driver relaunch Safari with an argument list of its own,
  // and the remote debugger then reports no web application to attach to for about one session in ten.
  // Safari's tips are off because the run wrote TipKit's switch into the simulator before this launch.
  expect(options.capabilities).not.toHaveProperty('appium:processArguments')
})

test("an iOS session leaves Safari's fraudulent-website warning as Safari has it", async (context) => {
  device.keyboard = 'en-US'
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  const [options] = device.remote.mock.calls.at(-1)!
  // With `safariIgnoreFraudWarning` the driver updates Safari's preferences at the start of every session, a step
  // with no deadline that took 142 to 424 s on some first sessions after boot, and also launches Safari with
  // `-WarnAboutFraudulentWebsites 0`. Absent, not `false`: false updates the preference too.
  expect(options.capabilities).not.toHaveProperty(
    'appium:safariIgnoreFraudWarning',
  )
})

test('an iOS session leaves Safari running for the next one', async (context) => {
  device.keyboard = 'en-US'
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  const [options] = device.remote.mock.calls.at(-1)!
  // Without `noReset` the driver ends Safari with the session and launches it again for the next, and a
  // relaunched Safari sometimes does not register with Web Inspector. Safari keeps its site data across
  // sessions as a result.
  expect(options.capabilities['appium:noReset']).toBe(true)
})

test('an iOS session records that the first tap focused the field, with no Safari tip on screen', async (context) => {
  device.keyboard = 'en-US'
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  expect(callArtifact(context).firstTap).toEqual({
    safariTip: 'not on screen',
    focused: 'first tap',
  })
})

test('an iOS session records the fallback tap when the keyboard did not come up on the first', async (context) => {
  device.keyboard = 'en-US'
  device.fieldTapShowsKeyboard = false
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  expect(callArtifact(context).firstTap).toEqual({
    safariTip: 'not on screen',
    focused: 'fallback tap',
  })
})

test('an iOS session whose keyboard never comes up records that no tap focused the field', async (context) => {
  device.keyboard = 'en-US'
  device.fieldTapShowsKeyboard = false
  device.textViewTapShowsKeyboard = false
  await expect(
    runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}]),
  ).rejects.toThrow()
  expect(callArtifact(context).firstTap).toEqual({
    safariTip: 'not on screen',
    focused: 'no tap',
  })
})

test('an iOS session says which tap focused the field in a PHASE line', async (context) => {
  device.keyboard = 'en-US'
  const lines: string[] = []
  const printed = vi
    .spyOn(console, 'log')
    .mockImplementation((line: unknown) => {
      lines.push(String(line).replace(/^PHASE \+\s*\d+\.\d+s /, ''))
    })
  try {
    await runSteps(context, [
      {type: 'compose', letters: 'foo', commit: 'space'},
    ])
    device.fieldTapShowsKeyboard = false
    device.safariTip = true
    await runSteps(context, [
      {type: 'compose', letters: 'foo', commit: 'space'},
    ])
  } finally {
    printed.mockRestore()
  }
  // The run keeps every PHASE line in `vitest.log`, so CI history gives the fallback rate over the runs.
  expect(lines.filter((line) => line.startsWith('first tap: '))).toEqual([
    'first tap: Safari tip not on screen, focused by the first tap',
    'first tap: Safari tip on screen, focused by the fallback tap',
  ])
})

test("an iOS session records Safari's tip as on screen when it is up at the first tap", async (context) => {
  device.keyboard = 'en-US'
  device.safariTip = true
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  expect(callArtifact(context).firstTap).toEqual({
    safariTip: 'on screen',
    focused: 'fallback tap',
  })
})

test('an iOS session turns off transport retries', async (context) => {
  device.keyboard = 'en-US'
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  const [options] = device.remote.mock.calls.at(-1)!
  // A second `POST /session` would abandon a WebDriverAgent launch still in progress, and a re-sent tap
  // would type its key twice.
  expect(options.connectionRetryCount).toEqual(0)
})

test("an iOS session opens on the simulator the session names, not the one this process's environment does", async (context) => {
  device.keyboard = 'en-US'
  // The simulator a `thumbjar run` of its own prepared, which this process was started with.
  vi.stubEnv('THUMBJAR_IOS_UDID', 'udid-from-the-environment')
  vi.stubEnv('THUMBJAR_IOS_VERSION', '18.0')
  // The one this call is for.
  device.udid = 'udid-from-the-session'
  device.iosVersion = '26.1'
  device.wdaPath = '/runner.app'
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  device.udid = undefined
  device.iosVersion = undefined
  device.wdaPath = undefined
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  expect(
    device.remote.mock.calls.map(([options]) => [
      options.capabilities['appium:udid'],
      options.capabilities['appium:platformVersion'],
      options.capabilities['appium:prebuiltWDAPath'],
    ]),
  ).toEqual([
    ['udid-from-the-session', '26.1', '/runner.app'],
    [undefined, undefined, undefined],
  ])
})

test('an iOS session opens through the Appium the session names, and 127.0.0.1:4723 without one', async (context) => {
  device.keyboard = 'en-US'
  device.appiumUrl = 'http://127.0.0.1:4799'
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  device.appiumUrl = undefined
  await runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}])
  expect(
    device.remote.mock.calls.map(([options]) => [
      options.protocol,
      options.hostname,
      options.port,
      options.path,
    ]),
  ).toEqual([
    ['http', '127.0.0.1', 4799, '/'],
    ['http', '127.0.0.1', 4723, '/'],
  ])
})

test('an iOS session that WebDriverAgent leaves with autocorrect off ends faulted before a typing tap', async (context) => {
  device.keyboard = 'en-US'
  device.appliesSettings = false
  await expect(
    runSteps(context, [{type: 'compose', letters: 'foo', commit: 'space'}]),
  ).rejects.toThrow(
    'WebDriverAgent did not apply the keyboard settings: keyboardAutocorrection is false, not true, keyboardPrediction is false, not true',
  )
  expect(driverRuns.at(-1)?.state).toEqual('faulted')
  expect(device.calls).toEqual([
    'getOrientation',
    'updateSettings',
    'getSettings',
  ])
})

test('an iOS fault after a typing tap ends inconclusive', async (context) => {
  await expect(
    runSteps(context, [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
    ]),
  ).rejects.toThrow('did not offer the candidate')
  expect(driverRuns.at(-1)?.state).toEqual('inconclusive')
  expect(device.taps).toEqual(['k', 'y', 'o', 'u'])
})

/** Safari's hierarchy on the P0 probe's iPhone: the web view under the bar, and the field 62 points down. */
const CARET_SOURCE = `<?xml version="1.0" encoding="UTF-8"?>
<XCUIElementTypeApplication type="XCUIElementTypeApplication" x="0" y="0" width="402" height="874">
  <XCUIElementTypeWebView type="XCUIElementTypeWebView" x="0" y="0" width="402" height="874">
    <XCUIElementTypeTextView type="XCUIElementTypeTextView" value="x" x="8" y="70" width="386" height="62"/>
  </XCUIElementTypeWebView>
</XCUIElementTypeApplication>`

/** The page's read of a caret after `x`, which maps to screen point 19,83 through {@link CARET_SOURCE}. */
const CARET = {
  selection: {text: 'x', anchor: 1, focus: 1},
  caret: {x: 19, top: 9, bottom: 32},
  field: {left: 8, top: 8, right: 394, bottom: 70},
  viewport: {left: 0, top: 0, right: 402, bottom: 377, scale: 1},
  devicePixelRatio: 3,
  touchEnds: 0,
}

test('a tapCaret step taps the caret natively, ends once the page saw the touch end, and records the tap', async (context) => {
  device.keyboard = 'en-US'
  device.text = 'x'
  device.caret = CARET
  device.caretSource = CARET_SOURCE
  const screenTaps: Array<{x: number; y: number}> = []
  device.onScreenTap = (point) => {
    screenTaps.push(point)
    device.touchEnds += 1
  }

  const run = await runSteps(context, [{type: 'tapCaret'}])

  expect({
    screenTaps,
    record: run.steps[0],
    state: driverRuns.at(-1)?.state,
  }).toEqual({
    screenTaps: [{x: 19, y: 83}],
    record: {
      type: 'tapCaret',
      status: 'done',
      textAfter: 'x',
      selectionAfter: {anchor: 1, focus: 1},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [],
      keys: ['caret'],
    },
    state: 'complete',
  })
})

test('a tapCaret step on selected text is refused before any touch, and the call fails as a mistake in the case', async (context) => {
  device.keyboard = 'en-US'
  device.text = 'x'
  device.caret = {
    refused:
      'text is selected (0 to 1 in UTF-16 offsets), so there is no caret to tap',
    caseMistake: true,
  }
  device.caretSource = CARET_SOURCE
  const screenTaps: unknown[] = []
  device.onScreenTap = (point) => screenTaps.push(point)

  const error = await runSteps(context, [
    {type: 'tapCaret'},
    {type: 'compose', letters: 'foo', commit: 'space'},
  ]).then(
    () => new Error('the run passed'),
    (thrown: unknown) => thrown as Error,
  )

  expect({
    message: error.message.split('\n')[0],
    screenTaps,
    keyTaps: device.taps,
    state: driverRuns.at(-1)?.state,
    records: driverRuns.at(-1)?.taps?.map((step) => step.keys),
  }).toEqual({
    message:
      'the caret tap was refused: text is selected (0 to 1 in UTF-16 offsets), so there is no caret to tap',
    screenTaps: [],
    keyTaps: [],
    state: 'case-mistake',
    records: [[]],
  })
})

test('a tapCaret step the driver cannot place is refused before any touch, and the call ends faulted, as no input was sent', async (context) => {
  device.keyboard = 'en-US'
  device.text = 'x'
  device.caret = CARET
  // A second text view of the field's size, which the driver cannot tell from the field.
  device.caretSource = CARET_SOURCE.replace(
    '</XCUIElementTypeWebView>',
    '  <XCUIElementTypeTextView type="XCUIElementTypeTextView" value="" x="8" y="170" width="386" height="62"/>\n  </XCUIElementTypeWebView>',
  )
  const screenTaps: unknown[] = []
  device.onScreenTap = (point) => screenTaps.push(point)

  const error = await runSteps(context, [{type: 'tapCaret'}]).then(
    () => new Error('the run passed'),
    (thrown: unknown) => thrown as Error,
  )

  expect({
    message: error.message.split('\n')[0],
    screenTaps,
    state: driverRuns.at(-1)?.state,
  }).toEqual({
    message:
      "the caret tap was refused: 2 native nodes in the web view have the field's width of 386 screen units, so the driver cannot tell which one is the field",
    screenTaps: [],
    state: 'faulted',
  })
})

test('a tapCaret step whose touch never ends in the field waits until the test stops it, says the tap was not observed, and the call ends inconclusive', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'x'
  device.caret = CARET
  device.caretSource = CARET_SOURCE
  const controller = new AbortController()
  const reason = new Error('Test timed out in 1500000ms.')
  device.onScreenTap = () => {
    setTimeout(() => controller.abort(reason), 60_000)
  }

  const running = runSteps({...context, signal: controller.signal}, [
    {type: 'tapCaret'},
  ]).then(
    () => new Error('the run passed'),
    (thrown: unknown) => thrown as Error,
  )
  await vi.advanceTimersByTimeAsync(120_000)
  const error = await running
  const steps = (error.cause as Error & {cause?: unknown}) ?? error

  expect({
    message: error.message.split('\n')[0],
    cause: steps.cause,
    keys: driverRuns.at(-1)?.taps?.map((step) => step.keys),
  }).toEqual({
    message:
      'the tap was not observed in the field: no touch ended in it before the step was stopped',
    cause: reason,
    keys: [['caret']],
  })
})

/** The page's read of the `w` of `hello world`, which maps to screen point 61,83 through {@link CARET_SOURCE}. */
const GLYPH = {
  selection: {text: 'hello world', anchor: 11, focus: 11},
  grapheme: 'w',
  glyph: {x: 61, top: 9, bottom: 32},
  field: {left: 8, top: 8, right: 394, bottom: 70},
  viewport: {left: 0, top: 0, right: 402, bottom: 377, scale: 1},
  devicePixelRatio: 3,
}

test('a tap step taps the middle of its grapheme natively, ends once the page saw the touch end and the selection settle, and records the tap', async (context) => {
  device.keyboard = 'en-US'
  device.text = 'hello world'
  device.glyph = GLYPH
  device.caretSource = CARET_SOURCE
  const screenTaps: Array<{x: number; y: number}> = []
  device.onScreenTap = (point) => {
    screenTaps.push(point)
    device.touches = {ends: 1, cancels: 0, settled: 1}
  }

  const run = await runSteps(context, [{type: 'tap', at: 6}])

  expect({
    screenTaps,
    keys: run.steps[0]?.keys,
    status: run.steps[0]?.status,
    state: driverRuns.at(-1)?.state,
  }).toEqual({
    screenTaps: [{x: 61, y: 83}],
    keys: ['tap'],
    status: 'done',
    state: 'complete',
  })
})

test('a page tap records one native tap and the boundary after pointerdown without a click', async (context) => {
  device.keyboard = 'en-US'
  device.caretSource = CARET_SOURCE
  device.glyph = {
    ...GLYPH,
    line: GLYPH.glyph,
    identity: 1,
    rect: {left: 56, right: 66, top: 9, bottom: 32},
  }
  const points: unknown[] = []
  device.onScreenTap = (point) => {
    points.push(point)
    device.pageArrival = true
    device.text = 'annotated'
  }
  const run = await runSteps(context, [{type: 'tapPage', selector: 'button'}])
  expect(points).toEqual([{x: 61, y: 83}])
  expect(device.pageSources).toEqual(2)
  expect(run.steps[0]?.keys).toEqual(['tapPage'])
  expect(run.steps[0]?.textAfter).toEqual('annotated')
})

test.for([1, 2])(
  'one native double tap settles after %i pointerups',
  async (ends, context) => {
    device.keyboard = 'en-US'
    device.text = 'hello world'
    device.glyph = GLYPH
    device.caretSource = CARET_SOURCE
    const points: unknown[] = []
    device.onDoubleTap = (point) => {
      points.push(point)
      device.touches = {ends, cancels: 0, settled: 1}
      device.glyphSelection = {anchor: 6, focus: 11}
    }
    const run = await runSteps(context, [{type: 'doubleTap', at: 6}])
    expect(points).toEqual([{x: 61, y: 83}])
    expect(run.steps[0]?.keys).toEqual(['doubleTap'])
  },
)

test('a double tap that selects no text fails its step with where the caret is, once, without a repeat', async (context) => {
  device.keyboard = 'en-US'
  device.text = 'hello world'
  device.glyph = GLYPH
  device.caretSource = CARET_SOURCE
  let doubleTaps = 0
  device.onDoubleTap = () => {
    doubleTaps += 1
    device.touches = {ends: 2, cancels: 0, settled: 1}
    device.glyphSelection = {anchor: 11, focus: 11}
  }

  const error = await runSteps(context, [{type: 'doubleTap', at: 6}]).catch(
    (error: Error) => error,
  )

  expect({
    message: error instanceof Error ? error.message.split('\n')[0] : error,
    doubleTaps,
    state: driverRuns.at(-1)?.state,
    selectionAfter: failedStepRecords(driverRuns.at(-1)!)?.[0]?.selectionAfter,
  }).toEqual({
    message:
      'the double tap at 6 selected no text: the caret is at 11 after it',
    doubleTaps: 1,
    state: 'inconclusive',
    selectionAfter: {anchor: 11, focus: 11},
  })
})

test('a longPress step holds its grapheme through touchAndHold for the long press, once, and records it', async (context) => {
  device.keyboard = 'en-US'
  device.text = 'hello world'
  device.glyph = {...GLYPH, grapheme: 'r', glyph: {x: 82, top: 9, bottom: 32}}
  device.caretSource = CARET_SOURCE
  const holds: unknown[] = []
  device.onScreenHold = (hold) => {
    holds.push(hold)
    device.touches = {ends: 1, cancels: 0, settled: 1}
  }

  const run = await runSteps(context, [{type: 'longPress', at: 8}])

  expect({
    holds,
    keys: run.steps[0]?.keys,
    state: driverRuns.at(-1)?.state,
  }).toEqual({
    holds: [{x: 82, y: 83, duration: 1}],
    keys: ['longPress'],
    state: 'complete',
  })
})

test('a tap step past the last grapheme is refused before any touch, and the call fails as a mistake in the case', async (context) => {
  device.keyboard = 'en-US'
  device.text = 'hello world'
  device.glyph = {
    refused: "the field's text has 11 graphemes, so there is no grapheme 11",
    caseMistake: true,
  }
  device.caretSource = CARET_SOURCE
  const screenTaps: unknown[] = []
  device.onScreenTap = (point) => screenTaps.push(point)

  const error = await runSteps(context, [{type: 'tap', at: 11}]).then(
    () => new Error('the run passed'),
    (thrown: unknown) => thrown as Error,
  )

  expect({
    message: error.message.split('\n')[0],
    screenTaps,
    state: driverRuns.at(-1)?.state,
    keys: driverRuns.at(-1)?.taps?.map((step) => step.keys),
  }).toEqual({
    message:
      "the tap at 11 was refused: the field's text has 11 graphemes, so there is no grapheme 11",
    screenTaps: [],
    state: 'case-mistake',
    keys: [[]],
  })
})

test("lists the page source, screenshot and result JSON of each of a test's calls", async (context) => {
  device.keyboard = 'en-US'
  for (const letters of ['foo', 'bar']) {
    await runSteps(context, [{type: 'compose', letters, commit: 'space'}])
  }
  device.keyboard = 'ja-JP'
  device.candidate.mockReturnValue(true)
  await runSteps(context, [
    {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
  ])

  const name = slug(context.task.name)
  expect({
    artifacts: testArtifacts(context.task),
    records: failedStepRecords(driverRuns.at(-1)!),
  }).toEqual({
    artifacts: [
      // The unit project's name, which the calls on both keyboards share.
      ...[1, 2, 3].flatMap((call) =>
        ['json', 'png', 'xml'].map(
          (extension) => `unit/${name}/${call}/${name}.${extension}`,
        ),
      ),
    ],
    records: undefined,
  })
})

test('keeps the step records of a failed step for the verdict, and lists no screenshot that failed', async (context) => {
  device.saveScreenshot.mockRejectedValue(new Error('screenshot failed'))
  await expect(
    runSteps(context, [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'compose', letters: 'foo', commit: 'space'},
    ]),
  ).rejects.toThrow('did not offer the candidate')

  const run = driverRuns.at(-1)!
  const name = slug(context.task.name)
  expect({
    artifacts: testArtifacts(context.task),
    records: failedStepRecords(run)?.map(({status, keys, reason}) => ({
      status,
      keys,
      reason,
    })),
    fault: thrownFault(run),
  }).toEqual({
    artifacts: [`unit/${name}/1/${name}.json`, `unit/${name}/1/${name}.xml`],
    records: [
      {
        status: 'failed',
        keys: ['k', 'y', 'o', 'u'],
        reason:
          "Error: iOS keyboard did not offer the candidate '今日' in step 1, candidates ['きょう']",
      },
      {status: 'skipped', keys: [], reason: 'step 1 failed'},
    ],
    fault: expect.stringMatching(
      /^iOS keyboard did not offer the candidate '今日' in step 1/,
    ),
  })
})

test("records the abort reason of a test that times out before the driver's cleanup settles, also for a call waiting behind it", async (context) => {
  const controller = new AbortController()
  const reason = new Error('Test timed out in 100ms.')
  let openSession!: () => void
  const session = device.remote.getMockImplementation()
  device.remote.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        openSession = () => resolve(session!())
      }),
  )
  device.keyboard = 'en-US'
  const options = {
    steps: [
      {type: 'compose' as const, letters: 'foo', commit: 'space' as const},
    ],
  }
  const timedOut = {...context, signal: controller.signal}
  const earlier = driverRuns.length
  const first = runSteps(timedOut, options.steps)
  first.catch(() => {})
  await vi.waitFor(() => expect(openSession).toBeTypeOf('function'))
  const queued = runSteps(timedOut, options.steps)
  queued.catch(() => {})
  await vi.waitFor(() => expect(driverRuns.length).toEqual(earlier + 2))
  const [firstRun, queuedRun] = driverRuns.slice(earlier)

  controller.abort(reason)

  // Both calls are still pending: the first waits on its session, the second behind the first.
  expect([thrownFault(firstRun!), thrownFault(queuedRun!)]).toEqual([
    'Test timed out in 100ms.',
    'Test timed out in 100ms.',
  ])
  openSession()
  await expect(first).rejects.toBe(reason)
  await expect(queued).rejects.toBe(reason)
  expect([firstRun!.state, queuedRun!.state]).toEqual(['aborted', 'aborted'])
})

test('a page step awaits the action with its args in Safari and records its boundary', async (context) => {
  device.keyboard = 'en-US'
  const calls: unknown[] = []
  pageActions({
    load: async (args) => {
      calls.push(args)
      await new Promise((resolve) => setTimeout(resolve, 0))
      device.text = String(args)
      device.events.push({type: 'load'})
    },
    reset: () => {
      calls.push('reset')
    },
  })
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [
      {type: 'page', name: 'load', args: 'foo'},
      {type: 'compose', letters: 'bar', commit: 'space'},
      {type: 'page', name: 'reset'},
    ],
    out: device.out,
  })
  expect(calls).toEqual(['foo', 'reset'])
  expect(device.taps).toEqual(['b', 'a', 'r', 'space'])
  expect(run.steps).toEqual([
    {
      type: 'page',
      status: 'done',
      textAfter: 'foo',
      selectionAfter: {anchor: 3, focus: 3},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [{type: 'load'}],
      keys: [],
    },
    {
      type: 'compose',
      status: 'done',
      textAfter: 'foobarspace',
      selectionAfter: {anchor: 11, focus: 11},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [
        {type: 'input'},
        {type: 'input'},
        {type: 'input'},
        {type: 'input'},
      ],
      keys: ['b', 'a', 'r', 'space'],
    },
    {
      type: 'page',
      status: 'done',
      textAfter: 'foobarspace',
      selectionAfter: {anchor: 11, focus: 11},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [],
      keys: [],
    },
  ])
})

test('an unknown page action ends the call as a page exception and skips the later steps', async (context) => {
  device.keyboard = 'en-US'
  pageActions({})
  const error = await runSteps(context, [
    {type: 'page', name: 'missing', args: {offset: 1}},
    {type: 'compose', letters: 'foo', commit: 'space'},
  ]).catch((thrown: Error) => thrown)

  expect({
    isPageException: (error as Error).cause instanceof PageExceptionError,
    message: (error as Error).message,
    run: driverRuns.at(-1),
    taps: device.taps,
  }).toEqual({
    isPageException: true,
    message: [
      'Uncaught in `window.__thumbjar.action("missing", {"offset":1})`: Error: Unknown page action: missing',
      'action@http://localhost:8765/editor.html:1:1',
      'Steps:',
      '  1. page: failed (PageExceptionError: Uncaught in `window.__thumbjar.action("missing", {"offset":1})`: Error: Unknown page action: missing',
      "action@http://localhost:8765/editor.html:1:1), textAfter '', keys none",
      '  2. compose: skipped (step 1 failed), textAfter None, keys none',
    ].join('\n'),
    run: {
      test: context.task.name,
      fails: false,
      state: 'page-exception',
      taps: [{keys: [], events: []}],
      pageException:
        'Uncaught in `window.__thumbjar.action("missing", {"offset":1})`: Error: Unknown page action: missing\naction@http://localhost:8765/editor.html:1:1',
    },
    taps: [],
  })
})

test('a page action that throws fails its step with the page exception, its stack included', async (context) => {
  device.keyboard = 'en-US'
  pageActions({
    select: () => {
      throw safariError(new TypeError('no such offset'), 'select')
    },
  })
  const error = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'page', name: 'select'}],
    out: device.out,
  }).catch((thrown: Error) => thrown)
  const description =
    'Uncaught in `window.__thumbjar.action("select", null)`: TypeError: no such offset\nselect@http://localhost:8765/editor.html:1:1'
  expect({
    cause: (error as Error).cause,
    message: (error as Error).message.split('\nSteps:')[0],
  }).toEqual({
    cause: new PageExceptionError(description),
    message: description,
  })
})

test('keeps a stack that already starts with the error, and describes a thrown non-Error by its string', async (context) => {
  device.keyboard = 'en-US'
  pageActions({
    node: () => {
      const error = new RangeError('too far')
      error.stack = 'RangeError: too far\n    at node (editor.js:2:3)'
      throw error
    },
    value: () => {
      throw {toString: () => 'not an error', stack: 'ignored'}
    },
    hostile: () => {
      throw {
        toString: () => {
          throw new Error('no string')
        },
      }
    },
  })
  const messages: unknown[] = []
  for (const name of ['node', 'value', 'hostile']) {
    messages.push(
      await runOnSimulator(context, {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'en-US',
        steps: [{type: 'page', name}],
        out: device.out,
      }).catch((thrown: Error) => (thrown.cause as Error).message),
    )
  }
  expect(messages).toEqual([
    'Uncaught in `window.__thumbjar.action("node", null)`: RangeError: too far\n    at node (editor.js:2:3)',
    'Uncaught in `window.__thumbjar.action("value", null)`: not an error',
    'Uncaught in `window.__thumbjar.action("hostile", null)`: no description',
  ])
})

test('a page action that throws synchronously fails its step with the page exception', async (context) => {
  device.keyboard = 'en-US'
  bridge().action = () => {
    throw safariError(new TypeError('not ready'), 'action')
  }
  const error = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'page', name: 'load'}],
    out: device.out,
  }).catch((thrown: Error) => thrown)
  expect((error as Error).cause).toEqual(
    new PageExceptionError(
      'Uncaught in `window.__thumbjar.action("load", null)`: TypeError: not ready\naction@http://localhost:8765/editor.html:1:1',
    ),
  )
})

test('a page action whose outcome the page lost fails its step as navigation, as no page exception', async (context) => {
  device.keyboard = 'en-US'
  pageActions({
    navigate: async () => {
      // A new document holds none of the old one's globals.
      delete device.window.__thumbjarAction
      await new Promise<void>(() => {})
    },
  })
  const error = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'page', name: 'navigate'}],
    out: device.out,
  }).catch((thrown: Error) => thrown)
  expect({
    isPageException: (error as Error).cause instanceof PageExceptionError,
    message: (error as Error).message.split('\n')[0],
  }).toEqual({
    isPageException: false,
    message:
      "page action 'navigate' lost its outcome: the page navigated while it ran",
  })
})

test('an earlier action that settles late does not settle a later page step', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  let settleOld!: () => void
  pageActions({
    old: () =>
      new Promise<void>((resolve) => {
        settleOld = resolve
      }),
    new: async () => {
      await new Promise((resolve) => setTimeout(resolve, 500))
      throw safariError(new Error('new failed'), 'new')
    },
  })
  const options = {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US' as const,
    out: device.out,
  }
  // The earlier call stops waiting on its action at the deadline, and the action keeps running in the page.
  const earlier = runOnSimulator(context, {
    ...options,
    steps: [{type: 'page', name: 'old'}],
  }).catch((thrown: Error) => thrown.message.split('\n')[0])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await earlier).toEqual(
    "page action 'old' did not settle within 10 seconds",
  )
  device.onOutcomePoll = () => settleOld()
  const later = runOnSimulator(context, {
    ...options,
    steps: [{type: 'page', name: 'new'}],
  }).catch((thrown: Error) => (thrown.cause as Error).message)
  await vi.advanceTimersByTimeAsync(1000)
  // Settled by the earlier action, the later step would have passed and polled no more.
  expect({message: await later, polls: device.outcomePolls.length}).toEqual({
    message: expect.stringMatching(
      /^Uncaught in `window\.__thumbjar\.action\("new", null\)`: Error: new failed/,
    ),
    polls: 101 + 6,
  })
})

test('a page action that never settles fails its step naming the action after 10 seconds of polls 100 ms apart, as no page exception', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  pageActions({hang: () => new Promise<void>(() => {})})
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'page', name: 'hang'}],
    out: device.out,
  }).then(
    () => {
      throw new Error('the page step passed')
    },
    (thrown: Error) => ({error: thrown, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const {error, at} = await ended
  const first = device.outcomePolls[0]!
  expect({
    isPageException: error.cause instanceof PageExceptionError,
    message: error.message.split('\n')[0],
    polls: device.outcomePolls.length,
    gaps: [
      ...new Set(
        device.outcomePolls
          .slice(1)
          .map((at, index) => at - device.outcomePolls[index]!),
      ),
    ],
    endedAfter: at - first,
  }).toEqual({
    isPageException: false,
    message: "page action 'hang' did not settle within 10 seconds",
    polls: 101,
    gaps: [100],
    endedAfter: 10_000,
  })
})

test('aborting a page step stops its polls at once with the abort reason', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  pageActions({hang: () => new Promise<void>(() => {})})
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  device.onOutcomePoll = () => {
    if (device.outcomePolls.length === 1) {
      setTimeout(() => controller.abort(reason), 250)
    }
  }
  const ended = runOnSimulator(
    {...context, signal: controller.signal},
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [{type: 'page', name: 'hang'}],
      out: device.out,
    },
  ).then(
    () => {
      throw new Error('the page step passed')
    },
    (thrown: Error) => ({error: thrown, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const {error, at} = await ended
  expect({
    cause: error.cause,
    polls: device.outcomePolls.length,
    endedAfter: at - device.outcomePolls[0]!,
  }).toEqual({cause: reason, polls: 3, endedAfter: 250})
})

test("a page exception survives an abort during the failed step's cleanup, and fails the test in its verdict", async (context) => {
  device.keyboard = 'en-US'
  pageActions({})
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  let releaseCleanup!: () => void
  device.deleteSession.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        releaseCleanup = resolve
      }),
  )
  const ended = runSteps({...context, signal: controller.signal}, [
    {type: 'page', name: 'missing'},
  ]).catch((thrown: Error) => thrown)
  await vi.waitFor(() => expect(releaseCleanup).toBeTypeOf('function'))
  controller.abort(reason)
  releaseCleanup()
  const error = (await ended) as Error

  const run = driverRuns.at(-1)!
  const pageException =
    'Uncaught in `window.__thumbjar.action("missing", null)`: ' +
    'Error: Unknown page action: missing\naction@http://localhost:8765/editor.html:1:1'
  const outcome = testOutcome({passed: false, fails: false, state: run.state})
  expect({
    cause: error.cause instanceof PageExceptionError,
    state: run.state,
    pageException: run.pageException,
    reason: run.reason,
    outcome,
    verdictReason: verdictTest({
      project: 'ios',
      platform: 'ios',
      file: 'editor.test.ts',
      name: run.test,
      outcome,
      errorMessage: error.message,
      call: {
        ...run,
        ...(thrownFault(run) === undefined ? {} : {fault: thrownFault(run)!}),
      },
      artifacts: [],
    }).reason,
    summary: summaryLines(
      'editor.test.ts',
      [{name: run.test, outcome, pageException: run.pageException}],
      [{name: run.test}],
    )
      .split('\n')
      .find((line) => line.startsWith('| 1 |')),
  }).toEqual({
    cause: true,
    state: 'page-exception',
    pageException,
    reason: undefined,
    outcome: 'failed',
    verdictReason: pageException,
    summary: `| 1 | ${run.test} | failed |  | Uncaught in 'window.__thumbjar.action("missing", null)': Error: Unknown page action: missing |`,
  })
})

test('an abort before the page step fails still ends the call aborted', async (context) => {
  device.keyboard = 'en-US'
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  pageActions({
    fail: () => {
      controller.abort(reason)
      throw new Error('after the abort')
    },
  })
  // Before the fix, the poll kept going for the whole 10 seconds after the abort.
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  const ended = runSteps({...context, signal: controller.signal}, [
    {type: 'page', name: 'fail'},
  ]).then(
    () => 'returned',
    () => 'rejected',
  )
  await vi.advanceTimersByTimeAsync(20_000)
  expect(await ended).toEqual('rejected')
  const run = driverRuns.at(-1)!
  expect({
    state: run.state,
    aborted: run.reason?.includes('Test timed out in 5000ms.'),
    pageException: run.pageException,
  }).toEqual({state: 'aborted', aborted: true, pageException: undefined})
})

test('skips a case with the same note as Android, apart from the keyboard name', () => {
  const steps: Step[] = [
    {type: 'enter'},
    {type: 'type', text: 'kyou'},
    {type: 'type', text: '1\n2'},
  ]
  const ios = simulatorUnsupportedNote(
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'ja-JP',
      steps,
      out: device.out,
    },
    true,
  )
  expect(ios).toEqual(
    unsupportedNote(steps, 'ja-JP', true)?.replace(
      'Gboard',
      'The iOS keyboard',
    ),
  )
  expect(ios).toEqual(
    "The iOS keyboard cannot drive step 2 (type): Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`; step 3 (type): '\\n' is a control character, which no Gboard key types",
  )
})

test('names a step only the iOS keyboard cannot drive, with its own reason', () => {
  const steps: Step[] = [
    {type: 'enter'},
    {type: 'compose', letters: 'foo', commit: 'none'},
  ]
  expect({
    ios: simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'en-US',
        steps,
        out: device.out,
      },
      false,
    ),
    android: unsupportedNote(steps, 'en-US'),
  }).toEqual({
    ios: 'The iOS keyboard cannot drive step 2 (compose): iOS simulator does not support uncommitted composition',
    android: undefined,
  })
})

test('runs cases with page steps on the simulator', () => {
  expect(
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'en-US',
        steps: [
          {type: 'page', name: 'load', args: 'foo'},
          {type: 'compose', letters: 'foo', commit: 'space'},
        ],
        out: device.out,
      },
      false,
    ),
  ).toEqual(undefined)
})

test('drives a tapCaret step on both keyboards, and still skips an uncommitted word before one', () => {
  const note = (keyboard: string, steps: Step[]) =>
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard,
        steps,
        out: device.out,
      },
      false,
    )

  expect({
    en: note('en-US', [
      {type: 'page', name: 'load', args: 'x'},
      {type: 'tapCaret'},
    ]),
    ja: note('ja-JP', [{type: 'tapCaret'}]),
    open: note('en-US', [
      {type: 'compose', letters: 'foo', commit: 'none'},
      {type: 'tapCaret'},
    ]),
  }).toEqual({
    en: undefined,
    ja: undefined,
    open: 'The iOS keyboard cannot drive step 1 (compose): iOS simulator does not support uncommitted composition',
  })
})

test('drives a tap and a long press on both keyboards', () => {
  const note = (keyboard: string) =>
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard,
        steps: [
          {type: 'page', name: 'load', args: 'hello world'},
          {type: 'tap', at: 6},
          {type: 'longPress', at: 8},
          {type: 'doubleTap', at: 8},
          {type: 'tapPage', selector: '#annotate'},
        ],
        out: device.out,
      },
      false,
    )

  expect({en: note('en-US'), ja: note('ja-JP')}).toEqual({
    en: undefined,
    ja: undefined,
  })
})

test('an enter step taps Return after an English word and records its boundary', async (context) => {
  device.keyboard = 'en-US'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [
      {type: 'compose', letters: 'foo', commit: 'space'},
      {type: 'enter'},
    ],
    out: device.out,
  })
  expect(device.taps).toEqual(['f', 'o', 'o', 'space', 'Return'])
  expect(run.steps[1]).toEqual({
    type: 'enter',
    status: 'done',
    textAfter: 'foospace\n',
    selectionAfter: {anchor: 9, focus: 9},
    focusedAfter: true,
    stateAfter: {foo: 'bar'},
    events: [
      {type: 'beforeinput', inputType: 'insertParagraph'},
      {type: 'input', inputType: 'insertParagraph'},
    ],
    keys: ['Return'],
  })
})

test('an enter step whose Return the page records no event for still succeeds after settling 1.5 seconds', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  // As in a single-line field, Return changes nothing and the page records nothing.
  device.returnEvents = []
  device.returnText = ''
  let tappedAt = 0
  device.onReturn = () => {
    tappedAt = Date.now()
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'enter'}],
    out: device.out,
  }).then((run) => ({run, at: Date.now()}))
  await vi.advanceTimersByTimeAsync(20_000)
  const {run, at} = await ended
  expect({taps: device.taps, settled: at - tappedAt}).toEqual({
    taps: ['Return'],
    settled: 1500,
  })
  expect(run.steps).toEqual([
    {
      type: 'enter',
      status: 'done',
      textAfter: '',
      selectionAfter: {anchor: 0, focus: 0},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [],
      keys: ['Return'],
    },
  ])
})

test('an enter step records a line break the page prevented, and the text stays unchanged', async (context) => {
  device.keyboard = 'en-US'
  device.returnEvents = [
    {type: 'beforeinput', inputType: 'insertLineBreak', defaultPrevented: true},
  ]
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'enter'}],
    out: device.out,
  })
  expect(
    run.steps.map(({status, textAfter, events, keys}) => ({
      status,
      textAfter,
      events,
      keys,
    })),
  ).toEqual([
    {
      status: 'done',
      textAfter: '',
      events: [
        {
          type: 'beforeinput',
          inputType: 'insertLineBreak',
          defaultPrevented: true,
        },
      ],
      keys: ['Return'],
    },
  ])
})

test('an enter step after a committed Japanese word taps Return once', async (context) => {
  device.candidate.mockReturnValue(true)
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'enter'},
    ],
    out: device.out,
  })
  expect(device.taps).toEqual(['k', 'y', 'o', 'u', '今日', 'Return'])
  expect(
    run.steps.map(({type, status, keys}) => ({type, status, keys})),
  ).toEqual([
    {type: 'compose', status: 'done', keys: ['k', 'y', 'o', 'u', '今日']},
    {type: 'enter', status: 'done', keys: ['Return']},
  ])
})

test('an enter step after a Japanese word committed by Space and Return taps Return once more', async (context) => {
  // The compose step's Return commits the conversion Space left open; the enter step's Return comes after
  // it on a committed field, where it is the line break the step asks for.
  romajiKeyboard({space: 'converts'})
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [
      {type: 'compose', letters: 'kyou', commit: 'space'},
      {type: 'enter'},
    ],
    out: device.out,
  })
  expect(device.taps).toEqual(['k', 'y', 'o', 'u', 'space', 'Return', 'Return'])
  expect(
    run.steps.map(({type, status, keys}) => ({type, status, keys})),
  ).toEqual([
    {
      type: 'compose',
      status: 'done',
      keys: ['k', 'y', 'o', 'u', 'space', 'Return'],
    },
    {type: 'enter', status: 'done', keys: ['Return']},
  ])
})

test('aborting during an enter step stops its settle at once with the abort reason, and taps nothing more', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  let tappedAt = 0
  device.onReturn = () => {
    tappedAt = Date.now()
    setTimeout(() => controller.abort(reason), 250)
  }
  const ended = runOnSimulator(
    {...context, signal: controller.signal},
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [
        {type: 'enter'},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: device.out,
    },
  ).then(
    () => {
      throw new Error('the enter step passed')
    },
    (thrown: Error) => ({error: thrown, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const {error, at} = await ended
  expect({
    cause: error.cause,
    taps: device.taps,
    endedAfter: at - tappedAt,
  }).toEqual({cause: reason, taps: ['Return'], endedAfter: 250})
})

test('aborting while the Return tap is in flight ends the enter step without waiting to settle', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  let tappedAt = 0
  device.onReturn = () => {
    tappedAt = Date.now()
    controller.abort(reason)
  }
  const ended = runOnSimulator(
    {...context, signal: controller.signal},
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [
        {type: 'enter'},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: device.out,
    },
  ).then(
    () => {
      throw new Error('the enter step passed')
    },
    (thrown: Error) => ({error: thrown, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const {error, at} = await ended
  expect({
    cause: error.cause,
    taps: device.taps,
    endedAfter: at - tappedAt,
  }).toEqual({cause: reason, taps: ['Return'], endedAfter: 0})
})

test('runs cases with enter and backspace steps on the simulator', () => {
  const note = (steps: Step[]) =>
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'ja-JP',
        steps,
        out: device.out,
      },
      false,
    )
  expect({
    enter: note([
      {type: 'compose', letters: 'kyou', commit: {candidate: '今日'}},
      {type: 'enter'},
    ]),
    backspace: note([{type: 'enter'}, {type: 'backspace'}]),
  }).toEqual({enter: undefined, backspace: undefined})
})

test('a backspace step with no times taps Delete once and records the removed character', async (context) => {
  device.keyboard = 'en-US'
  device.text = 'foo'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace'}],
    out: device.out,
  })
  expect(device.taps).toEqual(['delete'])
  expect(run.steps).toEqual([
    {
      type: 'backspace',
      status: 'done',
      textAfter: 'fo',
      selectionAfter: {anchor: 2, focus: 2},
      focusedAfter: true,
      stateAfter: {foo: 'bar'},
      events: [
        {type: 'beforeinput', inputType: 'deleteContentBackward'},
        {type: 'input', inputType: 'deleteContentBackward'},
      ],
      keys: ['delete'],
    },
  ])
})

test('a backspace step with `times` taps Delete that many times and records the deleted characters', async (context) => {
  device.keyboard = 'en-US'
  device.text = 'foobar'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace', times: 3}],
    out: device.out,
  })
  expect(device.taps).toEqual(['delete', 'delete', 'delete'])
  expect(run.steps[0]).toEqual({
    type: 'backspace',
    status: 'done',
    textAfter: 'foo',
    selectionAfter: {anchor: 3, focus: 3},
    focusedAfter: true,
    stateAfter: {foo: 'bar'},
    events: [
      {type: 'beforeinput', inputType: 'deleteContentBackward'},
      {type: 'input', inputType: 'deleteContentBackward'},
      {type: 'beforeinput', inputType: 'deleteContentBackward'},
      {type: 'input', inputType: 'deleteContentBackward'},
      {type: 'beforeinput', inputType: 'deleteContentBackward'},
      {type: 'input', inputType: 'deleteContentBackward'},
    ],
    keys: ['delete', 'delete', 'delete'],
  })
})

test('a backspace step settles once after the last tap for 1.5 seconds', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  const tappedAt: number[] = []
  device.onDelete = () => {
    tappedAt.push(Date.now())
    device.text = [...device.text].slice(0, -1).join('')
    device.events.push(...device.deleteEvents)
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'backspace', times: 2}],
    out: device.out,
  }).then((run) => ({run, at: Date.now()}))
  await vi.advanceTimersByTimeAsync(20_000)
  const {at} = await ended
  expect({
    taps: device.taps,
    gaps: tappedAt.slice(1).map((time, index) => time - tappedAt[index]!),
    settledAfterLast: at - tappedAt.at(-1)!,
  }).toEqual({
    taps: ['delete', 'delete'],
    gaps: [0],
    settledAfterLast: 1500,
  })
})

test('a backspace step on the Japanese keyboard taps the Delete key once per times', async (context) => {
  device.text = 'あ'
  const run = await runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'ja-JP',
    steps: [{type: 'backspace'}],
    out: device.out,
  })
  expect(device.taps).toEqual(['delete'])
  expect(
    run.steps.map(({type, status, keys}) => ({type, status, keys})),
  ).toEqual([{type: 'backspace', status: 'done', keys: ['delete']}])
})

test('aborting during a backspace step stops its settle at once with the abort reason, and taps nothing more', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  let tappedAt = 0
  device.onDelete = () => {
    tappedAt = Date.now()
    setTimeout(() => controller.abort(reason), 250)
  }
  const ended = runOnSimulator(
    {...context, signal: controller.signal},
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [
        {type: 'backspace'},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: device.out,
    },
  ).then(
    () => {
      throw new Error('the backspace step passed')
    },
    (thrown: Error) => ({error: thrown, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const {error, at} = await ended
  expect({
    cause: error.cause,
    taps: device.taps,
    endedAfter: at - tappedAt,
  }).toEqual({cause: reason, taps: ['delete'], endedAfter: 250})
})

test('aborting while a Delete tap is in flight ends the backspace step without tapping again or settling', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  device.text = 'foo'
  const controller = new AbortController()
  const reason = new Error('Test timed out in 5000ms.')
  let tappedAt = 0
  device.onDelete = () => {
    tappedAt = Date.now()
    controller.abort(reason)
  }
  const ended = runOnSimulator(
    {...context, signal: controller.signal},
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [
        {type: 'backspace', times: 3},
        {type: 'compose', letters: 'foo', commit: 'space'},
      ],
      out: device.out,
    },
  ).then(
    () => {
      throw new Error('the backspace step passed')
    },
    (thrown: Error) => ({error: thrown, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const {error, at} = await ended
  expect({
    cause: error.cause,
    taps: device.taps,
    endedAfter: at - tappedAt,
  }).toEqual({cause: reason, taps: ['delete'], endedAfter: 0})
})

/**
 * A page in jsdom whose `textarea` the real `connectJar` connects, with `actions`. Safari's scripts run in
 * the page, and Return and Delete edit the field the page has connected, firing `beforeinput` and `input`.
 * `remount` disconnects the page, which connects again, a new field, once the driver read it while it was
 * disconnected, as a page that re-renders its editor does; with `never`, it stays disconnected.
 */
async function useConnectedPage(
  actions: (
    page: ConnectedPage,
  ) => NonNullable<Parameters<typeof connectJar>[0]['actions']> = () => ({}),
  getState?: () => Json,
  recording?: {
    model: () => string
    listen?: (field: HTMLTextAreaElement) => void
  },
) {
  const dom = new JSDOM('<textarea></textarea>', {
    url: 'http://localhost:8765/editor.html',
    runScripts: 'outside-only',
  })
  const {window} = dom
  for (const global of [
    'window',
    'document',
    'InputEvent',
    'CompositionEvent',
    'HTMLTextAreaElement',
    'HTMLInputElement',
  ] as const) {
    vi.stubGlobal(global, global === 'window' ? window : window[global])
  }
  const page: ConnectedPage = {
    field: () => window.document.querySelector('textarea')!,
    connect: () => {
      const field = window.document.querySelector('textarea')!
      recording?.listen?.(field)
      page.disconnect = connectJar({
        field,
        ...(recording && {timeline: true}),
        getText: recording?.model ?? (() => field.value),
        actions: actions(page),
        ...(getState && {getState}),
      })
    },
    disconnect: () => {},
    remount: ({never = false} = {}) => {
      page.disconnect()
      const field = window.document.createElement('textarea')
      field.value = page.field().value
      window.document.body.replaceChildren(field)
      page.reconnect = !never
    },
    reconnect: false,
    disconnectedReads: 0,
    beforeScript: () => {},
    edit: (inputType, edit) => {
      const field = page.field()
      field.dispatchEvent(new window.InputEvent('beforeinput', {inputType}))
      field.value = edit(field.value)
      field.setSelectionRange(field.value.length, field.value.length)
      field.dispatchEvent(new window.InputEvent('input', {inputType}))
    },
  }
  page.connect()
  device.onReturn = () => page.edit('insertLineBreak', (text) => `${text}\n`)
  device.onDelete = () =>
    page.edit('deleteContentBackward', (text) => text.slice(0, -1))
  device.onKey = (name) =>
    page.edit('insertText', (text) => text + (name === 'space' ? ' ' : name))
  device.onTyped = (typed) => page.edit('insertText', (text) => text + typed)
  const session = await device.remote()
  device.remote.mockClear()
  device.remote.mockResolvedValue({
    ...session,
    // Polls with WebdriverIO's defaults, every 100 ms for up to 5 seconds, retrying a poll that threw.
    waitUntil: (
      predicate: () => Promise<boolean>,
      options?: {timeout?: number; interval?: number; timeoutMsg?: string},
    ) =>
      session.waitUntil(predicate, {interval: 100, timeout: 5000, ...options}),
    execute: async (script: unknown, ...args: unknown[]) => {
      if (typeof script === 'function') {
        return (script as (...args: unknown[]) => unknown)(...args)
      }
      // The keyboard's native reads go to the simulated keyboard, and what a tap types goes into the field.
      if (script === 'mobile: tap' || script === 'mobile: source') {
        return session.execute(script, ...args)
      }
      const blocked = page.beforeScript(String(script))
      if (blocked) {
        await blocked
      }
      const disconnected = !('__thumbjar' in window)
      const result = (
        window.eval(`(function () {\n${String(script)}\n})`) as (
          ...args: unknown[]
        ) => unknown
      )(...args)
      if (disconnected && String(script).includes('__thumbjar')) {
        page.disconnectedReads += 1
        if (page.reconnect) {
          page.reconnect = false
          page.connect()
        }
      }
      return result
    },
  })
  return page
}

type ConnectedPage = {
  field: () => HTMLTextAreaElement
  connect: () => void
  disconnect: () => void
  remount: (options?: {never?: boolean}) => void
  reconnect: boolean
  disconnectedReads: number
  beforeScript: (script: string) => void | Promise<unknown>
  edit: (inputType: string, edit: (text: string) => string) => void
}

/** Each event as its type and input type, or its data when it has some. */
function described(events: PageEvent[]): string[] {
  return events.map(
    (event) => `${event.type} ${String(event.data ?? event.inputType)}`,
  )
}

test('a page that re-mounts its field after an input is waited for, and its events before and after stay in order in the steps and the run', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const page = await useConnectedPage()
  device.onReturn = () => {
    page.edit('insertLineBreak', (text) => `${text}\n`)
    page.remount()
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'enter'}, {type: 'backspace'}],
    out: device.out,
  })
  await vi.advanceTimersByTimeAsync(20_000)
  const run = await ended
  expect({
    steps: run.steps.map((step) => [step.status, ...described(step.events)]),
    events: described(run.events),
    text: run.text,
    waited: page.disconnectedReads,
  }).toEqual({
    steps: [
      ['done', 'beforeinput insertLineBreak', 'input insertLineBreak'],
      [
        'done',
        'beforeinput deleteContentBackward',
        'input deleteContentBackward',
      ],
    ],
    events: [
      'beforeinput insertLineBreak',
      'input insertLineBreak',
      'beforeinput deleteContentBackward',
      'input deleteContentBackward',
    ],
    text: '',
    waited: 1,
  })
})

function timelines() {
  return readdirSync(device.out, {recursive: true})
    .filter((file) => String(file).endsWith('timeline.jsonl'))
    .map((file) =>
      readFileSync(join(device.out, String(file)), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    )
}

test('iOS keeps separate zero-step timelines for openJar and jar(context)', async (context) => {
  device.keyboard = 'en-US'
  await useConnectedPage(undefined, undefined, {model: () => ''})
  await openJar({name: context.task.name}).steps([]).run()
  await jar(context).steps([]).run()
  expect(timelines().map((rows) => rows.map((row) => row.kind))).toEqual([
    ['baseline', 'complete'],
    ['baseline', 'complete'],
  ])
})

test('iOS records an unavailable timeline baseline without repeating a throwing getter', async (context) => {
  device.keyboard = 'en-US'
  const model = vi.fn(() => {
    throw new Error('initial model unavailable')
  })
  await useConnectedPage(undefined, undefined, {model})
  await expect(
    runOnSimulator(context, {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [],
      out: device.out,
    }),
  ).rejects.toThrow('initial model unavailable')
  expect(model).toHaveBeenCalledOnce()
  const rows = timelines()[0]!
  expect(rows.map((row) => row.kind)).toEqual([
    'baseline',
    'failed',
    'complete',
  ])
  expect(rows[0].errors).toEqual(['boundary'])
  expect('model' in rows[0]).toBe(false)
})

test('iOS saves the timeline before the next action and before fault diagnostics', async (context) => {
  device.keyboard = 'ja-JP'
  const blocked = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const later = vi.fn(() => {
    throw new Error('late getter')
  })
  const toJSON = vi.fn(() => ({}))
  const state = {}
  let prefix: ReturnType<typeof timelines>[number] = []
  let input: () => void
  const fail = vi.fn(() => {
    prefix = timelines()[0] ?? []
    page.field().dispatchEvent(new CompositionEvent('compositionend'))
    Object.defineProperty(state, 'toJSON', {value: toJSON})
    throw new Error('Editor state did not settle')
  })
  const page = await useConnectedPage(
    () => ({input: () => input(), fail}),
    () => (fail.mock.calls.length ? later() : state),
    {
      model: () => (fail.mock.calls.length ? later() : ''),
      listen(field) {
        const listeners = vi.spyOn(field, 'addEventListener')
        input = () => {
          field.value = '今日'
          const listener = listeners.mock.calls.find(
            ([type]) => type === 'input',
          )![1] as EventListener
          listener({isTrusted: true} as Event)
        }
      },
    },
  )
  page.beforeScript = (script) => {
    if (fail.mock.calls.length && script.includes('const boundary')) {
      blocked.resolve()
      return release.promise
    }
  }
  const result = jar(context)
    .page('input')
    .page('fail')
    .run()
    .catch((error: Error) => error)
  await Promise.race([blocked.promise, result])
  try {
    expect(
      prefix
        .filter((row) => row.kind === 'boundary')
        .map((row) => [row.step, row.live, row.model]),
    ).toEqual([[1, '今日', '']])
    expect(
      timelines()[0]!
        .filter((row) => row.kind === 'event')
        .map((row) => [row.type, row.isTrusted, row.step]),
    ).toEqual([
      ['input', true, 1],
      ['compositionend', false, 2],
    ])
    expect(driverRuns.at(-1)?.state).toEqual('page-exception')
    expect(driverRuns.at(-1)?.pageException).toContain(
      'Editor state did not settle',
    )
    expect(later).not.toHaveBeenCalled()
    expect(toJSON).not.toHaveBeenCalled()
    expect(fail).toHaveBeenCalledOnce()
    expect(
      timelines()[0]!
        .slice(-2)
        .map((row) => row.kind),
    ).toEqual(['failed', 'complete'])
  } finally {
    release.resolve()
  }
  const fault = (await result) as Error
  expect(fault.cause).toBeInstanceOf(PageExceptionError)
  expect(fault.message).toContain('Editor state did not settle')
  expect(fail).toHaveBeenCalledOnce()
  expect(later).toHaveBeenCalledOnce()
})

test('iOS writes each call its own timeline in the call directory and registers it', async (context) => {
  device.keyboard = 'en-US'
  await useConnectedPage(undefined, undefined, {model: () => ''})
  await jar(context).steps([]).run()
  await jar(context).steps([]).run()
  const calls = driverRuns.filter((run) => run.test === context.task.name)
  const directories = calls.map((run) => callDirectory(run)!)
  expect(new Set(directories).size).toBe(2)
  for (const [index, run] of calls.entries()) {
    const stem = readdirSync(join(device.out, directories[index]!)).filter(
      (file) => file.endsWith('.timeline.jsonl'),
    )
    expect(stem).toHaveLength(1)
    expect(
      callArtifacts(run).filter((file) => file.endsWith('.timeline.jsonl')),
    ).toEqual([join(directories[index]!, stem[0]!)])
  }
  expect(new Set(timelines().map((rows) => rows[0].attempt)).size).toBe(2)
})

test('iOS keeps the timeline when only the boundary getter throws after a step', async (context) => {
  device.keyboard = 'en-US'
  let changed = false
  const error = new Error('model unavailable')
  await useConnectedPage(
    () => ({
      change: () => {
        changed = true
      },
    }),
    undefined,
    {
      model: () => {
        if (changed) {
          throw error
        }
        return ''
      },
    },
  )
  await expect(jar(context).page('change').run()).rejects.toThrow(
    'model unavailable',
  )
  const rows = timelines()[0]!
  expect(rows.map((row) => row.kind)).toEqual([
    'baseline',
    'start',
    'failed',
    'complete',
  ])
  expect([rows[2].phase, rows[2].skipped]).toEqual(['boundary', 0])
})

test('iOS tells a baseline that could not be read from a failure of the final read at step zero', async (context) => {
  device.keyboard = 'ja-JP'
  const page = await useConnectedPage(undefined, undefined, {
    model: () => '',
  })
  const field = page.field()
  const dom = field.ownerDocument.defaultView!
  vi.stubGlobal('KeyboardEvent', dom.KeyboardEvent)
  field.value = '今日'
  field.dispatchEvent(
    new dom.CompositionEvent('compositionend', {data: '今日'}),
  )
  page.beforeScript = (script) => {
    if (script.startsWith('return window.__thumbjar === undefined')) {
      field.dispatchEvent(new dom.KeyboardEvent('keydown', {key: 'a'}))
      field.dispatchEvent(
        new dom.CompositionEvent('compositionend', {data: ''}),
      )
    }
  }
  await expect(jar(context).steps([]).run()).rejects.toThrow(
    "thumbjar can't attribute that end",
  )
  const rows = timelines()[0]!
  expect(
    rows.map((row) => row.kind).filter((kind) => kind !== 'event'),
  ).toEqual(['baseline', 'failed', 'complete'])
  expect(rows.filter((row) => row.kind === 'baseline')).toHaveLength(1)
  expect(rows[0].errors).toBeUndefined()
})

test('a page that re-mounts its field inside a page action keeps the events of both fields in the step and the run', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  await useConnectedPage((page) => ({
    remount: async () => {
      page
        .field()
        .dispatchEvent(
          new InputEvent('input', {inputType: 'insertText', data: 'old'}),
        )
      page.remount({never: true})
      await Promise.resolve()
      page.connect()
      page
        .field()
        .dispatchEvent(
          new InputEvent('input', {inputType: 'insertText', data: 'new'}),
        )
    },
  }))
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'enter'}, {type: 'page', name: 'remount'}, {type: 'enter'}],
    out: device.out,
  })
  await vi.advanceTimersByTimeAsync(20_000)
  const run = await ended
  expect({
    steps: run.steps.map((step) => described(step.events)),
    events: described(run.events),
  }).toEqual({
    steps: [
      ['beforeinput insertLineBreak', 'input insertLineBreak'],
      ['input old', 'input new'],
      ['beforeinput insertLineBreak', 'input insertLineBreak'],
    ],
    events: [
      'beforeinput insertLineBreak',
      'input insertLineBreak',
      'input old',
      'input new',
      'beforeinput insertLineBreak',
      'input insertLineBreak',
    ],
  })
})

test('a page step that starts while the page is between disconnect and connect waits for the page to connect again', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const loads: unknown[] = []
  const page = await useConnectedPage(() => ({
    load: (args) => {
      loads.push(args)
    },
  }))
  page.beforeScript = (script) => {
    if (script.includes('.action(arguments[0]')) {
      page.beforeScript = () => {}
      page.remount()
    }
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'page', name: 'load', args: 'foo'}],
    out: device.out,
  })
  await vi.advanceTimersByTimeAsync(20_000)
  const run = await ended
  expect({
    loads,
    status: run.steps.map((step) => step.status),
    waited: page.disconnectedReads,
  }).toEqual({loads: ['foo'], status: ['done'], waited: 1})
})

test('a page that disconnects in a step and never connects again fails within 20 seconds, naming `connectJar`', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const page = await useConnectedPage()
  let unmountedAt = 0
  device.onReturn = () => {
    page.edit('insertLineBreak', (text) => `${text}\n`)
    page.remount({never: true})
    unmountedAt = Date.now()
  }
  const ended = runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'enter'}],
    out: device.out,
  }).then(
    () => {
      throw new Error('the step passed')
    },
    (error: Error) => ({error, at: Date.now()}),
  )
  await vi.advanceTimersByTimeAsync(30_000)
  const {error, at} = await ended
  expect({
    message: error.message.split('\n')[0],
    isPageException: error.cause instanceof PageExceptionError,
    withinBound: at - unmountedAt <= 1500 + 20_000,
  }).toEqual({
    message:
      "the page never called `connectJar` from 'thumbjar/page', so the jar has no field to type into",
    isPageException: false,
    withinBound: true,
  })
})

/** Run one English `foo` compose step committed with Space on `page`, noting when it ended. */
function composeFoo(context: Parameters<typeof runOnSimulator>[0]) {
  return runOnSimulator(context, {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'compose', letters: 'foo', commit: 'space'}],
    out: device.out,
  }).then(
    (run) => ({run, error: undefined, at: Date.now()}),
    (error: Error) => ({run: undefined, error, at: Date.now()}),
  )
}

test('an exception the page throws while a compose step waits for its input fails the step at once', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  let throwing = false
  const page = await useConnectedPage(undefined, () => {
    if (throwing) {
      throw new Error('getState failed')
    }
    return null
  })
  let committedAt = 0
  device.onKey = (name) => {
    page.edit('insertText', (text) => text + name)
    if (name === 'space') {
      throwing = true
      committedAt = Date.now()
    }
  }
  const ended = composeFoo(context)
  await vi.advanceTimersByTimeAsync(30_000)
  const {error, at} = await ended
  expect({
    message: error?.message.split('\n')[0],
    elapsed: at - committedAt,
  }).toEqual({message: 'getState failed', elapsed: 0})
})

test('a page that disconnects while a compose step waits for its input and never connects again fails within 20 seconds, naming `connectJar`', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const page = await useConnectedPage()
  let unmountedAt = 0
  device.onKey = (name) => {
    if (name === 'space') {
      page.remount({never: true})
      unmountedAt = Date.now()
      return
    }
    page.edit('insertText', (text) => text + name)
  }
  const ended = composeFoo(context)
  await vi.advanceTimersByTimeAsync(60_000)
  const {error, at} = await ended
  expect({
    message: error?.message.split('\n')[0],
    withinBound: at - unmountedAt <= 20_000 + 500,
  }).toEqual({
    message:
      "the page never called `connectJar` from 'thumbjar/page', so the jar has no field to type into",
    withinBound: true,
  })
})

test('a page that re-mounts its field as a compose step commits is waited for, and the step keeps its input', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const page = await useConnectedPage()
  device.onKey = (name) => {
    page.edit('insertText', (text) => text + (name === 'space' ? ' ' : name))
    if (name === 'space') {
      page.remount()
    }
  }
  const ended = composeFoo(context)
  await vi.advanceTimersByTimeAsync(30_000)
  const {run, error} = await ended
  expect({
    error,
    text: run?.text,
    steps: run?.steps.map((step) => [step.status, step.events.length]),
    waited: page.disconnectedReads,
  }).toEqual({
    error: undefined,
    text: 'foo ',
    steps: [['done', 8]],
    waited: 1,
  })
})

test('a page that re-mounts its field while the last read before the deadline is in flight is waited for, and the step keeps its input', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const page = await useConnectedPage()
  const connect = page.connect
  let spaceAt: number | undefined
  page.connect = () => {
    connect()
    if (spaceAt !== undefined) {
      page.edit('insertText', (text) => `${text} `)
    }
  }
  device.onKey = (name) => {
    if (name !== 'space') {
      page.edit('insertText', (text) => text + name)
      return
    }
    spaceAt = Date.now()
    setTimeout(() => page.remount(), 4950)
  }
  const session = await device.remote()
  device.remote.mockResolvedValue({
    ...session,
    // The read that starts just before the deadline answers 200 ms later, after the page re-mounted.
    execute: async (script: unknown, ...args: unknown[]) => {
      const started = Date.now()
      const result = await session.execute(script, ...args)
      if (
        spaceAt !== undefined &&
        started - spaceAt >= 4850 &&
        started - spaceAt < 4950
      ) {
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      return result
    },
  })
  const ended = composeFoo(context)
  await vi.advanceTimersByTimeAsync(30_000)
  const {run, error} = await ended
  expect({error: error?.message.split('\n')[0], text: run?.text}).toEqual({
    error: undefined,
    text: 'foo ',
  })
})

test('a type step taps the keys the map routes to each character, returns to the letters and adds no commit', async (context) => {
  device.keyboard = 'en-US'
  const keyMap = await walkedMap('english-letters', 'en-US', 'english')
  const run = await runOnSimulator(
    context,
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [{type: 'type', text: 'A&€'}],
      out: device.out,
    },
    undefined,
    undefined,
    keyMap,
  )
  expect(run.text).toEqual('A&€')
  // Each key by its label, as on Android: `more` reads `numbers` and then `letters`, Shift `symbols`.
  expect(run.steps[0]!.keys).toEqual([
    'shift',
    'A',
    'numbers',
    'ampersand',
    'symbols',
    '€',
    'letters',
  ])
  expect(device.taps).toEqual([])
  expect(device.keys!.state.page).toEqual('english-letters')
})

test.for([
  ['a', ['shift', 'a']],
  ['A', ['A']],
  [',', [',']],
  ['Hi. Ok', ['H', 'i', '.', ' ', 'O', 'k']],
  ['Hi. ok', ['H', 'i', '.', ' ', 'shift', 'o', 'k']],
  ['a!', ['shift', 'a', 'shift', '!']],
] as const)(
  'types %j from iPad auto-capitals',
  async ([text, taps], context) => {
    device.keyboard = 'en-US'
    device.start = 'ipad-auto'
    device.keyMap = await walkedMap('ipad-auto', 'en-US', 'english')
    const run = await runSteps(context, [{type: 'type', text}])
    expect(run.text).toBe(text)
    expect(device.keys!.state.taps).toEqual(taps)
    expect(device.keys!.state.page).toBe('ipad-letters')
  },
)

test('runs type steps when the key map is provided, and skips them without one', () => {
  const options = {
    url: 'http://localhost:8765/editor.html',
    keyboard: 'en-US',
    steps: [{type: 'type', text: 'Hello, World!'}] satisfies Step[],
    out: device.out,
  }
  expect(simulatorUnsupportedNote(options, true)).toEqual(undefined)
  expect(simulatorUnsupportedNote(options, false)).toEqual(
    'The iOS keyboard cannot drive step 1 (type): iOS simulator types `text` through the key map `thumbjar run` prepares, and this run has none',
  )
})

test('skips a type step with letters on Japanese, as on Android, and runs one with digits and symbols', () => {
  const note = (text: string) =>
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'ja-JP',
        steps: [{type: 'type', text}],
        out: device.out,
      },
      true,
    )
  expect({letters: note('kyou'), symbols: note('1+1=2')}).toEqual({
    letters:
      'The iOS keyboard cannot drive step 1 (type): Japanese QWERTY composes kana from romaji, so `text` drives no letter on it, pass the romaji as `letters`',
    symbols: undefined,
  })
})

test('names every character the key map has no key for, and lets a mapped one through', async () => {
  const keyMap = await walkedMap('english-letters', 'en-US', 'english')
  const note = (text: string) =>
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard: 'en-US',
        steps: [{type: 'type', text}],
        out: device.out,
      },
      true,
      keyMap,
    )
  expect({mapped: note('A&\u20ac 1'), keyless: note('a\u00e9b\u20a9')}).toEqual(
    {
      mapped: undefined,
      keyless:
        "The iOS keyboard cannot drive step 1 (type): '\u00e9' has no key on any page thumbjar can see",
    },
  )
})

test('skips the test for a character no mapped page types, naming it, before a session opens', async (context) => {
  device.keyboard = 'en-US'
  device.keyMap = await walkedMap('english-letters', 'en-US', 'english')
  // The note reaches the test through `skip`, which ends the test, so it is read here as a throw.
  const skip = vi.fn((note?: string | boolean) => {
    throw new Error(String(note))
  })
  const calls = driverRuns.length
  await expect(
    runSteps({...context, skip}, [
      {type: 'compose', letters: 'foo', commit: 'space'},
      {type: 'type', text: 'a😀'},
    ]),
  ).rejects.toThrow(
    "The iOS keyboard cannot drive step 2 (type): '😀' has no key on any page thumbjar can see",
  )
  // The steps are checked before the call is recorded, so a skipped test has no call to read.
  expect(driverRuns.length).toEqual(calls)
  expect(device.remote.mock.calls).toEqual([])
})

test('a type step whose page is between disconnect and connect when it reads the field waits for the page to connect again', async (context) => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
  device.keyboard = 'en-US'
  const keyMap = await walkedMap('english-letters', 'en-US', 'english')
  const page = await useConnectedPage()
  page.beforeScript = (script) => {
    if (script.includes('beforeinput')) {
      page.beforeScript = () => {}
      page.remount()
    }
  }
  const ended = runOnSimulator(
    context,
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [{type: 'type', text: '1'}],
      out: device.out,
    },
    undefined,
    undefined,
    keyMap,
  )
  await vi.advanceTimersByTimeAsync(20_000)
  const run = await ended
  expect({
    status: run.steps.map((step) => step.status),
    keys: run.steps[0]!.keys,
    waited: page.disconnectedReads,
  }).toEqual({status: ['done'], keys: ['numbers', '1', 'letters'], waited: 1})
})

/** The Romaji pages read from the simulator, each trimmed to its keyboard, with uppercase reading 半角空白. */
const dumpedRomaji = {
  'romaji-letters': dumped['romaji-letters'],
  'romaji-uppercase': dumped['romaji-uppercase-halfwidth'],
  'romaji-numbers': dumped['romaji-numbers'],
  'romaji-symbols': dumped['romaji-symbols'],
}

/** Type `text` on Romaji through the map of `dumpedRomaji`, with the keyboard on `start`. */
async function typeOnRomaji(
  context: Parameters<typeof runOnSimulator>[0],
  text: string,
  start: Page,
  pages: Record<string, string>,
) {
  device.start = start
  device.options = {...device.options, extra: {...dumpedRomaji, ...pages}}
  const keyMap = await walkedMap(
    'romaji-letters',
    'ja-JP',
    'romaji',
    dumpedRomaji,
  )
  return runOnSimulator(
    context,
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'ja-JP',
      steps: [{type: 'type', text}],
      out: device.out,
    },
    undefined,
    undefined,
    keyMap,
  )
}

test('a type step on Romaji types U+0020 with the space key reading 空白', async (context) => {
  const run = await typeOnRomaji(context, ' ', 'romaji-letters', {})
  expect(run.text).toEqual(' ')
  expect(device.keys!.state.taps).toEqual(['空白'])
})

test('a type step on Romaji types U+3000 with the space key reading 全角空白', async (context) => {
  // dump5 ja-JP event 2789: the tap on 全角空白 typed U+3000.
  const run = await typeOnRomaji(context, '\u3000', 'romaji-uppercase', {
    'romaji-uppercase': dumped['romaji-uppercase-fullwidth'],
  })
  expect(run.text).toEqual('\u3000')
  expect(device.keys!.state.taps).toEqual(['全角空白'])
})

test('a type step on Romaji types U+0020 from the capitals, whose space key reads 全角空白, on the letters', async (context) => {
  const run = await typeOnRomaji(context, ' ', 'romaji-uppercase', {
    'romaji-uppercase': dumped['romaji-uppercase-fullwidth'],
  })
  expect(run.text).toEqual(' ')
  expect(device.keys!.state.taps).toEqual(['shift', '空白'])
})

test('a type step commits an open composition with Return before it taps the space key, and never taps 次候補', async (context) => {
  // While a composition is open on iOS 26.2, Return still reads 改行, space reads 次候補, and the page's
  // events report the open composition.
  const session = await device.remote()
  device.remote.mockImplementationOnce(() => {
    device.keys = simulator('romaji-letters', {extra: dumpedRomaji})
    device.keys.state.composition = {text: '', shown: 0, marked: 0}
    device.keys.state.events.push({type: 'compositionstart'})
    device.events.push({type: 'compositionstart'})
    return Promise.resolve(session)
  })
  const run = await typeOnRomaji(context, ' ', 'romaji-letters', {})
  expect(run.text).toEqual(' ')
  expect(device.keys!.state.taps).toEqual(['Return', '空白'])
})

test('a type step on English taps the space key and types exactly "a b", also after iOS renames it " "', async (context) => {
  // The map is walked while the space key reads `space`. iOS then reloads the keyboard and it reads " ", as from
  // dump5 en-US source 244 on.
  device.keyboard = 'en-US'
  const keyMap = await walkedMap('english-letters', 'en-US', 'english', {
    'english-letters': dumped['english-letters-space'],
    'english-uppercase': dumped['english-uppercase-reloaded'],
    'english-numbers': dumped['english-numbers-reloaded'],
    'english-symbols': dumped['english-symbols-reloaded'],
  })
  device.options = {
    extra: {
      'english-letters': dumped['english-letters-reloaded'],
      'english-uppercase': dumped['english-uppercase-reloaded'],
      'english-numbers': dumped['english-numbers-reloaded'],
      'english-symbols': dumped['english-symbols-reloaded'],
    },
  }
  const run = await runOnSimulator(
    context,
    {
      url: 'http://localhost:8765/editor.html',
      keyboard: 'en-US',
      steps: [{type: 'type', text: 'a b'}],
      out: device.out,
    },
    undefined,
    undefined,
    keyMap,
  )
  expect(run.text).toEqual('a b')
  expect(device.keys!.state.taps).toEqual(['a', ' ', 'b'])
})

test('runs a type step with U+0020 on every keyboard and U+3000 on one that composes', () => {
  const note = (keyboard: string, text: string) =>
    simulatorUnsupportedNote(
      {
        url: 'http://localhost:8765/editor.html',
        keyboard,
        steps: [{type: 'type', text}],
        out: device.out,
      },
      true,
    )
  expect([note('en-US', ' 1 '), note('ja-JP', ' 1\u3000')]).toEqual([
    undefined,
    undefined,
  ])
})

test('skips the test for a U+3000 on a keyboard that does not compose, before a session opens', async (context) => {
  device.keyboard = 'en-US'
  device.keyMap = await walkedMap('english-letters', 'en-US', 'english')
  const skip = vi.fn((note?: string | boolean) => {
    throw new Error(String(note))
  })
  await expect(
    runSteps({...context, skip}, [{type: 'type', text: 'a b\u3000'}]),
  ).rejects.toThrow(
    String.raw`The iOS keyboard cannot drive step 1 (type): '\u3000' has no key on any page thumbjar can see`,
  )
  expect(device.remote.mock.calls).toEqual([])
})
