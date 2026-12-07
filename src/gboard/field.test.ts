// @vitest-environment jsdom
import {afterEach, expect, test} from 'vitest'
import {connectJar} from '../page.ts'
import {FIELD_FOCUSED, FIELD_RECT, FOCUS_FIELD} from './field.ts'

let disconnect: (() => void) | undefined

afterEach(() => {
  disconnect?.()
  disconnect = undefined
})

function connect(options: Parameters<typeof connectJar>[0]): void {
  disconnect = connectJar(options)
}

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
      innerHeight: 768,
      screenHeight: 0,
    },
    minHeight: '50vh',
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
