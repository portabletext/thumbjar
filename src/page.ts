import type {Bridge} from './bridge.ts'
import type {Json} from './steps.ts'

export type {Json} from './steps.ts'

/**
 * What `connectJar` takes: the field the keyboard types into, how to read the page's text and optional
 * state, and the actions a test calls.
 *
 * @public
 */
export type ConnectJarOptions = {
  /** The field the keyboard types into: a `textarea`, a text `input` or a `contenteditable` element. */
  field: HTMLElement
  /** The page's text, read at each step. For an editor with its own model, its text, not the DOM's. */
  getText: () => string | null
  /** Optional JSON state read at each step. Its exceptions fail the step. */
  getState?: () => Json
  /** Named handlers a test calls on the page, each awaited. A call without args passes `null`. */
  actions?: Record<string, (args: Json) => void | Promise<void>>
}

const EVENT_TYPES = [
  'beforeinput',
  'input',
  'compositionstart',
  'compositionupdate',
  'compositionend',
]

// One log for the page's lifetime, so the events of a field the page re-mounts follow those of the field
// before it, as the jar reads them by position.
const events: Array<Record<string, unknown>> = []

// Trusted touches that ended in a connected field, for the page's lifetime as the log is, so a field the page
// re-mounts between a tap and the jar's read still counts it. Each is counted by its `pointerup`, which
// Chrome and Safari both raise once per touch; the touch's `touchend` is not counted, so a late one cannot
// count it twice, and two quick touches are two.
let touchEnds = 0

/**
 * Connect the page to the jar: the jar types into `field`, reads the page's text, state and recorded
 * input events at each step, and calls the page's actions. Call it once the field is in the document,
 * and call the `disconnect` it returns when the field goes away. A page that re-mounts its field calls
 * `disconnect` and then connects the new field, and the jar waits for it to connect again.
 *
 * Connecting again before `disconnect` throws, so a missing cleanup fails loudly instead of leaving the
 * jar reading an old field.
 *
 * The jar records the field's `beforeinput`, `input` and composition events with the field's text and
 * selection at each event, in one record for the page that each connection adds to. A field's text is its `value` for a `textarea` or an `input` and its
 * `textContent` otherwise.
 *
 * The page sets up the field's starting text itself, when it loads or in an action, and then leaves the
 * field to the keyboard. A page that controls it, writing its `value` back from its own state on each
 * input the way a React `value` prop does, restarts Gboard's composition: it nested 7 of 8 Japanese
 * compositions on a `textarea`.
 *
 * @example
 * ```ts
 * import {connectJar} from 'thumbjar/page'
 *
 * const field = document.querySelector<HTMLElement>('[contenteditable]')!
 *
 * const disconnect = connectJar({
 *   field,
 *   getText: () => field.textContent,
 *   getState: () => ({length: field.textContent?.length ?? 0}),
 *   actions: {
 *     load: (text) => {
 *       field.textContent = String(text)
 *       // Put the caret after the text, where the keyboard types next.
 *       getSelection()?.selectAllChildren(field)
 *       getSelection()?.collapseToEnd()
 *     },
 *   },
 * })
 * ```
 *
 * @returns `disconnect`, which removes the listeners `connectJar` added and disconnects the page from
 * the jar.
 *
 * @public
 */
export function connectJar({
  field,
  getText,
  getState,
  actions = {},
}: ConnectJarOptions): () => void {
  const host = window as {__thumbjar?: Bridge}
  if (host.__thumbjar !== undefined) {
    throw new Error('this page is already connected to the jar')
  }
  const listeners = EVENT_TYPES.map((type) => {
    const listener = (event: Event) => {
      const entry: Record<string, unknown> = {
        type,
        inputType: read(() =>
          event instanceof InputEvent ? event.inputType : undefined,
        ),
        data: read(() =>
          event instanceof InputEvent || event instanceof CompositionEvent
            ? event.data
            : undefined,
        ),
        text: read(() => fieldText(field)),
        selection: read(() => fieldSelection(field)),
      }
      if (type === 'beforeinput' || type === 'input') {
        entry.isComposing = read(() =>
          event instanceof InputEvent ? event.isComposing : undefined,
        )
        entry.cancelable = read(() => event.cancelable)
        const targetRanges = read(() => {
          const getTargetRanges =
            event instanceof InputEvent ? event.getTargetRanges : undefined
          if (typeof getTargetRanges !== 'function') {
            return undefined
          }
          return Array.from(getTargetRanges.call(event), (range) =>
            read(() => {
              const start = fieldOffset(
                field,
                range.startContainer,
                range.startOffset,
              )
              const end = fieldOffset(
                field,
                range.endContainer,
                range.endOffset,
              )
              return start === null || end === null ? null : {start, end}
            }),
          )
        })
        if (targetRanges !== undefined) {
          entry.targetRanges = targetRanges
        }
        // Trusted events run microtask checkpoints between listeners; a timer waits for the whole dispatch.
        setTimeout(() => {
          entry.defaultPrevented = read(() => event.defaultPrevented)
        }, 0)
      }
      events.push(entry)
    }
    field.addEventListener(type, listener)
    return [type, listener] as const
  })
  const onTouchEnd = (event: PointerEvent) => {
    if (
      event.isTrusted &&
      event.pointerType === 'touch' &&
      event.target instanceof Node &&
      field.contains(event.target)
    ) {
      touchEnds += 1
    }
  }
  // Not logged: the caret tap waits for it, and a test never sees it.
  field.addEventListener('pointerup', onTouchEnd, {
    capture: true,
    passive: true,
  })
  const bridge: Bridge = {
    state: () => ({
      text: getText(),
      events,
      ...(getState ? {state: getState()} : {}),
    }),
    action: async (name, args) => {
      if (!Object.hasOwn(actions, name)) {
        throw new Error(`Unknown page action: ${name}`)
      }
      await actions[name]!(args ?? null)
    },
    field: () => field,
    selection: () => {
      const selection = fieldSelection(field)
      return selection ? {text: fieldText(field), ...selection} : null
    },
    touchEnds: () => touchEnds,
  }
  host.__thumbjar = bridge
  return () => {
    for (const [type, listener] of listeners) {
      field.removeEventListener(type, listener)
    }
    field.removeEventListener('pointerup', onTouchEnd, {capture: true})
    if (host.__thumbjar === bridge) {
      delete host.__thumbjar
    }
  }
}

function read<Value>(getValue: () => Value): Value | null {
  try {
    return getValue()
  } catch {
    return null
  }
}

function fieldSelection(field: HTMLElement) {
  if (
    field instanceof HTMLTextAreaElement ||
    field instanceof HTMLInputElement
  ) {
    const backward = field.selectionDirection === 'backward'
    return {
      anchor: backward ? field.selectionEnd : field.selectionStart,
      focus: backward ? field.selectionStart : field.selectionEnd,
    }
  }
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount) {
    return null
  }
  const anchor = fieldOffset(
    field,
    selection.anchorNode,
    selection.anchorOffset,
  )
  const focus = fieldOffset(field, selection.focusNode, selection.focusOffset)
  return anchor === null || focus === null ? null : {anchor, focus}
}

function fieldOffset(
  field: HTMLElement,
  node: Node | null,
  offset: number,
): number | null {
  if (!node || !field.contains(node)) {
    return null
  }
  const range = document.createRange()
  range.setStart(field, 0)
  range.setEnd(node, offset)
  return range.toString().length
}

function fieldText(field: HTMLElement): string | null {
  if (
    field instanceof HTMLTextAreaElement ||
    field instanceof HTMLInputElement
  ) {
    return field.value
  }
  return field.textContent
}
