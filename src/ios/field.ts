/// <reference lib="dom" />
import type {Bridge} from '../bridge.ts'
import {FOCUS_FIELD} from '../gboard/field.ts'

// `FOCUS_FIELD` returns `undefined` on success and WebDriver serializes that as `null`, so compare in the page.
export const focusField = `const result = ${FOCUS_FIELD}; return result === 'timeline' ? result : result !== null`

/** The field the page connected, or `null` before it calls `connectJar`. Runs in Safari, so it reads the bridge itself. */
export function readyField(): HTMLElement | null {
  return (window as {__thumbjar?: Bridge}).__thumbjar?.field() ?? null
}
