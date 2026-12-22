// @vitest-environment jsdom
import {afterEach, expect, test, vi} from 'vitest'
import {CaretCaseError} from '../caret.ts'
import {connectJar} from '../page.ts'
import {
  FIELD_FOCUSED,
  FIELD_RECT,
  FOCUS_FIELD,
  fieldPoint,
  type FieldRect,
} from './field.ts'

let disconnect: (() => void) | undefined

afterEach(() => {
  vi.unstubAllGlobals()
  disconnect?.()
  disconnect = undefined
})

function connect(options: Parameters<typeof connectJar>[0]): void {
  disconnect = connectJar(options)
}

test('measuring the field leaves its authored inline style untouched', () => {
  document.body.innerHTML =
    '<textarea style="min-height: 12px; max-height: 30px"></textarea>'
  const field = document.querySelector('textarea')!
  connect({getText: () => field.value, field})
  const style = field.getAttribute('style')
  evaluate(FIELD_RECT)
  expect(field.getAttribute('style')).toBe(style)
})

test('the viewport starts at the visual viewport page offset less the scroll, not at its offsets, and carries its scale', () => {
  document.body.innerHTML = '<textarea></textarea>'
  const field = document.querySelector('textarea')!
  connect({getText: () => field.value, field})
  vi.stubGlobal('scrollX', 12)
  vi.stubGlobal('scrollY', 280)
  vi.stubGlobal('visualViewport', {
    pageLeft: 52,
    pageTop: 300,
    offsetLeft: 7,
    offsetTop: 99,
    scale: 1.5,
  })

  expect(evaluate(FIELD_RECT)).toEqual({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    devicePixelRatio: 1,
    viewportLeft: 40,
    viewportTop: 20,
    scale: 1.5,
  })
})

test('without a visual viewport the viewport starts at 0,0 at scale 1', () => {
  document.body.innerHTML = '<textarea></textarea>'
  const field = document.querySelector('textarea')!
  connect({getText: () => field.value, field})
  vi.stubGlobal('scrollX', 12)
  vi.stubGlobal('scrollY', 280)
  vi.stubGlobal('visualViewport', undefined)

  expect(evaluate(FIELD_RECT)).toEqual({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    devicePixelRatio: 1,
    viewportLeft: 0,
    viewportTop: 0,
    scale: 1,
  })
})

const measured: FieldRect = {
  x: 110,
  y: 60,
  width: 200,
  height: 30,
  devicePixelRatio: 2,
  viewportLeft: 0,
  viewportTop: 0,
  scale: 1,
}
const frame = {
  webView: {left: 0, top: 275, right: 1080, bottom: 2338},
  editables: [],
  webViewIsViewport: true,
}

/** What `fieldPoint` throws for `field` and `frame`, as its message and whether it is a mistake in the case. */
function refusal(
  field: FieldRect,
  frame: Parameters<typeof fieldPoint>[1],
  userField: boolean,
) {
  const error = (() => {
    try {
      fieldPoint(field, frame, userField)
    } catch (thrown) {
      return thrown as Error
    }
    throw new Error('fieldPoint did not throw')
  })()
  return {
    message: error.message,
    caseMistake: error instanceof CaretCaseError,
  }
}

test('fieldPoint refuses an undersized user field as a mistake in the case, and an undersized scratch field as a driver fault', () => {
  const small = {...measured, height: 0.5}
  expect([refusal(small, frame, true), refusal(small, frame, false)]).toEqual([
    {
      message:
        'the field tap was refused: the field has no area to tap, so give it a size of at least one CSS pixel each way',
      caseMistake: true,
    },
    {
      message:
        'the scratch field has no area to tap, so the driver cannot reset the keyboard',
      caseMistake: false,
    },
  ])
})

test('fieldPoint with no web view in the hierarchy is a driver fault, user field or not', () => {
  const none = {editables: [], webViewIsViewport: true}
  expect([
    refusal(measured, none, true),
    refusal(measured, none, false),
  ]).toEqual([
    {message: 'the native hierarchy has no web view', caseMistake: false},
    {message: 'the native hierarchy has no web view', caseMistake: false},
  ])
})

test('the driver taps and focuses the textarea the page names, with the caret after its text', () => {
  document.body.innerHTML =
    '<div contenteditable="true"></div><textarea>foo</textarea>'
  document.querySelector('div')!.getBoundingClientRect = () =>
    new DOMRect(0, 0, 10, 10)
  const field = document.querySelector('textarea')!
  field.getBoundingClientRect = () => new DOMRect(10, 20, 200, 80)
  connect({getText: () => field.value, field})

  const rect = evaluate(FIELD_RECT)
  const focusedBefore = evaluate(FIELD_FOCUSED)
  evaluate(FOCUS_FIELD)

  expect({
    rect,
    minHeight: field.style.minHeight,
    focusedBefore,
    focused: evaluate(FIELD_FOCUSED),
    activeElement: document.activeElement,
    selection: [field.selectionStart, field.selectionEnd],
  }).toEqual({
    rect: {
      x: 110,
      y: 60,
      devicePixelRatio: 1,
      width: 200,
      height: 80,
      viewportLeft: 0,
      viewportTop: 0,
      scale: 1,
    },
    minHeight: '',
    focusedBefore: false,
    focused: true,
    activeElement: field,
    selection: [3, 3],
  })
})

test('the driver focuses a text input the page names', () => {
  document.body.innerHTML =
    '<div contenteditable="true"></div><input type="text" value="foo" />'
  const field = document.querySelector('input')!
  connect({getText: () => field.value, field})

  evaluate(FOCUS_FIELD)

  expect({
    focused: evaluate(FIELD_FOCUSED),
    activeElement: document.activeElement,
    selection: [field.selectionStart, field.selectionEnd],
  }).toEqual({focused: true, activeElement: field, selection: [3, 3]})
})

test('before the page connects, the field expressions find no field instead of throwing', () => {
  document.body.innerHTML = '<textarea>foo</textarea>'

  expect([
    evaluate(FIELD_RECT),
    evaluate(FOCUS_FIELD),
    evaluate(FIELD_FOCUSED),
  ]).toEqual([null, null, false])
})

test('the field is not focused while another input has focus', () => {
  document.body.innerHTML = '<textarea>foo</textarea><input value="bar" />'
  const field = document.querySelector('textarea')!
  connect({getText: () => field.value, field})

  document.querySelector('input')!.focus()

  expect(evaluate(FIELD_FOCUSED)).toEqual(false)
})

test('the contenteditable is focused while an element inside it has focus', () => {
  document.body.innerHTML =
    '<div contenteditable="true"><p tabindex="0">foo</p></div>'
  const field = document.querySelector('div')!
  connect({getText: () => field.textContent, field})

  document.querySelector('p')!.focus()

  expect(evaluate(FIELD_FOCUSED)).toEqual(true)
})

test('after the page disconnects, the field expressions find no field instead of throwing', () => {
  document.body.innerHTML = '<textarea>foo</textarea>'
  const field = document.querySelector('textarea')!
  connect({getText: () => field.value, field})
  disconnect!()

  expect([
    evaluate(FIELD_RECT),
    evaluate(FOCUS_FIELD),
    evaluate(FIELD_FOCUSED),
  ]).toEqual([null, null, false])
})

// The driver sends each expression to the page over CDP, where it runs as a script.
function evaluate(expression: string): unknown {
  return new Function(`return ${expression}`)()
}
