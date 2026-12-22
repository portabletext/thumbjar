import type {Bridge} from './bridge.ts'
import {pageTimeline} from './page-timeline.ts'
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
  /** Record events and step boundaries in a local `timeline.jsonl` during driven interactions. */
  timeline?: boolean
  /** Named handlers a test calls on the page, each awaited. A call without args passes `null`. */
  actions?: Record<string, (args: Json) => void | Promise<void>>
}

const EVENT_TYPES = [
  'keydown',
  'keyup',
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

// Trusted touches in a connected field that the browser cancelled instead, each counted by its
// `pointercancel`: Chrome on Android cancels a long press once it selects the word, and raises no `pointerup`.
let touchCancels = 0

// The settle watch the touch steps wait on. Once the native touch has returned, the driver takes a mark with the
// bridge's `settle()`, and the page answers that mark from `settled()` once it has rendered `SETTLE_FRAMES`
// frames in a row, all after the mark, with no trusted `selectionchange` and no touch ending among them. Each
// mark, each trusted `selectionchange` and each counted touch ending starts the count of quiet frames again, so
// frames the page rendered before the mark, while the finger was still down, never count toward it.
let marked = 0
let settled = 0
let quietFrames = 0
let settling = false

/**
 * Frames in a row the page renders with no `selectionchange`, after the driver's mark, before it answers the mark
 * as settled. This is an observed quiet period in the page's own frames, not a signal from the browser that the
 * touch is done: a selection change that comes later than this is recorded by the next step's read. On the P0
 * devices the last trusted `selectionchange` came at most 28 ms after the touch ended (iOS; Android within 4 ms),
 * under two frames at 60 frames a second, and none came at all when the caret was already where the touch put it.
 */
const SETTLE_FRAMES = 3

/** Start the count of quiet frames again, and render frames while a mark waits to settle. */
function restartQuiet() {
  quietFrames = 0
  if (settling || settled >= marked) {
    return
  }
  settling = true
  const frame = () => {
    quietFrames += 1
    if (quietFrames < SETTLE_FRAMES) {
      requestAnimationFrame(frame)
      return
    }
    settling = false
    settled = marked
  }
  requestAnimationFrame(frame)
}

/**
 * Connect the page to the jar: the jar types into `field`, reads the page's text, state and recorded
 * input events at each step, and calls the page's actions. Call it once the field is in the document,
 * and call the `disconnect` it returns when the field goes away. A page that re-mounts its field calls
 * `disconnect` and then connects the new field, and the jar waits for it to connect again.
 *
 * Connecting again before `disconnect` throws, so a missing cleanup fails loudly instead of leaving the
 * jar reading an old field.
 *
 * The jar records `keydown`, `keyup`, `beforeinput`, `input` and composition events with the field's
 * text and selection at each event, in one record for the page that each connection adds to. A field's
 * text is its `value` for a `textarea` or an `input` and its `textContent` otherwise. It records the
 * events its listener on the field sees: a listener on an ancestor that stops one while capturing, or
 * one on the field that stops it before the jar's listener runs, hides it from the record.
 * Both key events carry `code` and `repeat` as reported by the browser. The jar neither pairs key
 * events nor waits for a release.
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
  timeline = false,
}: ConnectJarOptions): () => void {
  const host = window as {__thumbjar?: Bridge}
  if (host.__thumbjar !== undefined) {
    throw new Error('this page is already connected to the jar')
  }
  const recording = timeline
    ? pageTimeline({
        markup: () => field.innerHTML,
        live: () => fieldText(field),
        selection: () => fieldSelection(field),
        focused: () => field.contains(document.activeElement),
        model: getText,
        ...(getState && {state: getState}),
      })
    : undefined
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
      if (type === 'keydown' || type === 'keyup') {
        const key = event instanceof KeyboardEvent ? event : undefined
        entry.key = read(() => key?.key)
        entry.code = read(() => key?.code)
        entry.keyCode = read(() => key?.keyCode)
        entry.shiftKey = read(() => key?.shiftKey)
        entry.repeat = read(() => key?.repeat)
        entry.isComposing = read(() => key?.isComposing)
        entry.cancelable = read(() => event.cancelable)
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
      }
      if (type === 'keydown' || type === 'beforeinput' || type === 'input') {
        // Trusted events run microtask checkpoints between listeners; a timer waits for the whole dispatch.
        setTimeout(() => {
          entry.defaultPrevented = read(() => event.defaultPrevented)
        }, 0)
      }
      events.push(entry)
      recording?.event(entry, event.isTrusted, events.length - 1)
    }
    field.addEventListener(type, listener)
    return [type, listener] as const
  })
  let watched: Element | undefined
  let identity = 0
  let arrived = false
  const onPointerDown = (event: PointerEvent) => {
    if (
      event.isTrusted &&
      event.target instanceof Node &&
      watched?.contains(event.target)
    ) {
      arrived = true
    }
  }
  document.addEventListener('pointerdown', onPointerDown, {
    capture: true,
    passive: true,
  })
  const inField = (event: PointerEvent) =>
    event.isTrusted &&
    event.pointerType === 'touch' &&
    event.target instanceof Node &&
    field.contains(event.target)
  const onTouchEnd = (event: PointerEvent) => {
    if (inField(event)) {
      touchEnds += 1
      restartQuiet()
    }
  }
  const onTouchCancel = (event: PointerEvent) => {
    if (inField(event)) {
      touchCancels += 1
      restartQuiet()
    }
  }
  const onSelectionChange = (event: Event) => {
    if (event.isTrusted) {
      restartQuiet()
    }
  }
  // Not logged: the touch steps wait on them, and a test never sees them.
  field.addEventListener('pointerup', onTouchEnd, {
    capture: true,
    passive: true,
  })
  field.addEventListener('pointercancel', onTouchCancel, {
    capture: true,
    passive: true,
  })
  document.addEventListener('selectionchange', onSelectionChange, {
    passive: true,
  })
  const bridge: Bridge = {
    ...(recording && {timeline: recording.read}),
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
    watchPageTarget: (element) => {
      if (watched !== element) {
        watched = element
        identity += 1
      }
      arrived = false
      return identity
    },
    pageArrival: () => arrived,
    touchEnds: () => touchEnds,
    touchCancels: () => touchCancels,
    settle: () => {
      marked += 1
      restartQuiet()
      return marked
    },
    settled: () => settled,
  }
  host.__thumbjar = bridge
  return () => {
    for (const [type, listener] of listeners) {
      field.removeEventListener(type, listener)
    }
    field.removeEventListener('pointerup', onTouchEnd, {capture: true})
    field.removeEventListener('pointercancel', onTouchCancel, {capture: true})
    document.removeEventListener('pointerdown', onPointerDown, {capture: true})
    document.removeEventListener('selectionchange', onSelectionChange)
    if (host.__thumbjar === bridge) {
      recording?.disconnect()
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
