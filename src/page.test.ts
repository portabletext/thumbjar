import {readFileSync} from 'node:fs'
// @vitest-environment jsdom
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'
import type {Bridge} from './bridge.ts'

// A page loads `thumbjar/page` once, so each test loads its own, with an empty event log.
let page: typeof import('./page.ts')
let connectJar: typeof import('./page.ts').connectJar
let disconnects: Array<() => void> = []

beforeEach(async () => {
  vi.resetModules()
  page = await import('./page.ts')
  connectJar = page.connectJar
})

afterEach(() => {
  vi.useRealTimers()
  for (const disconnect of disconnects) {
    disconnect()
  }
  disconnects = []
})

function connect(options: Parameters<typeof page.connectJar>[0]): () => void {
  const disconnect = connectJar(options)
  disconnects.push(disconnect)
  return disconnect
}

function jar(): Bridge {
  return (window as {__thumbjar?: Bridge}).__thumbjar!
}

describe('connectJar', () => {
  test('reads the optional state on each call', () => {
    document.body.innerHTML = '<textarea>foo</textarea>'
    const field = document.querySelector('textarea')!
    let value = 'foo'
    connect({getText: () => field.value, field, getState: () => ({value})})
    expect(jar().state()).toEqual({
      text: 'foo',
      events: [],
      state: {value: 'foo'},
    })
    value = 'bar'
    expect(jar().state()).toEqual({
      text: 'foo',
      events: [],
      state: {value: 'bar'},
    })
  })

  test('propagates an exception from the state hook', () => {
    document.body.innerHTML = '<textarea>foo</textarea>'
    const field = document.querySelector('textarea')!
    connect({
      getText: () => field.value,
      field,
      getState: () => {
        throw new Error('getState failed')
      },
    })
    expect(() => jar().state()).toThrow(new Error('getState failed'))
  })

  test('reports backward textarea selection through the bridge', () => {
    document.body.innerHTML = '<textarea>foo😀bar</textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    field.setSelectionRange(1, 5, 'backward')

    expect(jar().selection()).toEqual({
      text: 'foo😀bar',
      anchor: 5,
      focus: 1,
    })
  })

  test('reports contenteditable selection across children through the bridge', () => {
    document.body.innerHTML =
      '<div contenteditable="true"><span>foo😀</span><span>bar</span></div>'
    const field = document.querySelector('div')!
    connect({getText: () => null, field})
    window
      .getSelection()!
      .setBaseAndExtent(
        field.lastChild!.firstChild!,
        2,
        field.firstChild!.firstChild!,
        1,
      )

    expect(jar().selection()).toEqual({
      text: 'foo😀bar',
      anchor: 7,
      focus: 1,
    })
  })

  test('reports null through the bridge for selection outside the field', () => {
    document.body.innerHTML = '<div contenteditable="true">foo</div><p>bar</p>'
    const field = document.querySelector('div')!
    const outside = document.querySelector('p')!
    connect({getText: () => null, field})
    window
      .getSelection()!
      .setBaseAndExtent(outside.firstChild!, 0, outside.firstChild!, 3)

    expect(jar().selection()).toEqual(null)
  })

  test('records the value of a textarea the page names', () => {
    document.body.innerHTML =
      '<div contenteditable="true"></div><textarea></textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => field.value, field})

    field.value = 'foo'
    field.dispatchEvent(
      new InputEvent('input', {inputType: 'insertText', data: 'foo'}),
    )

    expect(jar().state()).toEqual({
      text: 'foo',
      events: [
        {
          type: 'input',
          inputType: 'insertText',
          data: 'foo',
          text: 'foo',
          selection: {anchor: 3, focus: 3},
          isComposing: false,
          cancelable: false,
        },
      ],
    })
  })

  test('records the value of a text input the page names', () => {
    document.body.innerHTML = '<input type="text" />'
    const field = document.querySelector('input')!
    connect({getText: () => field.value, field})

    field.value = 'bar'
    field.dispatchEvent(
      new InputEvent('input', {inputType: 'insertText', data: 'bar'}),
    )

    expect(jar().state()).toEqual({
      text: 'bar',
      events: [
        {
          type: 'input',
          inputType: 'insertText',
          data: 'bar',
          text: 'bar',
          selection: {anchor: 3, focus: 3},
          isComposing: false,
          cancelable: false,
        },
      ],
    })
  })

  test('records backward textarea selection', () => {
    document.body.innerHTML = '<textarea>foo</textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    field.setSelectionRange(1, 3, 'backward')
    field.dispatchEvent(
      new CompositionEvent('compositionupdate', {data: 'bar'}),
    )
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'compositionupdate',
          inputType: undefined,
          data: 'bar',
          text: 'foo',
          selection: {anchor: 3, focus: 1},
        },
      ],
    })
  })

  test('records backward contenteditable selection', () => {
    document.body.innerHTML = '<div contenteditable="true">foo</div>'
    const field = document.querySelector('div')!
    connect({getText: () => null, field})
    window
      .getSelection()!
      .setBaseAndExtent(field.firstChild!, 3, field.firstChild!, 1)
    field.dispatchEvent(
      new CompositionEvent('compositionupdate', {data: 'bar'}),
    )
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'compositionupdate',
          inputType: undefined,
          data: 'bar',
          text: 'foo',
          selection: {anchor: 3, focus: 1},
        },
      ],
    })
  })

  test('records isComposing', () => {
    document.body.innerHTML = '<textarea>foo</textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    field.setSelectionRange(1, 1)
    field.dispatchEvent(
      new InputEvent('beforeinput', {
        inputType: 'insertText',
        data: 'bar',
        isComposing: true,
      }),
    )
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'beforeinput',
          inputType: 'insertText',
          data: 'bar',
          text: 'foo',
          selection: {anchor: 1, focus: 1},
          isComposing: true,
          cancelable: false,
        },
      ],
    })
  })

  test('records cancelable', () => {
    document.body.innerHTML = '<textarea>foo</textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    field.setSelectionRange(1, 1)
    field.dispatchEvent(
      new InputEvent('beforeinput', {
        inputType: 'insertText',
        data: 'bar',
        cancelable: true,
      }),
    )
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'beforeinput',
          inputType: 'insertText',
          data: 'bar',
          text: 'foo',
          selection: {anchor: 1, focus: 1},
          isComposing: false,
          cancelable: true,
        },
      ],
    })
  })

  test('reads target ranges during dispatch', () => {
    document.body.innerHTML = '<div contenteditable="true">foo</div><p>bar</p>'
    const field = document.querySelector('div')!
    connect({getText: () => null, field})
    window.getSelection()!.removeAllRanges()
    const event = new InputEvent('beforeinput', {
      inputType: 'deleteContentBackward',
    })
    Object.defineProperty(event, 'getTargetRanges', {
      value: () => [
        new StaticRange({
          startContainer: field.firstChild!,
          startOffset: 1,
          endContainer: field.firstChild!,
          endOffset: 3,
        }),
        new StaticRange({
          startContainer: document.querySelector('p')!.firstChild!,
          startOffset: 0,
          endContainer: field.firstChild!,
          endOffset: 1,
        }),
      ],
    })
    field.dispatchEvent(event)
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'beforeinput',
          inputType: 'deleteContentBackward',
          data: null,
          text: 'foo',
          selection: null,
          isComposing: false,
          cancelable: false,
          targetRanges: [{start: 1, end: 3}, null],
        },
      ],
    })
  })
  test('reads defaultPrevented after later handlers', () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<textarea>foo</textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    field.setSelectionRange(0, 0)
    field.addEventListener('beforeinput', (event) => event.preventDefault())
    field.dispatchEvent(new InputEvent('beforeinput', {cancelable: true}))
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'beforeinput',
          inputType: '',
          data: null,
          text: 'foo',
          selection: {anchor: 0, focus: 0},
          isComposing: false,
          cancelable: true,
        },
      ],
    })
    vi.advanceTimersByTime(0)
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'beforeinput',
          inputType: '',
          data: null,
          text: 'foo',
          selection: {anchor: 0, focus: 0},
          isComposing: false,
          cancelable: true,
          defaultPrevented: true,
        },
      ],
    })
  })

  test('records null for a throwing getter and preserves the event', () => {
    document.body.innerHTML = '<textarea>foo</textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    const event = new InputEvent('input')
    Object.defineProperty(event, 'isComposing', {
      get() {
        throw new Error('foo')
      },
    })
    Object.defineProperty(event, 'getTargetRanges', {value: () => []})
    field.dispatchEvent(event)
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'input',
          inputType: '',
          data: null,
          text: 'foo',
          selection: {anchor: 0, focus: 0},
          isComposing: null,
          cancelable: false,
          targetRanges: [],
        },
      ],
    })
  })

  test('counts UTF-16 offsets across contenteditable children', () => {
    document.body.innerHTML =
      '<div contenteditable="true"><span>😀</span><span>foo</span></div>'
    const field = document.querySelector('div')!
    connect({getText: () => null, field})
    window
      .getSelection()!
      .setBaseAndExtent(
        field.lastChild!.firstChild!,
        1,
        field.firstChild!.firstChild!,
        0,
      )
    field.dispatchEvent(new CompositionEvent('compositionend', {data: 'foo'}))
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'compositionend',
          inputType: undefined,
          data: 'foo',
          text: '😀foo',
          selection: {anchor: 3, focus: 0},
        },
      ],
    })
  })

  test('records null when the selection leaves the field', () => {
    document.body.innerHTML = '<div contenteditable="true">foo</div><p>bar</p>'
    const field = document.querySelector('div')!
    connect({getText: () => null, field})
    window
      .getSelection()!
      .setBaseAndExtent(
        field.firstChild!,
        1,
        document.querySelector('p')!.firstChild!,
        2,
      )
    field.dispatchEvent(new CompositionEvent('compositionend', {data: 'foo'}))
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'compositionend',
          inputType: undefined,
          data: 'foo',
          text: 'foo',
          selection: null,
        },
      ],
    })
  })

  test('isolates throwing reads of text, selection and target ranges', () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<textarea>foo</textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    Object.defineProperty(field, 'value', {
      get() {
        throw new Error('foo')
      },
    })
    Object.defineProperty(field, 'selectionStart', {
      get() {
        throw new Error('foo')
      },
    })
    const event = new InputEvent('beforeinput')
    Object.defineProperty(event, 'getTargetRanges', {
      get() {
        throw new Error('foo')
      },
    })
    Object.defineProperty(event, 'cancelable', {
      get() {
        throw new Error('foo')
      },
    })
    Object.defineProperty(event, 'defaultPrevented', {
      get() {
        throw new Error('foo')
      },
    })
    field.dispatchEvent(event)
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'beforeinput',
          inputType: '',
          data: null,
          text: null,
          selection: null,
          isComposing: false,
          cancelable: null,
          targetRanges: null,
        },
      ],
    })
    vi.advanceTimersByTime(0)
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'beforeinput',
          inputType: '',
          data: null,
          text: null,
          selection: null,
          isComposing: false,
          cancelable: null,
          targetRanges: null,
          defaultPrevented: null,
        },
      ],
    })
  })

  test('omits targetRanges when unavailable', () => {
    document.body.innerHTML = '<textarea>foo</textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    const event = new InputEvent('input')
    Object.defineProperty(event, 'getTargetRanges', {value: undefined})
    field.dispatchEvent(event)
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {
          type: 'input',
          inputType: '',
          data: null,
          text: 'foo',
          selection: {anchor: 0, focus: 0},
          isComposing: false,
          cancelable: false,
        },
      ],
    })
  })
})

test('awaits a named page action and rejects inherited action names', async () => {
  document.body.innerHTML = '<textarea></textarea>'
  const field = document.querySelector('textarea')!
  let value = 'foo'
  connect({
    field,
    getText: () => value,
    getState: () => value,
    actions: {
      replace: async (args) => {
        await Promise.resolve()
        value = String(args)
      },
    },
  })
  await jar().action('replace', 'bar')
  expect(jar().state()).toEqual({
    text: 'bar',
    events: [],
    state: 'bar',
  })
  await expect(jar().action('toString')).rejects.toThrow(
    'Unknown page action: toString',
  )
})

test("awaits the page's own load action, which sets the starting text, with the null a step without args passes", async () => {
  document.body.innerHTML = '<textarea></textarea>'
  const field = document.querySelector('textarea')!
  const received: unknown[] = []
  connect({
    getText: () => field.value,
    field,
    actions: {
      load: async (args) => {
        received.push(args)
        await Promise.resolve()
        field.value = typeof args === 'string' ? args : ''
      },
    },
  })
  await jar().action('load', 'x7')
  expect(jar().state()).toEqual({text: 'x7', events: []})
  await jar().action('load', null)
  await jar().action('load')
  expect({received, text: field.value}).toEqual({
    received: ['x7', null, null],
    text: '',
  })
  await expect(jar().action('reset', null)).rejects.toThrow(
    'Unknown page action: reset',
  )
})

test('reports the field the page passed', () => {
  document.body.innerHTML =
    '<textarea></textarea><div contenteditable="true"></div>'
  const field = document.querySelector('div')!
  connect({field, getText: () => field.textContent})
  expect(jar().field()).toBe(field)
})

test('throws when the page connects again while connected', () => {
  document.body.innerHTML = '<textarea></textarea>'
  const field = document.querySelector('textarea')!
  connect({field, getText: () => field.value})
  expect(() => connectJar({field, getText: () => field.value})).toThrow(
    new Error('this page is already connected to the jar'),
  )
})

test('disconnect removes the bridge and every listener, and the page can connect again', () => {
  document.body.innerHTML = '<textarea></textarea>'
  const field = document.querySelector('textarea')!
  const add = vi.spyOn(field, 'addEventListener')
  const remove = vi.spyOn(field, 'removeEventListener')
  const disconnect = connectJar({field, getText: () => field.value})
  const bridge = jar()
  disconnect()
  field.dispatchEvent(new InputEvent('input', {inputType: 'insertText'}))

  expect({
    bridge: '__thumbjar' in window,
    added: add.mock.calls.length,
    removed: remove.mock.calls,
    events: bridge.state().events,
  }).toEqual({
    bridge: false,
    added: 6,
    removed: add.mock.calls.map(([type, listener]) => [
      type,
      listener,
      ...(type === 'pointerup' ? [{capture: true}] : []),
    ]),
    events: [],
  })
  connect({field, getText: () => field.value})
  expect(jar().state()).toEqual({text: '', events: []})
})

test('events recorded before a disconnect stay in the log after the page connects again, in order', () => {
  document.body.innerHTML = '<textarea id="old"></textarea>'
  const old = document.querySelector('textarea')!
  const disconnect = connectJar({field: old, getText: () => old.value})
  old.value = 'a'
  old.dispatchEvent(
    new InputEvent('input', {inputType: 'insertText', data: 'a'}),
  )
  disconnect()
  document.body.innerHTML = '<textarea id="new">a</textarea>'
  const field = document.querySelector('textarea')!
  connect({field, getText: () => field.value})
  field.value = 'ab'
  field.dispatchEvent(
    new InputEvent('input', {inputType: 'insertText', data: 'b'}),
  )

  expect(
    jar()
      .state()
      .events.map((event) => (event as {data: unknown}).data),
  ).toEqual(['a', 'b'])
})

test('a remount inside a page action keeps the events the action caused on both fields', async () => {
  document.body.innerHTML = '<textarea></textarea>'
  let field = document.querySelector('textarea')!
  let disconnect: () => void
  const options = (): Parameters<typeof page.connectJar>[0] => ({
    field,
    getText: () => field.value,
    actions: {
      remount: async () => {
        field.dispatchEvent(
          new InputEvent('input', {inputType: 'insertText', data: 'old'}),
        )
        disconnect()
        await Promise.resolve()
        field = document.createElement('textarea')
        document.body.replaceChildren(field)
        disconnect = connectJar(options())
        disconnects.push(disconnect)
        field.dispatchEvent(
          new InputEvent('input', {inputType: 'insertText', data: 'new'}),
        )
      },
    },
  })
  disconnect = connectJar(options())
  await jar().action('remount', null)

  expect(
    jar()
      .state()
      .events.map((event) => (event as {data: unknown}).data),
  ).toEqual(['old', 'new'])
})

/**
 * The listener `connectJar` adds on `field` for the ends of touches, and a call of it with an event that has
 * only what it reads. A real touch's events are trusted, which no event a test dispatches is, so the test
 * calls the listener itself.
 */
function touchEndListener(field: HTMLElement, connectField: () => void) {
  const add = vi.spyOn(field, 'addEventListener')
  connectField()
  const listener = add.mock.calls.find(([type]) => type === 'pointerup')?.[1]
  add.mockRestore()
  return (event: {
    type: 'pointerup' | 'touchend'
    timeStamp: number
    target?: EventTarget
    isTrusted?: boolean
    pointerType?: string
  }) =>
    (listener as (event: Event) => void)({
      isTrusted: true,
      target: field,
      pointerType: 'touch',
      ...event,
    } as unknown as Event)
}

describe('touchEnds', () => {
  test('counts each trusted touch that ends in the field once, by its pointerup, and logs no event', () => {
    document.body.innerHTML = '<div contenteditable="true"><b>x</b></div>'
    const field = document.querySelector('div')!
    const end = touchEndListener(field, () =>
      connect({field, getText: () => field.textContent}),
    )
    const before = jar().touchEnds()
    end({type: 'pointerup', timeStamp: 1000, target: field.querySelector('b')!})
    end({type: 'pointerup', timeStamp: 1300})

    expect({
      counted: jar().touchEnds() - before,
      events: jar().state().events,
    }).toEqual({counted: 2, events: []})
  })

  test('counts two touches as two however close together they end', () => {
    document.body.innerHTML = '<div contenteditable="true"></div>'
    const field = document.querySelector('div')!
    const end = touchEndListener(field, () =>
      connect({field, getText: () => null}),
    )
    const before = jar().touchEnds()
    end({type: 'pointerup', timeStamp: 1000})
    end({type: 'pointerup', timeStamp: 1010})

    expect(jar().touchEnds() - before).toEqual(2)
  })

  test('counts a touch by its pointerup alone, so its late touchend, after the count was read, adds nothing', () => {
    document.body.innerHTML = '<div contenteditable="true"></div>'
    const field = document.querySelector('div')!
    const add = vi.spyOn(field, 'addEventListener')
    connect({field, getText: () => null})
    const added = [...add.mock.calls]
    add.mockRestore()
    const listeners = (type: string) =>
      added
        .filter(([each]) => each === type)
        .map(([, listener]) => listener as (event: Event) => void)
    const trusted = (type: string, timeStamp: number) =>
      ({
        isTrusted: true,
        target: field,
        pointerType: 'touch',
        type,
        timeStamp,
      }) as unknown as Event
    const before = jar().touchEnds()
    for (const listener of listeners('pointerup')) {
      listener(trusted('pointerup', 1000))
    }
    const counted = jar().touchEnds() - before
    // The same touch's touchend, 200 ms later, after the driver read the count.
    for (const listener of listeners('touchend')) {
      listener(trusted('touchend', 1200))
    }

    expect({counted, after: jar().touchEnds() - before}).toEqual({
      counted: 1,
      after: 1,
    })
  })

  test('does not count an untrusted touch, a mouse, or a touch that ends outside the field', () => {
    document.body.innerHTML =
      '<div contenteditable="true"></div><button>b</button>'
    const field = document.querySelector('div')!
    const end = touchEndListener(field, () =>
      connect({field, getText: () => field.textContent}),
    )
    const before = jar().touchEnds()
    end({type: 'pointerup', timeStamp: 1000, isTrusted: false})
    end({type: 'pointerup', timeStamp: 2000, pointerType: 'mouse'})
    end({
      type: 'pointerup',
      timeStamp: 3000,
      target: document.querySelector('button')!,
    })
    // A dispatched event is untrusted, so it reaches the real listener and is not counted either.
    field.dispatchEvent(new Event('pointerup', {bubbles: true}))

    expect(jar().touchEnds() - before).toEqual(0)
  })

  test('keeps the count across a disconnect, for the field the page connects next', () => {
    document.body.innerHTML = '<div contenteditable="true"></div>'
    const old = document.querySelector('div')!
    let disconnect = () => {}
    const endOld = touchEndListener(old, () => {
      disconnect = connectJar({field: old, getText: () => null})
    })
    const before = jar().touchEnds()
    endOld({type: 'pointerup', timeStamp: 1000})
    disconnect()
    document.body.innerHTML = '<div contenteditable="true"></div>'
    const field = document.querySelector('div')!
    const end = touchEndListener(field, () =>
      connect({field, getText: () => null}),
    )
    end({type: 'pointerup', timeStamp: 3000})

    expect(jar().touchEnds() - before).toEqual(2)
  })
})

describe('readCaret', () => {
  /** What `readCaret` answers in this document, as the drivers evaluate it: its source text. */
  async function readCaretHere() {
    const {readCaret} = await import('./caret-page.ts')
    // oxlint-disable-next-line typescript/no-implied-eval -- the drivers send it to the page as source the same way
    return new Function(`return (${readCaret.toString()})()`)() as ReturnType<
      typeof readCaret
    >
  }

  test('answers null while the page is not connected', async () => {
    expect(await readCaretHere()).toEqual(null)
  })

  test.for([
    {
      name: 'a textarea',
      html: '<textarea>x</textarea>',
      article: 'a `textarea`',
    },
    {name: 'an input', html: '<input value="x">', article: 'an `input`'},
  ])(
    'refuses $name, whose caret the page cannot measure',
    async ({html, article}) => {
      document.body.innerHTML = html
      const field = document.body.firstElementChild as HTMLElement
      connect({field, getText: () => null})
      ;(field as HTMLInputElement).setSelectionRange(1, 1)

      expect(await readCaretHere()).toEqual({
        refused: `the field is ${article}, and only a \`contenteditable\` field has a caret the page can measure`,
        caseMistake: true,
      })
    },
  )

  test('refuses a field with no caret in it, and selected text', async () => {
    document.body.innerHTML =
      '<div contenteditable="true">hello</div><p>outside</p>'
    const field = document.querySelector('div')!
    connect({field, getText: () => field.textContent})
    getSelection()!.selectAllChildren(document.querySelector('p')!)
    const outside = await readCaretHere()
    getSelection()!.setBaseAndExtent(field.firstChild!, 4, field.firstChild!, 1)
    const selected = await readCaretHere()

    expect({outside, selected}).toEqual({
      outside: {refused: 'the field has no caret in it', caseMistake: true},
      selected: {
        refused:
          'text is selected (4 to 1 in UTF-16 offsets), so there is no caret to tap',
        caseMistake: true,
      },
    })
  })

  test('refuses, as a mistake in the case, a page whose `thumbjar/page` counts no touches', async () => {
    document.body.innerHTML = '<div contenteditable="true">x</div>'
    const field = document.querySelector('div')!
    connect({field, getText: () => field.textContent})
    const bridge = jar() as Partial<Bridge>
    delete bridge.touchEnds

    expect(await readCaretHere()).toEqual({
      refused:
        "the page's `thumbjar/page` is older than the driver and does not count touches, so the tap's arrival could not be seen",
      caseMistake: true,
    })
  })

  describe('a caret whose collapsed range has no rectangle', () => {
    /** A rectangle as `getBoundingClientRect` answers, for the stubs below. */
    function rect(left: number, top: number, right: number, bottom: number) {
      return {
        left,
        top,
        right,
        bottom,
        width: right - left,
        height: bottom - top,
      } as DOMRect
    }

    /**
     * Lay the document out as far as `readCaret` reads it: a collapsed range has no rectangle, as Safari's has
     * none at the edge of a text node, while a range over a character has `character`, and each element in
     * `boxes` has its box. jsdom lays nothing out and has neither `Range.getClientRects` nor
     * `elementFromPoint`.
     */
    function layOut(
      field: HTMLElement,
      boxes: Array<[Element, DOMRect]>,
      character = rect(20, 9, 31, 32),
    ) {
      Range.prototype.getClientRects = function (this: Range) {
        return (this.collapsed ? [] : [character]) as unknown as DOMRectList
      }
      document.elementFromPoint = () => field
      for (const [element, box] of [
        [field, rect(8, 8, 394, 70)] as const,
        ...boxes,
      ]) {
        element.getBoundingClientRect = () => box
      }
    }

    afterEach(() => {
      delete (Range.prototype as Partial<Range>).getClientRects
      delete (document as Partial<Document>).elementFromPoint
    })

    test.for([
      {
        name: 'after a text node, as a script leaves it with collapseToEnd',
        offset: 1,
        x: 31,
      },
      {name: 'before a text node', offset: 0, x: 8},
    ])(
      'at an element boundary $name, is the caret of the same point in that text, as Chrome has no rectangle at the boundary',
      async ({offset, x}) => {
        document.body.innerHTML = '<div contenteditable="true">x</div>'
        const field = document.querySelector('div')!
        connect({field, getText: () => field.textContent})
        layOut(field, [])
        // Chrome: a collapsed range in a text node has a zero-width rectangle; at an element boundary it has none.
        Range.prototype.getClientRects = function (this: Range) {
          if (!this.collapsed) {
            return [rect(8, 9, 31, 32)] as unknown as DOMRectList
          }
          return (this.startContainer instanceof Text
            ? [
                rect(
                  this.startOffset === 0 ? 8 : 31,
                  9,
                  this.startOffset === 0 ? 8 : 31,
                  32,
                ),
              ]
            : []) as unknown as DOMRectList
        }
        getSelection()!.collapse(field, offset)

        const read = await readCaretHere()

        expect(read !== null && 'caret' in read ? read.caret : read).toEqual({
          x,
          top: 9,
          bottom: 32,
        })
      },
    )

    test('in an empty left-to-right field, is the start of its content box', async () => {
      document.body.innerHTML =
        '<div contenteditable="true" style="direction: ltr; border: 1px solid #888; padding: 4px 0 4px 6px"><br></div>'
      const field = document.querySelector('div')!
      connect({field, getText: () => field.textContent})
      layOut(field, [])
      getSelection()!.collapse(field, 0)

      const read = await readCaretHere()

      expect(read !== null && 'caret' in read ? read.caret : read).toEqual({
        x: 15,
        top: 13,
        bottom: 65,
      })
    })

    test('on an empty right-to-left line, is the right edge of the line’s content box', async () => {
      document.body.innerHTML =
        '<div contenteditable="true"><p>שלום</p><p style="direction: rtl; padding-right: 5px"><br></p></div>'
      const field = document.querySelector('div')!
      const line = field.querySelectorAll('p')[1]!
      connect({field, getText: () => field.textContent})
      layOut(field, [[line, rect(8, 40, 394, 63)]])
      getSelection()!.collapse(line, 0)

      const read = await readCaretHere()

      expect(read !== null && 'caret' in read ? read.caret : read).toEqual({
        x: 389,
        top: 40,
        bottom: 63,
      })
    })

    test.for([
      {
        name: 'at the end of right-to-left text, whose end is on its left',
        html: '<div contenteditable="true" style="direction: rtl">שלום</div>',
        caret: (field: HTMLElement) => [field.firstChild!, 4] as const,
      },
      {
        name: 'after a character of left-to-right text',
        html: '<div contenteditable="true">hello</div>',
        caret: (field: HTMLElement) => [field.firstChild!, 5] as const,
      },
      {
        name: 'before a padded element with nested text',
        html: '<div contenteditable="true"><span style="padding-left: 10px"><b>x</b></span></div>',
        caret: (field: HTMLElement) => [field, 0] as const,
      },
      {
        name: 'on an empty centred line, whose start is not its edge',
        html: '<div contenteditable="true" style="text-align: center"><br></div>',
        caret: (field: HTMLElement) => [field, 0] as const,
      },
      {
        name: 'between text and a nested element',
        html: '<div contenteditable="true">a<span><b>x</b></span></div>',
        caret: (field: HTMLElement) => [field, 1] as const,
      },
    ])(
      'is refused $name, rather than guessed from what sits beside it',
      async ({html, caret}) => {
        document.body.innerHTML = html
        const field = document.querySelector('div')!
        connect({field, getText: () => field.textContent})
        layOut(
          field,
          [...field.querySelectorAll('span, b')].map((element) => [
            element,
            rect(8, 9, 40, 32),
          ]),
        )
        const [node, offset] = caret(field)
        getSelection()!.collapse(node, offset)

        expect(await readCaretHere()).toEqual({
          refused:
            'the caret has no rectangle on the page, and it is not on an empty line, whose start the driver could place instead',
          caseMistake: false,
        })
      },
    )
  })
})

test('exports connectJar and nothing else', () => {
  expect(Object.keys(page)).toEqual(['connectJar'])
})

test('types getState as JSON, and passes a value JSON cannot hold through unchecked', () => {
  document.body.innerHTML = '<textarea></textarea>'
  const field = document.querySelector('textarea')!
  connect({
    field,
    getText: () => field.value,
    // @ts-expect-error a `Selection` is not JSON
    getState: () => window.getSelection(),
  })

  expect(jar().state()).toEqual({
    text: '',
    events: [],
    state: window.getSelection(),
  })
})

test('types getState as JSON that may be readonly', () => {
  document.body.innerHTML = '<textarea></textarea>'
  const field = document.querySelector('textarea')!
  const marks: readonly string[] = ['strong']
  connect({
    field,
    getText: () => field.value,
    getState: () => ({marks, caret: {offset: 1}}) as const,
  })

  expect(jar().state()).toEqual({
    text: '',
    events: [],
    state: {marks: ['strong'], caret: {offset: 1}},
  })
})

test('exports the option and JSON types from the built public types, and no bridge', () => {
  // Vitest runs from the package root, and jsdom gives this module no file URL.
  const types = readFileSync('dist/page.d.ts', 'utf8')
  const exported = [...types.matchAll(/export \{([^}]*)\}/g)]
    .flatMap(([, names]) => names!.split(','))
    .map((name) => name.trim().replace(/^type /, ''))
    .filter(Boolean)
    .sort()
  expect({
    window: /\bWindow\b/.test(types),
    global: types.includes('declare global'),
    bridge: types.includes('__thumbjar'),
    exported,
  }).toEqual({
    window: false,
    global: false,
    bridge: false,
    exported: ['ConnectJarOptions', 'Json', 'connectJar'],
  })
})
