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
    added: 5,
    removed: add.mock.calls,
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
