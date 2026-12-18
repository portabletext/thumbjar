import {describe, expect, test} from 'vitest'
import type {CaretRead} from './caret-page.ts'
import {
  androidFrame,
  CaretCaseError,
  CaretTapError,
  caretPoint,
  iosFrame,
  tapCaret,
  type CaretBackend,
  type NativeFrame,
} from './caret.ts'
import {PageExceptionError} from './device/cdp.ts'
import type {GraphemeSelection} from './steps.ts'

type Caret = Extract<CaretRead, {caret: unknown}>

// The numbers below are what the P0 probe's devices answered (run 50302859949): an iPhone with the keyboard
// open, 402 points wide, and an Android phone at 2.625 pixels per CSS pixel.

/** The caret after `Hel` in a field at the top of an unscrolled iOS page, which the bar puts at y 62. */
const IOS_TOP: Caret = {
  selection: {text: 'Hel', anchor: 3, focus: 3},
  caret: {x: 37, top: 9, bottom: 32},
  field: {left: 8, top: 8, right: 394, bottom: 70},
  viewport: {left: 0, top: 0, right: 402, bottom: 377, scale: 1},
  devicePixelRatio: 3,
  touchEnds: 0,
}

const IOS_FRAME: NativeFrame = {
  webView: {left: 0, top: 0, right: 402, bottom: 874},
  editables: [{left: 8, top: 70, right: 394, bottom: 132}],
  webViewIsViewport: false,
}

/** The same field 1394 CSS pixels tall after the document scrolled 100 pixels, its top above the screen. */
const IOS_SCROLLED: Caret = {
  ...IOS_TOP,
  caret: {x: 164.5, top: 173, bottom: 196},
  field: {left: 8, top: -92, right: 394, bottom: 1302},
}

const IOS_SCROLLED_FRAME: NativeFrame = {
  ...IOS_FRAME,
  editables: [{left: 8, top: -30, right: 394, bottom: 1364}],
}

const ANDROID: Caret = {
  selection: {text: 'Hel', anchor: 3, focus: 3},
  caret: {x: 41.52, top: 8.76, bottom: 32.38},
  field: {left: 8, top: 8, right: 404.19, bottom: 430.67},
  viewport: {left: 0, top: 0, right: 412.19, bottom: 474.29, scale: 1},
  devicePixelRatio: 2.625,
  touchEnds: 0,
}

const ANDROID_FRAME: NativeFrame = {
  webView: {left: 0, top: 275, right: 1080, bottom: 1520},
  editables: [{left: 21, top: 296, right: 1063, bottom: 1406}],
  webViewIsViewport: true,
}

describe(caretPoint.name, () => {
  test('maps the caret from the field’s native top on iOS, below the bar, not from the web view’s top', () => {
    // The probe's trusted touch for this caret landed at client 37,21, which is screen 37,83.
    expect(caretPoint(IOS_TOP, IOS_FRAME, 1)).toEqual({point: [37, 83]})
  })

  test('after a scroll on iOS, maps the caret from the whole frame Safari reports for the field, off screen too', () => {
    // The probe mapped this one from the web view's top, to 85, and its touch landed at client 23, 62 points
    // above the caret at 184.5.
    expect(caretPoint(IOS_SCROLLED, IOS_SCROLLED_FRAME, 1)).toEqual({
      point: [165, 247],
    })
  })

  test('maps the caret in device pixels on Android', () => {
    // The probe tapped 109,329 for this caret, and its trusted touch landed on it.
    expect(caretPoint(ANDROID, ANDROID_FRAME, 2.625)).toEqual({
      point: [109, 329],
    })
  })

  test('on Android, maps the caret from an edge of the field inside the web view, which clips the field', () => {
    // A field scrolled up past the web view's top: its native box is cut at 275 and its bottom is on screen.
    const scrolled: Caret = {
      ...ANDROID,
      caret: {x: 185.31, top: 168.76, bottom: 192.38},
      field: {left: 8, top: -91.81, right: 404.19, bottom: 320},
    }
    const frame: NativeFrame = {
      ...ANDROID_FRAME,
      editables: [{left: 21, top: 275, right: 1063, bottom: 1115}],
    }

    expect(caretPoint(scrolled, frame, 2.625)).toEqual({point: [486, 749]})
  })

  test('on Android, a field with both edges off screen is mapped from the web view, which shows the page', () => {
    // The probe's case g2: the field runs past both edges of the screen, and its touch landed at 353,411.
    const long: Caret = {
      ...ANDROID,
      caret: {x: 353.24, top: 399.62, bottom: 423.24},
      field: {left: 8, top: -593.14, right: 404.19, bottom: 778.29},
    }
    const frame: NativeFrame = {
      ...ANDROID_FRAME,
      editables: [{left: 21, top: 275, right: 1063, bottom: 1520}],
    }

    expect(caretPoint(long, frame, 2.625)).toEqual({point: [927, 1355]})
  })

  test('refuses a caret outside the visual viewport, which the keyboard does not cover', () => {
    const below: Caret = {...IOS_TOP, caret: {x: 37, top: 390, bottom: 413}}
    const left: Caret = {...IOS_TOP, caret: {x: -3, top: 9, bottom: 32}}

    expect([
      caretPoint(below, IOS_FRAME, 1),
      caretPoint(left, IOS_FRAME, 1),
    ]).toEqual([
      {
        refused:
          'the caret is not visible: it is at 37,401.5 and the visual viewport is 0,0 to 402,377, in CSS pixels',
        caseMistake: true,
      },
      {
        refused:
          'the caret is not visible: it is at -3,20.5 and the visual viewport is 0,0 to 402,377, in CSS pixels',
        caseMistake: true,
      },
    ])
  })

  test('tests visibility against the visual viewport, not the layout viewport', () => {
    // The probe's case g2 on iOS: the visual viewport had scrolled 337 pixels down the layout viewport, and
    // the probe refused this caret by the layout viewport's offset although it was on screen.
    const scrolled: Caret = {
      ...IOS_TOP,
      caret: {x: 313, top: 188, bottom: 211},
      viewport: {left: 0, top: 0, right: 402, bottom: 376.98, scale: 1},
    }
    const ahead: Caret = {
      ...scrolled,
      viewport: {left: 0, top: 337, right: 402, bottom: 713.98, scale: 1},
    }

    expect({
      visible: 'point' in caretPoint(scrolled, IOS_FRAME, 1),
      ahead: caretPoint(ahead, IOS_FRAME, 1),
    }).toEqual({
      visible: true,
      ahead: {
        refused:
          'the caret is not visible: it is at 313,199.5 and the visual viewport is 0,337 to 402,714, in CSS pixels',
        caseMistake: true,
      },
    })
  })

  test('refuses a caret something else on the page covers', () => {
    expect(
      caretPoint({...IOS_TOP, coveredBy: '<div id="toolbar">'}, IOS_FRAME, 1),
    ).toEqual({
      refused: 'the caret is covered by <div id="toolbar">',
      caseMistake: true,
    })
  })

  test('on iOS, refuses when no edge of the field gives an origin, rather than guess from the web view', () => {
    // A field clipped by the hierarchy, with both CSS edges off screen, which Safari's web view top cannot place.
    const long: Caret = {
      ...IOS_TOP,
      caret: {x: 313, top: 188, bottom: 211},
      field: {left: 8, top: -821, right: 394, bottom: 573},
    }
    const frame: NativeFrame = {
      ...IOS_FRAME,
      editables: [{left: 8, top: 0, right: 394, bottom: 874}],
    }

    expect(caretPoint(long, frame, 1)).toEqual({
      refused:
        "the field's top and bottom edges are both outside the screen, so there is no origin to place the caret from",
      caseMistake: false,
    })
  })

  test('refuses when the hierarchy has no web view, or no node as wide as the field', () => {
    expect([
      caretPoint(IOS_TOP, {editables: [], webViewIsViewport: false}, 1),
      caretPoint(
        IOS_TOP,
        {
          ...IOS_FRAME,
          editables: [{left: 8, top: 70, right: 200, bottom: 132}],
        },
        1,
      ),
    ]).toEqual([
      {refused: 'the native hierarchy has no web view', caseMistake: false},
      {
        refused:
          "no native node in the web view has the field's width of 386 screen units",
        caseMistake: false,
      },
    ])
  })

  test('refuses when more than one native node has the field’s size, rather than tap the first', () => {
    // A second editor of the same size 100 points lower, listed first: mapping from it would tap y 183, in it.
    const frame: NativeFrame = {
      ...IOS_FRAME,
      editables: [
        {left: 8, top: 170, right: 394, bottom: 232},
        {left: 8, top: 70, right: 394, bottom: 132},
      ],
    }

    expect(caretPoint(IOS_TOP, frame, 1)).toEqual({
      refused:
        "2 native nodes in the web view have the field's width of 386 screen units, so the driver cannot tell which one is the field",
      caseMistake: false,
    })
  })
})

describe('native frames', () => {
  test('reads Chrome’s web view and the editable nodes inside it, and leaves out the address bar', () => {
    const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node class="android.widget.EditText" package="com.android.chrome" resource-id="com.android.chrome:id/url_bar" bounds="[210,136][670,267]" />
  <node class="android.webkit.WebView" package="com.android.chrome" bounds="[0,275][1080,1520]">
    <node class="android.view.View" package="com.android.chrome" bounds="[0,275][1080,1520]">
      <node class="android.widget.EditText" package="com.android.chrome" resource-id="ed" bounds="[21,296][1063,1406]" />
    </node>
  </node>
</hierarchy>`

    expect(androidFrame(xml)).toEqual(ANDROID_FRAME)
  })

  test('reads Safari’s web view and the text views inside it, in points', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<XCUIElementTypeApplication type="XCUIElementTypeApplication" x="0" y="0" width="402" height="874">
  <XCUIElementTypeTextField type="XCUIElementTypeTextField" x="20" y="800" width="362" height="40"/>
  <XCUIElementTypeWebView type="XCUIElementTypeWebView" x="0" y="0" width="402" height="874">
    <XCUIElementTypeTextView type="XCUIElementTypeTextView" value="Hel" x="8" y="70" width="386" height="62"/>
  </XCUIElementTypeWebView>
</XCUIElementTypeApplication>`

    expect(iosFrame(xml)).toEqual(IOS_FRAME)
  })

  test('a hierarchy without a web view has no frame to map through', () => {
    expect(
      iosFrame(
        '<XCUIElementTypeApplication x="0" y="0" width="1" height="1"/>',
      ),
    ).toEqual({
      editables: [],
      webViewIsViewport: false,
    })
  })
})

describe(tapCaret.name, () => {
  /**
   * A backend whose page answers `read`, or each of `reads` in turn, whose selection reads after the tap answer
   * `selections` in turn, and whose pauses reject with `stopped` once `budget` of them have passed, as the
   * attempt's deadline or the test's abort stops them.
   */
  function backend(
    read: CaretRead,
    {
      reads = [read],
      selections = [{anchor: 3, focus: 3}],
      touchEnds = [1],
      budget = Infinity,
      stopped = new Error('attempt timed out'),
      readsBeforeStop = Infinity,
      readError,
    }: {
      reads?: CaretRead[]
      selections?: Array<GraphemeSelection | null>
      touchEnds?: Array<number | null>
      budget?: number
      stopped?: Error
      readsBeforeStop?: number
      readError?: Error
    } = {},
  ) {
    const calls: string[] = []
    let clock = 0
    let pauses = 0
    let touchReads = 0
    const fake: CaretBackend = {
      read: () => {
        calls.push('read')
        return Promise.resolve(reads.length > 1 ? reads.shift()! : reads[0]!)
      },
      frame: () => {
        calls.push('frame')
        return Promise.resolve(IOS_FRAME)
      },
      unit: () => 1,
      markSent: () => calls.push('markSent'),
      tap: (point) => {
        calls.push(`tap ${point.join(',')}`)
        return Promise.resolve()
      },
      touchEnds: () => {
        calls.push('touchEnds')
        touchReads += 1
        if (touchReads > readsBeforeStop) {
          return Promise.reject(readError ?? stopped)
        }
        return Promise.resolve(
          touchEnds.length > 1 ? touchEnds.shift()! : touchEnds[0]!,
        )
      },
      selection: () => {
        calls.push('selection')
        return Promise.resolve(
          selections.length > 1 ? selections.shift()! : selections[0]!,
        )
      },
      pause: (milliseconds) => {
        clock += milliseconds
        pauses += 1
        return pauses > budget ? Promise.reject(stopped) : Promise.resolve()
      },
      stopped: () =>
        pauses > budget ||
        (readError === undefined && touchReads > readsBeforeStop),
      log: () => {},
    }
    const realNow = Date.now
    const start = realNow()
    return {
      calls,
      run: async () => {
        Date.now = () => start + clock
        try {
          return await tapCaret(fake)
        } catch (error) {
          return error
        } finally {
          Date.now = realNow
        }
      },
    }
  }

  test('reads the caret again after the native hierarchy, marks the input sent, taps the caret once, and ends once the page saw the touch end in the field', async () => {
    const {calls, run} = backend(IOS_TOP, {touchEnds: [0, 0, 1]})

    expect(await run()).toEqual(undefined)
    expect(calls).toEqual([
      'read',
      'frame',
      'read',
      'markSent',
      'tap 37,83',
      'touchEnds',
      'touchEnds',
      'touchEnds',
      'selection',
    ])
  })

  test.for([
    {
      name: 'text is selected',
      refused:
        'text is selected (0 to 3 in UTF-16 offsets), so there is no caret to tap',
    },
    {name: 'the field has no caret', refused: 'the field has no caret in it'},
    {
      name: 'the field is a textarea',
      refused:
        'the field is a `textarea`, and only a `contenteditable` field has a caret the page can measure',
    },
  ])(
    'refuses without touching when $name, as a mistake in the case',
    async ({refused}) => {
      const {calls, run} = backend({refused, caseMistake: true})
      const error = await run()

      expect({
        error,
        calls,
        caseMistake: error instanceof CaretCaseError,
      }).toEqual({
        error: new CaretCaseError(`the caret tap was refused: ${refused}`),
        calls: ['read'],
        caseMistake: true,
      })
    },
  )

  test('refuses a caret with no rectangle as the driver’s own limit, not a mistake in the case', async () => {
    const {run} = backend({
      refused: 'the caret has no rectangle on the page',
      caseMistake: false,
    })
    const error = await run()

    expect({error, caseMistake: error instanceof CaretCaseError}).toEqual({
      error: new CaretTapError(
        'the caret tap was refused: the caret has no rectangle on the page',
      ),
      caseMistake: false,
    })
  })

  test('refuses without touching when the caret is not visible or has no origin', async () => {
    const hidden = backend({...IOS_TOP, caret: {x: 37, top: 390, bottom: 413}})
    const noOrigin = backend({
      ...IOS_TOP,
      caret: {x: 313, top: 188, bottom: 211},
      field: {left: 8, top: -821, right: 394, bottom: 573},
    })

    const hiddenError = await hidden.run()
    const noOriginError = await noOrigin.run()

    expect({
      hidden: String(hiddenError),
      hiddenMistake: hiddenError instanceof CaretCaseError,
      hiddenCalls: hidden.calls,
      noOrigin: String(noOriginError),
      noOriginMistake: noOriginError instanceof CaretCaseError,
    }).toEqual({
      hidden:
        'CaretCaseError: the caret tap was refused: the caret is not visible: it is at 37,401.5 and the visual viewport is 0,0 to 402,377, in CSS pixels',
      hiddenMistake: true,
      hiddenCalls: ['read', 'frame'],
      noOrigin: expect.stringContaining(
        'there is no origin to place the caret from',
      ),
      noOriginMistake: false,
    })
  })

  test.for([
    {
      name: 'the caret moved',
      change: {...IOS_TOP, caret: {x: 49, top: 9, bottom: 32}},
    },
    {
      name: 'the page re-mounted its field',
      change: {
        ...IOS_TOP,
        selection: {text: 'Hel', anchor: 0, focus: 0},
        field: {left: 8, top: 40, right: 394, bottom: 102},
      },
    },
    {
      name: 'the keyboard changed the visual viewport',
      change: {
        ...IOS_TOP,
        viewport: {left: 0, top: 0, right: 402, bottom: 874, scale: 1},
      },
    },
  ])(
    'refuses without touching when $name while the driver read the native hierarchy',
    async ({change}) => {
      const {calls, run} = backend(IOS_TOP, {reads: [IOS_TOP, change]})
      const error = await run()

      expect({
        error,
        caseMistake: error instanceof CaretCaseError,
        calls,
      }).toEqual({
        error: new CaretTapError(
          'the caret tap was refused: the page changed while the driver read the native hierarchy, so the place to tap may no longer be the caret',
        ),
        caseMistake: false,
        calls: ['read', 'frame', 'read'],
      })
    },
  )

  test('refuses, as the page reads it, when the second read finds text selected', async () => {
    const refused = {
      refused:
        'text is selected (0 to 3 in UTF-16 offsets), so there is no caret to tap',
      caseMistake: true,
    }
    const {calls, run} = backend(IOS_TOP, {reads: [IOS_TOP, refused]})

    expect({error: await run(), calls}).toEqual({
      error: new CaretCaseError(
        'the caret tap was refused: text is selected (0 to 3 in UTF-16 offsets), so there is no caret to tap',
      ),
      calls: ['read', 'frame', 'read'],
    })
  })

  test('compares the selection after the tap with the one the caret was read at, in graphemes', async () => {
    // The caret after `👍🏽x`, 5 UTF-16 units in and 2 graphemes.
    const read: Caret = {
      ...IOS_TOP,
      selection: {text: '👍🏽x', anchor: 5, focus: 5},
    }
    const same = backend(read, {selections: [{anchor: 2, focus: 2}]})
    const moved = backend(read, {selections: [{anchor: 1, focus: 1}]})

    expect([await same.run(), String(await moved.run())]).toEqual([
      undefined,
      'CaretTapError: the caret tap moved the selection from 2 to 1',
    ])
  })

  test('fails when the tap moved the selection', async () => {
    const {calls, run} = backend(IOS_TOP, {selections: [{anchor: 0, focus: 0}]})

    expect({error: await run(), tapped: calls.includes('tap 37,83')}).toEqual({
      error: new CaretTapError('the caret tap moved the selection from 3 to 0'),
      tapped: true,
    })
  })

  test('fails when the tap selected text, or the selection left the field', async () => {
    const selected = backend(IOS_TOP, {selections: [{anchor: 0, focus: 3}]})
    const left = backend(IOS_TOP, {selections: [null]})

    expect([String(await selected.run()), String(await left.run())]).toEqual([
      'CaretTapError: the caret tap moved the selection from 3 to 0–3',
      'CaretTapError: the caret tap moved the selection from 3 to outside the field',
    ])
  })

  test('keeps watching for the touch end until the attempt stops it, with no deadline of its own, and then says the tap was not observed', async () => {
    const stopped = new Error('attempt timed out after 180s')
    const {calls, run} = backend(IOS_TOP, {
      touchEnds: [0],
      budget: 600,
      stopped,
    })
    const error = await run()

    expect({
      error,
      cause: error instanceof Error ? error.cause : undefined,
      caseMistake: error instanceof CaretCaseError,
      reads: calls.filter((call) => call === 'touchEnds').length,
      selectionAfter: calls.at(-1),
    }).toEqual({
      error: new CaretTapError(
        'the tap was not observed in the field: no touch ended in it before the step was stopped',
      ),
      cause: stopped,
      caseMistake: false,
      reads: 601,
      selectionAfter: 'touchEnds',
    })
  })

  test('says the tap was not observed when the attempt stops the step during its read of the page', async () => {
    const stopped = new Error('attempt timed out after 180s')
    const {run} = backend(IOS_TOP, {
      touchEnds: [0],
      readsBeforeStop: 2,
      stopped,
    })
    const error = await run()

    expect({
      error,
      cause: error instanceof Error ? error.cause : undefined,
    }).toEqual({
      error: new CaretTapError(
        'the tap was not observed in the field: no touch ended in it before the step was stopped',
      ),
      cause: stopped,
    })
  })

  test('lets an error of its read of the page through unchanged when nothing stopped the step, such as a lost device', async () => {
    const lost = new Error('adb: device offline')
    const {run} = backend(IOS_TOP, {
      touchEnds: [0],
      readsBeforeStop: 1,
      readError: lost,
    })

    expect(await run()).toBe(lost)
  })

  test('lets a page exception during its read of the page through unchanged', async () => {
    const thrown = new PageExceptionError('boom')
    const {run} = backend(IOS_TOP, {
      touchEnds: [0],
      readsBeforeStop: 1,
      stopped: thrown,
    })

    expect(await run()).toBe(thrown)
  })

  test('says the page was not connected when it stays so until the attempt stops the step', async () => {
    const {run} = backend(IOS_TOP, {touchEnds: [null], budget: 3})

    expect(String(await run())).toEqual(
      'CaretTapError: the tap was not observed in the field: the page was not connected when the step was stopped',
    )
  })
})
