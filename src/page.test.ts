import {readFileSync} from 'node:fs'
// @vitest-environment jsdom
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'
import type {Bridge} from './bridge.ts'
import type {CaretRead, GlyphRead} from './caret-page.ts'

const PAGE_LIMITS = {rows: 10, bytes: 64 * 1024}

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
  test('the timeline is absent by default', () => {
    connect({field: document.createElement('textarea'), getText: () => ''})
    expect('timeline' in jar()).toBe(false)
  })

  test('timeline reads isolate mutable values, dispatch order and UTF-16 selection from state polls', () => {
    document.body.innerHTML = '<textarea>initial</textarea>'
    const field = document.querySelector('textarea')!
    field.focus()
    field.value = '😀今日'
    field.setSelectionRange(2, 4, 'backward')
    const state = {history: ['first']}
    const getState = vi.fn(() => state)
    connect({field, getText: () => state.history[0]!, getState, timeline: true})
    const read = jar().timeline!
    const request = {
      limits: PAGE_LIMITS,
      attempt: 'one',
      step: 0,
      steps: 1,
      cursor: 0,
      kind: 'baseline',
    } as const
    const baseline = read(request)!
    state.history[0] = 'second'
    const event = new InputEvent('input', {data: '今日', cancelable: true})
    field.dispatchEvent(event)
    event.preventDefault()
    expect(getState).toHaveBeenCalledOnce()
    expect(jar().state().state).toEqual({history: ['second']})
    const reply = read({...request, step: 1, kind: 'boundary'})!
    const rows = JSON.parse(reply).lines.map((line: string) => JSON.parse(line))
    expect(JSON.parse(baseline).lines).toEqual(
      JSON.parse(reply).lines.slice(0, 2),
    )
    expect(rows.map((row: {kind: string}) => row.kind)).toEqual([
      'baseline',
      'start',
      'event',
      'boundary',
    ])
    expect([
      rows[0].markup,
      rows[0].live,
      rows[0].focused,
      rows[0].selectionUnit,
      rows[0].selection,
    ]).toEqual(['initial', '😀今日', true, 'UTF-16', {anchor: 4, focus: 2}])
    expect([rows[0].state, rows[0].model, rows[3].model]).toEqual([
      {history: ['first']},
      'first',
      'second',
    ])
    expect([
      rows[2].provisional,
      rows[2].isTrusted,
      rows[2].event.defaultPrevented,
    ]).toEqual([true, false, undefined])
    expect(read({...request, step: 1, kind: 'boundary'})).toEqual(reply)
    expect(getState).toHaveBeenCalledTimes(3)
  })

  test('timeline sampling errors keep the other channels without changing ordinary reads', () => {
    const field = document.createElement('textarea')
    field.value = 'today'
    connect({
      field,
      timeline: true,
      getText: () => {
        throw new Error('model')
      },
      getState: () => '日'.repeat(5461),
    })
    const reply = jar().timeline!({
      limits: PAGE_LIMITS,
      kind: 'baseline',
      attempt: 'one',
      step: 0,
      steps: 0,
      cursor: 0,
    })!
    const row = JSON.parse(JSON.parse(reply).lines[0])
    expect([row.live, row.errors, 'state' in row, 'model' in row]).toEqual([
      'today',
      ['model', 'state'],
      false,
      false,
    ])
    expect(() => jar().state()).toThrow('model')
  })

  test('a step-zero failure after a baseline adds no second baseline, and one without a baseline says it was unavailable', () => {
    const request = {
      limits: PAGE_LIMITS,
      attempt: 'one',
      step: 0,
      steps: 0,
      cursor: 0,
    } as const
    connect({
      field: document.createElement('textarea'),
      getText: () => '',
      timeline: true,
    })
    const kinds = (reply: string | null) =>
      JSON.parse(reply!).lines.map((line: string) => {
        const row = JSON.parse(line)
        return [row.kind, row.errors]
      })
    jar().timeline!({...request, kind: 'baseline'})
    expect(kinds(jar().timeline!({...request, kind: 'failed'}))).toEqual([
      ['baseline', undefined],
      ['failed', undefined],
    ])
    expect(
      kinds(jar().timeline!({...request, attempt: 'two', kind: 'failed'})),
    ).toEqual([
      ['baseline', ['boundary']],
      ['failed', undefined],
    ])
  })

  test('timeline copies keep an unreadable array item as null, as JSON does', () => {
    const field = document.createElement('textarea')
    connect({
      field,
      timeline: true,
      getText: () => '',
      getState: () => [undefined, 1, undefined, 2] as never,
    })
    const reply = jar().timeline!({
      limits: PAGE_LIMITS,
      kind: 'baseline',
      attempt: 'one',
      step: 0,
      steps: 0,
      cursor: 0,
    })!
    const row = JSON.parse(JSON.parse(reply).lines[0])
    expect([row.state, row.errors]).toEqual([[null, 1, null, 2], undefined])
  })

  describe('timeline copies of undefined properties', () => {
    let attempts = 0
    function sample(state: unknown) {
      const disconnect = connectJar({
        field: document.createElement('textarea'),
        getText: () => '',
        getState: () => state as never,
        timeline: true,
      })
      const reply = jar().timeline!({
        limits: PAGE_LIMITS,
        kind: 'baseline',
        attempt: `sample ${++attempts}`,
        step: 0,
        steps: 0,
        cursor: 0,
      })!
      disconnect()
      const row = JSON.parse(JSON.parse(reply).lines[0])
      return [row.state, row.errors]
    }

    test('omit them as JSON does, reading each property once', () => {
      const reads: Record<string, number> = {}
      const counted = (name: string, value: unknown) => ({
        enumerable: true,
        get() {
          reads[name] = (reads[name] ?? 0) + 1
          return value
        },
      })
      const inner = Object.defineProperties(
        {},
        {
          skip: counted('inner skip', undefined),
          kept: counted('inner kept', 'x'),
        },
      )
      const state = Object.defineProperties(
        {},
        {
          skip: counted('skip', undefined),
          deep: counted('deep', inner),
          list: counted('list', [undefined, 1]),
        },
      )
      expect(sample(state)).toEqual([
        {deep: {kept: 'x'}, list: [null, 1]},
        undefined,
      ])
      expect(reads).toEqual({
        'skip': 1,
        'deep': 1,
        'list': 1,
        'inner skip': 1,
        'inner kept': 1,
      })
    })

    test('charge only the retained JSON, up to exactly 16,384 bytes', () => {
      // `{"kept":"` plus `"}` is 11 bytes around the value.
      expect(sample({skip: undefined, kept: 'x'.repeat(16373)})).toEqual([
        {kept: 'x'.repeat(16373)},
        undefined,
      ])
      expect(sample({skip: undefined, kept: 'x'.repeat(16374)})).toEqual([
        undefined,
        ['state'],
      ])
    })

    test('ignore the length of an omitted key', () => {
      expect(
        sample({kept: 'x'.repeat(16000), ['k'.repeat(1000)]: undefined}),
      ).toEqual([{kept: 'x'.repeat(16000)}, undefined])
    })
  })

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

describe('connectJar records key events', () => {
  /** The entries the jar reads, each with the properties a test picks from it. */
  function recorded() {
    return jar().state().events as Array<Record<string, unknown>>
  }

  function keydown(target: EventTarget, init: KeyboardEventInit) {
    target.dispatchEvent(new KeyboardEvent('keydown', {bubbles: true, ...init}))
  }

  test('records a cancelled repeated keydown and snapshots the field again at release without sampling keyup cancellation', () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<textarea>foo</textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    field.setSelectionRange(3, 3)
    // Added after connectJar, so it runs after the recorder's listener.
    field.addEventListener('keydown', (event) => event.preventDefault())
    field.addEventListener('keyup', (event) => event.preventDefault())
    keydown(field, {
      key: 'Enter',
      code: 'Enter',
      repeat: true,
      keyCode: 13,
      shiftKey: true,
      cancelable: true,
    })
    const entry = {
      type: 'keydown',
      inputType: undefined,
      data: undefined,
      key: 'Enter',
      code: 'Enter',
      repeat: true,
      keyCode: 13,
      shiftKey: true,
      isComposing: false,
      cancelable: true,
      text: 'foo',
      selection: {anchor: 3, focus: 3},
    }
    expect(jar().state()).toEqual({text: null, events: [entry]})
    expect(recorded()[0]).not.toHaveProperty('defaultPrevented')
    field.value = 'bar'
    field.setSelectionRange(1, 2)
    field.dispatchEvent(
      new KeyboardEvent('keyup', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        shiftKey: true,
        cancelable: true,
      }),
    )
    vi.advanceTimersByTime(0)
    expect(jar().state()).toEqual({
      text: null,
      events: [
        {...entry, defaultPrevented: true},
        {
          ...entry,
          type: 'keyup',
          repeat: false,
          text: 'bar',
          selection: {anchor: 1, focus: 2},
        },
      ],
    })
    expect(recorded()[1]).not.toHaveProperty('defaultPrevented')
  })

  test('keeps a composing release with keyCode 229 even when reading its code throws', () => {
    document.body.innerHTML = '<textarea></textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    const release = new KeyboardEvent('keyup', {
      key: 'Unidentified',
      keyCode: 229,
      isComposing: true,
    })
    Object.defineProperty(release, 'code', {
      get() {
        throw new Error('unreadable')
      },
    })
    field.dispatchEvent(release)
    expect(recorded()).toEqual([
      {
        type: 'keyup',
        key: 'Unidentified',
        keyCode: 229,
        code: null,
        shiftKey: false,
        cancelable: false,
        text: '',
        selection: {anchor: 0, focus: 0},
        isComposing: true,
        repeat: false,
      },
    ])
  })

  test('leaves inputType and data out of the JSON the jar reads, rather than null', () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<textarea></textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    keydown(field, {key: 'Backspace', keyCode: 8, cancelable: true})
    vi.advanceTimersByTime(0)
    expect(JSON.parse(JSON.stringify(recorded()))).toEqual([
      {
        type: 'keydown',
        key: 'Backspace',
        code: '',
        repeat: false,
        keyCode: 8,
        shiftKey: false,
        isComposing: false,
        cancelable: true,
        defaultPrevented: false,
        text: '',
        selection: {anchor: 0, focus: 0},
      },
    ])
  })

  test('records the Unidentified key and keyCode 229 an IME sends, composing or not', () => {
    document.body.innerHTML = '<textarea></textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    keydown(field, {key: 'Unidentified', keyCode: 229, isComposing: true})
    keydown(field, {key: 'Unidentified', keyCode: 229, isComposing: false})
    expect(
      recorded().map(({key, keyCode, isComposing}) => ({
        key,
        keyCode,
        isComposing,
      })),
    ).toEqual([
      {key: 'Unidentified', keyCode: 229, isComposing: true},
      {key: 'Unidentified', keyCode: 229, isComposing: false},
    ])
  })

  test("records keydown on either side of compositionstart in dispatch order, with each event's own composing state", () => {
    document.body.innerHTML = '<textarea></textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    keydown(field, {key: 'k', keyCode: 229, isComposing: false})
    field.dispatchEvent(new CompositionEvent('compositionstart', {data: ''}))
    keydown(field, {key: 'y', keyCode: 229, isComposing: true})
    expect(
      recorded().map(({type, key, isComposing}) => ({type, key, isComposing})),
    ).toEqual([
      {type: 'keydown', key: 'k', isComposing: false},
      {type: 'compositionstart', key: undefined, isComposing: undefined},
      {type: 'keydown', key: 'y', isComposing: true},
    ])
  })

  test('records a keydown the page could not cancel as not cancelled', () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<textarea></textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    field.addEventListener('keydown', (event) => event.preventDefault())
    keydown(field, {key: 'Enter', keyCode: 13, cancelable: false})
    vi.advanceTimersByTime(0)
    expect(
      recorded().map(({cancelable, defaultPrevented}) => ({
        cancelable,
        defaultPrevented,
      })),
    ).toEqual([{cancelable: false, defaultPrevented: false}])
  })

  test('records null for a keydown property that throws when read, and keeps the rest of the entry', () => {
    document.body.innerHTML = '<textarea>foo</textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => null, field})
    const event = new KeyboardEvent('keydown', {keyCode: 13, shiftKey: true})
    for (const property of ['key', 'isComposing']) {
      Object.defineProperty(event, property, {
        // Throws only at the field, where the jar's listener reads it: jsdom's own keydown handling reads
        // the key on its way there.
        get(this: Event) {
          if (this.eventPhase === Event.AT_TARGET) {
            throw new Error('foo')
          }
          return property === 'key' ? 'Enter' : false
        },
      })
    }
    field.dispatchEvent(event)
    expect(recorded()).toEqual([
      {
        type: 'keydown',
        inputType: undefined,
        data: undefined,
        key: null,
        code: '',
        repeat: false,
        keyCode: 13,
        shiftKey: true,
        isComposing: null,
        cancelable: false,
        text: 'foo',
        selection: {anchor: 0, focus: 0},
      },
    ])
  })

  test("records a text input's keydown with its value and selection", () => {
    document.body.innerHTML = '<input value="foo">'
    const field = document.querySelector('input')!
    connect({getText: () => null, field})
    field.setSelectionRange(1, 2)
    keydown(field, {key: 'a'})
    expect(
      recorded().map(({type, key, text, selection}) => ({
        type,
        key,
        text,
        selection,
      })),
    ).toEqual([
      {
        type: 'keydown',
        key: 'a',
        text: 'foo',
        selection: {anchor: 1, focus: 2},
      },
    ])
  })

  test("records a contenteditable's keydown fired on a node inside it, with the field's text and selection", () => {
    document.body.innerHTML =
      '<div contenteditable="true"><p><span>foo</span><span>bar</span></p></div>'
    const field = document.querySelector('div')!
    const inner = field.querySelector('span:last-child')!
    connect({getText: () => null, field})
    window.getSelection()!.collapse(inner.firstChild!, 1)
    keydown(inner, {key: 'Backspace', keyCode: 8})
    expect(
      recorded().map(({type, key, text, selection}) => ({
        type,
        key,
        text,
        selection,
      })),
    ).toEqual([
      {
        type: 'keydown',
        key: 'Backspace',
        text: 'foobar',
        selection: {anchor: 4, focus: 4},
      },
    ])
  })

  test("a remount stops recording the old field's keydown, keeps its entries first, and a cancel read after disconnect lands on the old entry", () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<textarea id="old"></textarea>'
    const old = document.querySelector('textarea')!
    old.addEventListener('keydown', (event) => event.preventDefault())
    const disconnect = connectJar({field: old, getText: () => old.value})
    keydown(old, {key: 'Enter', keyCode: 13, cancelable: true})
    disconnect()
    keydown(old, {key: 'x', cancelable: true})
    document.body.innerHTML = '<textarea id="new"></textarea>'
    const field = document.querySelector('textarea')!
    connect({field, getText: () => field.value})
    old.dispatchEvent(new KeyboardEvent('keyup', {key: 'x'}))
    field.dispatchEvent(new KeyboardEvent('keyup', {key: 'a'}))
    keydown(field, {key: 'b', cancelable: true})
    vi.advanceTimersByTime(0)
    expect(
      recorded().map(({key, defaultPrevented}) => ({key, defaultPrevented})),
    ).toEqual([
      {key: 'Enter', defaultPrevented: true},
      {key: 'a', defaultPrevented: undefined},
      {key: 'b', defaultPrevented: false},
    ])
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
  const addToDocument = vi.spyOn(document, 'addEventListener')
  const removeFromDocument = vi.spyOn(document, 'removeEventListener')
  const disconnect = connectJar({field, getText: () => field.value})
  const bridge = jar()
  disconnect()
  field.dispatchEvent(new InputEvent('input', {inputType: 'insertText'}))
  const onDocument = (calls: unknown[][]) =>
    calls.filter(([type]) => type === 'selectionchange').map((call) => call[1])

  expect({
    bridge: '__thumbjar' in window,
    added: add.mock.calls.length,
    removed: remove.mock.calls,
    removedFromDocument: onDocument(removeFromDocument.mock.calls),
    events: bridge.state().events,
  }).toEqual({
    bridge: false,
    added: 9,
    removed: add.mock.calls.map(([type, listener]) => [
      type,
      listener,
      ...(type === 'pointerup' || type === 'pointercancel'
        ? [{capture: true}]
        : []),
    ]),
    removedFromDocument: onDocument(addToDocument.mock.calls),
    events: [],
  })
  expect(onDocument(addToDocument.mock.calls)).toHaveLength(1)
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

describe('touchCancels, settle and settled', () => {
  /** Each pointer listener `connectJar` adds on `field`, and the `selectionchange` listener it adds on the document. */
  function listeners(field: HTMLElement, connectField: () => void) {
    const add = vi.spyOn(field, 'addEventListener')
    const addToDocument = vi.spyOn(document, 'addEventListener')
    connectField()
    const of = (calls: unknown[][], type: string) =>
      calls.find(([each]) => each === type)?.[1] as (event: Event) => void
    const found = {
      pointerdown: of(addToDocument.mock.calls, 'pointerdown'),
      pointerup: of(add.mock.calls, 'pointerup'),
      pointercancel: of(add.mock.calls, 'pointercancel'),
      selectionchange: of(addToDocument.mock.calls, 'selectionchange'),
    }
    add.mockRestore()
    addToDocument.mockRestore()
    return (type: keyof typeof found, event: Partial<PointerEvent> = {}) =>
      found[type]({
        isTrusted: true,
        target: field,
        pointerType: 'touch',
        type,
        ...event,
      } as unknown as Event)
  }

  /** Rendering frames run one at a time by the test, as `requestAnimationFrame` would run them. */
  function frames() {
    const queued: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      queued.push(callback)
      return queued.length
    })
    return (count: number) => {
      for (let frame = 0; frame < count; frame++) {
        queued.shift()?.(0)
      }
    }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('page targeting checks the whole document, visibility and trusted arrival on descendants', async () => {
    const {readTarget} = await import('./caret-page.ts')
    document.body.innerHTML =
      '<div><button><span></span></button></div><iframe></iframe><p hidden></p>'
    const field = document.querySelector('div')!
    const button = document.querySelector('button')!
    const child = document.querySelector('span')!
    const send = listeners(field, () => connect({field, getText: () => ''}))
    const refused = (selector: string, reason: string) =>
      expect(readTarget(selector)).toEqual({
        caseMistake: true,
        refused: expect.stringContaining(reason),
      })
    refused('[', 'invalid')
    refused('aside', 'matched 0')
    refused('button,p', 'matched 2')
    refused('iframe', 'iframe')
    const inside = document.querySelector('iframe')!.contentDocument!
    inside.body.innerHTML = '<button id="framed"></button>'
    refused('#framed', 'matched 0')
    refused('button', 'size')
    document.elementFromPoint = () => field
    button.getBoundingClientRect = () => new DOMRect(-1, 10, 40, 20)
    refused('button', 'viewport')
    button.getBoundingClientRect = () => new DOMRect(10, 10, 40, 20)
    refused('button', 'covered')
    document.elementFromPoint = () => child
    const target = readTarget('button')
    expect(target && 'line' in target ? target.line : target).toEqual({
      x: 30,
      top: 10,
      bottom: 30,
    })
    send('pointerdown', {target: child, isTrusted: false})
    send('pointerdown', {target: field})
    expect(jar().pageArrival()).toBe(false)
    send('pointerdown', {target: child})
    expect(jar().pageArrival()).toBe(true)
    expect(jar().state().events).toEqual([])
    Object.defineProperty(button, 'isConnected', {value: false})
    refused('button', 'detached')
    delete (document as Partial<Document>).elementFromPoint
  })

  test('counts a trusted touch the browser cancelled in the field by its pointercancel, apart from the ends, and logs no event', () => {
    document.body.innerHTML = '<div contenteditable="true"></div><p></p>'
    const field = document.querySelector('div')!
    frames()
    const send = listeners(field, () =>
      connect({field, getText: () => field.textContent}),
    )
    const before = {ends: jar().touchEnds(), cancels: jar().touchCancels()}
    send('pointercancel')
    send('pointercancel', {isTrusted: false})
    send('pointercancel', {pointerType: 'mouse'})
    send('pointercancel', {target: document.querySelector('p')!})

    expect({
      ends: jar().touchEnds() - before.ends,
      cancels: jar().touchCancels() - before.cancels,
      events: jar().state().events,
    }).toEqual({ends: 0, cancels: 1, events: []})
  })

  test('answers a settle mark as settled once the page rendered three frames in a row after it with no trusted selectionchange', () => {
    document.body.innerHTML = '<div contenteditable="true"></div>'
    const field = document.querySelector('div')!
    const render = frames()
    const send = listeners(field, () =>
      connect({field, getText: () => field.textContent}),
    )
    const mark = jar().settle()
    render(2)
    const afterTwo = jar().settled()
    // Safari moves the caret a frame or two after the finger lifts: the count starts again.
    send('selectionchange')
    render(2)
    const afterChange = jar().settled()
    // A script's selection change is not the browser's, and does not hold the count back.
    send('selectionchange', {isTrusted: false})
    render(1)

    expect({afterTwo, afterChange, settled: jar().settled()}).toEqual({
      afterTwo: mark - 1,
      afterChange: mark - 1,
      settled: mark,
    })
  })

  test('does not count toward a mark the quiet frames the page rendered before it, as while the finger was still down', () => {
    document.body.innerHTML = '<div contenteditable="true"></div>'
    const field = document.querySelector('div')!
    const render = frames()
    const send = listeners(field, () =>
      connect({field, getText: () => field.textContent}),
    )
    const first = jar().settle()
    // Chrome cancels a long press halfway through the hold; the page renders quiet frames with the finger down.
    send('pointercancel')
    render(3)
    const beforeMark = jar().settled()
    const mark = jar().settle()
    const atMark = jar().settled()
    render(2)
    const afterTwo = jar().settled()
    render(1)

    expect({
      beforeMark,
      atMark,
      afterTwo,
      settled: jar().settled(),
    }).toEqual({
      beforeMark: first,
      atMark: first,
      afterTwo: first,
      settled: mark,
    })
  })

  test('starts the count again on a touch that ends while it runs', () => {
    document.body.innerHTML = '<div contenteditable="true"></div>'
    const field = document.querySelector('div')!
    const render = frames()
    const send = listeners(field, () =>
      connect({field, getText: () => field.textContent}),
    )
    const mark = jar().settle()
    render(1)
    send('pointerup')
    render(2)
    const during = jar().settled()
    render(1)

    expect({during, settled: jar().settled()}).toEqual({
      during: mark - 1,
      settled: mark,
    })
  })

  test('a long press waits, after the native hold returns, for quiet frames the page renders after that, so it records the selection the lift leaves', async () => {
    document.body.innerHTML = '<div contenteditable="true">hello world</div>'
    const field = document.querySelector('div')!
    const text = field.firstChild!
    const render = frames()
    const send = listeners(field, () =>
      connect({field, getText: () => field.textContent}),
    )
    // Lay out what the grapheme read measures; jsdom lays nothing out.
    const box = {left: 8, top: 8, right: 394, bottom: 70}
    Range.prototype.getClientRects = () =>
      [
        {left: 81, top: 9, right: 90, bottom: 32, width: 9, height: 23},
      ] as unknown as DOMRectList
    document.elementFromPoint = () => field
    field.getBoundingClientRect = () =>
      ({...box, width: 386, height: 62}) as DOMRect
    getSelection()!.collapse(text, 11)
    const {touchGlyph, readTargetExpression, TOUCHES, SETTLE} =
      await import('./caret.ts')
    // oxlint-disable-next-line typescript/no-implied-eval -- the drivers send these to the page as source the same way
    const evaluate = (source: string): unknown =>
      new Function(`return ${source}`)()
    let released = false
    let returned = false
    const backend = {
      read: (at: number) =>
        Promise.resolve(evaluate(readTargetExpression(at)) as GlyphRead),
      frame: () =>
        Promise.resolve({
          webView: {left: 0, top: 0, right: 402, bottom: 874},
          editables: [{left: 8, top: 70, right: 394, bottom: 132}],
          webViewIsViewport: false,
        }),
      unit: () => 1,
      markSent: () => {},
      touch: () => {
        // Chrome on Android cancels the touch about 490 ms into the 1000 ms hold, and the page renders the
        // cancel's three quiet frames while the finger is still down.
        getSelection()!.collapse(text, 8)
        send('selectionchange')
        send('pointercancel')
        render(3)
        returned = true
        return Promise.resolve()
      },
      touches: () =>
        Promise.resolve(
          evaluate(TOUCHES) as {ends: number; cancels: number; settled: number},
        ),
      settle: () => Promise.resolve(evaluate(SETTLE) as number | null),
      // Each wait of the driver's lets the page render a frame. The first after the hold returned brings the
      // lift's selection change, as the browser delivers it after the native command answered.
      pause: () => {
        if (returned && !released) {
          released = true
          getSelection()!.setBaseAndExtent(text, 6, text, 11)
          send('selectionchange')
        }
        render(1)
        return Promise.resolve()
      },
      selection: () => Promise.resolve(null),
      stopped: () => false,
      log: () => {},
    }

    try {
      await touchGlyph(backend, 8, 'longPress')
    } finally {
      delete (Range.prototype as Partial<Range>).getClientRects
      delete (document as Partial<Document>).elementFromPoint
    }

    expect({released, selection: jar().selection()}).toEqual({
      released: true,
      selection: {text: 'hello world', anchor: 6, focus: 11},
    })
  })
})

describe('the grapheme read', () => {
  /** What the read of grapheme `at` answers in this document, as the drivers evaluate it: its source text. */
  async function readGlyphHere(at: number) {
    const {readTargetExpression} = await import('./caret.ts')
    // oxlint-disable-next-line typescript/no-implied-eval -- the drivers send it to the page as source the same way
    return new Function(
      `return ${readTargetExpression(at)}`,
    )() as GlyphRead | null
  }

  /** A rectangle as `getClientRects` answers, for the stubs below. */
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
   * Lay the document out as far as the read reads it: a range has the rectangles `rects` answers for its UTF-16
   * span in the field's text, the field its box, and its middle is the field. jsdom lays nothing out and has
   * neither `Range.getClientRects` nor `elementFromPoint`.
   */
  function layOut(
    field: HTMLElement,
    rects: (start: number, end: number) => DOMRect[],
  ) {
    Range.prototype.getClientRects = function (this: Range) {
      const before = document.createRange()
      before.setStart(field, 0)
      before.setEnd(this.startContainer, this.startOffset)
      const start = before.toString().length
      return rects(
        start,
        start + this.toString().length,
      ) as unknown as DOMRectList
    }
    document.elementFromPoint = () => field
    field.getBoundingClientRect = () => rect(8, 8, 394, 70)
  }

  afterEach(() => {
    delete (Range.prototype as Partial<Range>).getClientRects
    delete (document as Partial<Document>).elementFromPoint
  })

  test.for([
    {
      name: 'a combining é, two UTF-16 units over one glyph',
      at: 3,
      span: [3, 5],
      // P0's iOS rectangle for the é of `café a👩‍👩‍👧b`.
      box: [33, 13, 43, 36],
      glyph: {x: 38, top: 13, bottom: 36},
      grapheme: 'e\u0301',
    },
    {
      name: 'a ZWJ family emoji, eight UTF-16 units over one glyph',
      at: 6,
      span: [7, 15],
      box: [56, 13, 80, 36],
      glyph: {x: 68, top: 13, bottom: 36},
      grapheme: '👩\u200d👩\u200d👧',
    },
  ])(
    'measures $name as the middle of its one rectangle, from a range over its UTF-16 span',
    async ({at, span, box, glyph, grapheme}) => {
      document.body.innerHTML =
        '<div contenteditable="true">cafe\u0301 a<b>👩\u200d👩\u200d👧</b>b</div>'
      const field = document.querySelector('div')!
      connect({field, getText: () => field.textContent})
      const spans: number[][] = []
      layOut(field, (start, end) => {
        spans.push([start, end])
        return start === span[0] && end === span[1]
          ? [rect(box[0]!, box[1]!, box[2]!, box[3]!)]
          : []
      })

      const read = await readGlyphHere(at)

      expect({
        glyph: read !== null && 'glyph' in read ? read.glyph : read,
        grapheme: read !== null && 'glyph' in read ? read.grapheme : read,
        spans,
      }).toEqual({glyph, grapheme, spans: [span]})
    },
  )

  test('reads a selection of text, which the caret read refuses, and the counts of touches before the touch', async () => {
    document.body.innerHTML = '<div contenteditable="true">hello world</div>'
    const field = document.querySelector('div')!
    connect({field, getText: () => field.textContent})
    layOut(field, () => [rect(81, 9, 90, 32)])
    getSelection()!.setBaseAndExtent(
      field.firstChild!,
      6,
      field.firstChild!,
      11,
    )

    const read = await readGlyphHere(8)

    expect(read).toEqual({
      selection: {text: 'hello world', anchor: 6, focus: 11},
      grapheme: 'r',
      glyph: {x: 85.5, top: 9, bottom: 32},
      field: {left: 8, top: 8, right: 394, bottom: 70},
      viewport: {left: 0, top: 0, right: 1024, bottom: 768, scale: 1},
      devicePixelRatio: 1,
      touches: {
        ends: jar().touchEnds(),
        cancels: jar().touchCancels(),
        settled: jar().settled(),
      },
    })
  })

  test('refuses, as a mistake in the case, a grapheme past the last one, and a field that is an input or a textarea', async () => {
    document.body.innerHTML = '<div contenteditable="true">hello world</div>'
    const field = document.querySelector('div')!
    const disconnect = connect({field, getText: () => field.textContent})
    layOut(field, () => [rect(81, 9, 90, 32)])
    const past = await readGlyphHere(11)
    disconnect()
    document.body.innerHTML = '<textarea>hello</textarea>'
    const textarea = document.querySelector('textarea')!
    connect({field: textarea, getText: () => textarea.value})
    const area = await readGlyphHere(0)

    expect({past, area}).toEqual({
      past: {
        refused:
          "the field's text has 11 graphemes, so there is no grapheme 11",
        caseMistake: true,
      },
      area: {
        refused:
          'the field is a `textarea`, and only a `contenteditable` field has text the page can measure',
        caseMistake: true,
      },
    })
  })

  test('refuses a grapheme with no rectangle, or drawn across two lines, rather than pick a middle', async () => {
    document.body.innerHTML = '<div contenteditable="true">hello world</div>'
    const field = document.querySelector('div')!
    connect({field, getText: () => field.textContent})
    layOut(field, () => [])
    const none = await readGlyphHere(2)
    layOut(field, () => [rect(380, 9, 394, 32), rect(8, 32, 12, 55)])
    const split = await readGlyphHere(2)

    expect({none, split}).toEqual({
      none: {
        refused: 'grapheme 2 ("l") has no rectangle on the page',
        caseMistake: false,
      },
      split: {
        refused:
          'grapheme 2 ("l") is drawn in 2 pieces, as across two lines, so it has no one middle to touch',
        caseMistake: false,
      },
    })
  })

  test('refuses, as a mistake in the case, a page whose `thumbjar/page` does not count cancelled touches', async () => {
    document.body.innerHTML = '<div contenteditable="true">x</div>'
    const field = document.querySelector('div')!
    connect({field, getText: () => field.textContent})
    const bridge = jar() as Partial<Bridge>
    delete bridge.touchCancels

    expect(await readGlyphHere(0)).toEqual({
      refused:
        "the page's `thumbjar/page` is older than the driver and does not count touches, so the touch's arrival could not be seen",
      caseMistake: true,
    })
  })
})

describe('the caret read', () => {
  /** What the caret read answers in this document, as the drivers evaluate it: its source text. */
  async function readCaretHere() {
    const {READ_CARET} = await import('./caret.ts')
    // oxlint-disable-next-line typescript/no-implied-eval -- the drivers send it to the page as source the same way
    return new Function(`return ${READ_CARET}`)() as CaretRead | null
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

    describe('on an empty line with a wrapped br', () => {
      const wrappers =
        '<span data-pt-inline="span"><span data-pt-marks="true"><span data-pt-zero-width="true" data-pt-line-break="true"><br></span></span></span>'
      const block = `<div data-pt-block="text"><div>${wrappers}</div></div>`

      beforeEach(() => {
        document.body.innerHTML = `<style>
          div, span, br { direction: ltr; writing-mode: horizontal-tb; text-indent: 0px }
          span, br, .inline { display: inline; padding: 0; margin: 0; border-width: 0; position: static; transform: none; vertical-align: baseline; unicode-bidi: normal }
          [dir=rtl], [dir=rtl] * { direction: rtl }
        </style><div contenteditable="true"></div>`
        const computed = window.getComputedStyle
        vi.spyOn(window, 'getComputedStyle').mockImplementation(
          (element, pseudo) => {
            if (!pseudo) {
              return computed(element)
            }
            const style = document.createElement('span').style
            style.content =
              element.getAttribute(
                pseudo === '::before' ? 'data-before' : 'data-after',
              ) ?? 'none'
            return style
          },
        )
      })

      afterEach(() => vi.restoreAllMocks())

      function wrappedLine(html = block) {
        const field = document.querySelector('div')!
        field.innerHTML = html
        const line = field.querySelector('[data-pt-block] > div') ?? field
        const span = field.querySelector('[data-pt-line-break]')!
        connect({field, getText: () => field.textContent})
        layOut(field, [[line, rect(16, 32, 380, 55)]])
        getSelection()!.collapse(span, 0)
        return {field, line, span}
      }

      async function readPosition() {
        const read = await readCaretHere()
        return read !== null && 'caret' in read ? read.caret : read
      }

      test.for(['line-break span', 'br', 'inner div', 'empty Text node'])(
        'uses the inner div’s content start from the %s',
        async (point) => {
          const {line, span} = wrappedLine()
          if (point === 'empty Text node') {
            getSelection()!.collapse(span.appendChild(new Text()), 0)
          } else if (point === 'br') {
            getSelection()!.collapse(span.firstChild, 0)
          } else if (point === 'inner div') {
            getSelection()!.collapse(line, 0)
          }
          expect(await readPosition()).toEqual({x: 16, top: 32, bottom: 55})
        },
      )

      test('uses the right content edge on a right-to-left line', async () => {
        const {line} = wrappedLine()
        line.setAttribute('dir', 'rtl')
        line.setAttribute('style', 'padding-right: 5px')
        expect(await readPosition()).toEqual({x: 375, top: 32, bottom: 55})
      })

      test('uses the collapsed range’s rectangle when measured', async () => {
        wrappedLine()
        Range.prototype.getClientRects = () =>
          [rect(24, 34, 24, 52)] as unknown as DOMRectList
        expect(await readPosition()).toEqual({x: 24, top: 34, bottom: 52})
      })

      test('uses the field itself as the line', async () => {
        wrappedLine(wrappers)
        expect(await readPosition()).toEqual({x: 16, top: 32, bottom: 55})
      })

      const refusal = {
        refused:
          'the caret has no rectangle on the page, and it is not on an empty line, whose start the driver could place instead',
        caseMistake: false,
      }

      test('never uses a block outside an inline field', async () => {
        const {field, span} = wrappedLine(wrappers)
        const outside = document.createElement('div')
        field.replaceWith(outside)
        outside.append(field)
        field.className = 'inline'
        layOut(field, [[outside, rect(8, 8, 394, 70)]])
        getSelection()!.collapse(span, 0)
        expect(await readCaretHere()).toEqual(refusal)
      })

      test.each([
        ['wrapper padding', 'span', 'padding-left: 4px'],
        ['relative positioning', 'span', 'position: relative'],
        ['vertical alignment', 'span', 'vertical-align: super'],
        ['a direction change', 'span', 'direction: rtl'],
        ['a bidi override', 'span', 'unicode-bidi: bidi-override'],
        ['a transform', 'span', 'transform: translateX(1px)'],
        ['a decorated br', 'br', 'margin-bottom: 1px'],
        ['a wrapper border', 'span', 'border-left-width: 2px'],
        ['a border on the br', 'br', 'border-top-width: 1px'],
        ['vertical writing on a wrapper', 'span', 'writing-mode: vertical-rl'],
        ['a centred line', 'line', 'text-align: center'],
        ['an indented line', 'line', 'text-indent: 1px'],
        ['vertical writing', 'line', 'writing-mode: vertical-rl'],
        ['an inline-block line', 'line', 'display: inline-block'],
        ['a flex line', 'line', 'display: flex'],
      ] as const)('refuses %s', async (_, target, style) => {
        const {line} = wrappedLine()
        const element = target === 'line' ? line : line.querySelector(target)!
        element.setAttribute('style', style)
        expect(await readCaretHere()).toEqual(refusal)
      })

      test('refuses generated content on the line itself', async () => {
        wrappedLine(block.replace('<div>', '<div data-before="&quot;x&quot;">'))
        expect(await readCaretHere()).toEqual(refusal)
      })

      test('refuses an inline-block wrapper with the caret at the line', async () => {
        const {line} = wrappedLine()
        line
          .querySelector('span')!
          .setAttribute('style', 'display: inline-block')
        getSelection()!.collapse(line, 0)
        expect(await readCaretHere()).toEqual(refusal)
      })

      test('uses the line start of a bare line from its br', async () => {
        wrappedLine(
          '<div data-pt-block="text"><div><br data-pt-line-break></div></div>',
        )
        expect(await readPosition()).toEqual({x: 16, top: 32, bottom: 55})
      })

      test.each([
        [
          'a padded preceding sibling',
          '<span style="padding-right: 4px"></span><br>',
        ],
        ['an image before the br', '<img><br>'],
        ['text in a wrapper', 'x<br>'],
        ['two breaks', '<br><br>'],
        ['no break', ''],
        [
          'generated ::before content',
          '<span data-before="&quot;x&quot;"><br></span>',
        ],
        [
          'generated ::after content',
          '<span data-after="&quot;x&quot;"><br></span>',
        ],
      ] as const)('refuses %s', async (_, contents) => {
        wrappedLine(block.replace('<br>', contents))
        expect(await readCaretHere()).toEqual(refusal)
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
