// @vitest-environment jsdom
import {afterEach, describe, expect, test} from 'vitest'
import {connectJar} from '../page.ts'
import {focusField, readyField} from './field.ts'

let disconnect: (() => void) | undefined

afterEach(() => {
  disconnect?.()
  disconnect = undefined
  document.body.innerHTML = ''
})

function connect(options: Parameters<typeof connectJar>[0]): void {
  disconnect = connectJar(options)
}

describe(readyField.name, () => {
  test('iOS waits for the page to connect', () => {
    document.body.innerHTML = '<textarea>foo</textarea>'

    expect(readyField()).toEqual(null)
  })

  test('iOS finds the field the page connected', () => {
    document.body.innerHTML =
      '<textarea>foo</textarea><input type="text" value="bar" />'
    const field = document.querySelector('input')!
    connect({getText: () => field.value, field})

    expect(readyField()).toEqual(field)
  })

  test('iOS waits again after the page disconnects', () => {
    document.body.innerHTML = '<textarea>foo</textarea>'
    const field = document.querySelector('textarea')!
    connect({getText: () => field.value, field})
    disconnect!()

    expect(readyField()).toEqual(null)
  })
})

test('iOS focus returns true for a textarea before WebDriver serializes it', () => {
  document.body.innerHTML = '<textarea>foo</textarea>'
  const field = document.querySelector('textarea')!
  connect({getText: () => field.value, field})

  expect(new Function(focusField)()).toEqual(true)
  expect(document.activeElement).toEqual(field)
  expect([field.selectionStart, field.selectionEnd]).toEqual([3, 3])
})

test('iOS focus returns false before the page connects', () => {
  document.body.innerHTML = '<textarea>foo</textarea>'

  expect(new Function(focusField)()).toEqual(false)
})

test('iOS focus returns true for a text input', () => {
  document.body.innerHTML = '<input type="text" value="foo" />'
  const field = document.querySelector('input')!
  connect({getText: () => field.value, field})

  expect(new Function(focusField)()).toEqual(true)
  expect(document.activeElement).toEqual(field)
  expect([field.selectionStart, field.selectionEnd]).toEqual([3, 3])
})

test('iOS focus returns true for a contenteditable', () => {
  document.body.innerHTML = '<div contenteditable="true" tabindex="0">foo</div>'
  const field = document.querySelector('div')!
  connect({getText: () => field.textContent, field})

  expect(new Function(focusField)()).toEqual(true)
  expect(document.activeElement).toEqual(field)
  expect(window.getSelection()?.isCollapsed).toEqual(true)
  expect(window.getSelection()?.anchorOffset).toEqual(1)
})
