/// <reference lib="dom" />
// The page side of the caret tap: one read, in the page, of where the field's caret is and whether a finger
// may go there. It runs in Chrome over the DevTools Protocol and in Safari over WebDriver, both of which take
// it as source text, so it uses nothing from outside its own body.

import type {Bridge} from './bridge.ts'

/** A rectangle in CSS pixels of the layout viewport, as `getBoundingClientRect` answers. */
export type ClientRect = {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * What the page says about its caret: why a finger may not go there, or where it is. A refusal's `caseMistake`
 * says it is a mistake in the case, which a test author fixes, rather than a limit of the driver's.
 */
export type CaretRead =
  | {refused: string; caseMistake: boolean}
  | {
      /**
       * The field's text and its selection in UTF-16 offsets, as the bridge's `selection()` answers: the
       * selection the tap must leave as it is.
       */
      selection: {text: string | null; anchor: number; focus: number}
      /** The caret as a line: its x and the top and bottom of its line, in client pixels. */
      caret: {x: number; top: number; bottom: number}
      /** The field's border box, in client pixels. */
      field: ClientRect
      /**
       * The visual viewport in client pixels, and its scale. Its position is `pageLeft`/`pageTop` less the
       * scroll, not `offsetLeft`/`offsetTop`: with the keyboard open, iOS Safari answered an `offsetTop` of 337
       * while client rectangles kept starting at the top of the visible area.
       */
      viewport: ClientRect & {scale: number}
      /** CSS pixels to device pixels, which are Android's screen units. */
      devicePixelRatio: number
      /** What is at the caret, when it is not the field or something in it. */
      coveredBy?: string
      /** The bridge's count of trusted touch ends in the field, before the tap. */
      touchEnds: number
    }

/**
 * Read the caret of the field the page connected, or answer `null` while the page is not connected. It reads
 * the caret's rectangle from the selection's own collapsed range and never changes the selection.
 *
 * A collapsed range can have no rectangle, as Safari's has none at the edge of a text node. The caret is then
 * placed only on an empty line, at the start of the line's content box in its direction: its left edge when
 * it runs left to right, its right edge when it runs right to left, as long as the line's text starts there.
 * Anywhere else the caret's edge depends on bidi text, padding and nested inline boxes the page cannot see
 * from beside it, so the read refuses.
 */
export function readCaret(): CaretRead | null {
  const bridge = (window as {__thumbjar?: Bridge}).__thumbjar
  if (bridge === undefined) {
    return null
  }
  if (typeof bridge.touchEnds !== 'function') {
    return {
      refused:
        "the page's `thumbjar/page` is older than the driver and does not count touches, so the tap's arrival could not be seen",
      caseMistake: true,
    }
  }
  const field = bridge.field()
  if (
    field instanceof HTMLInputElement ||
    field instanceof HTMLTextAreaElement
  ) {
    return {
      refused: `the field is ${field instanceof HTMLInputElement ? 'an `input`' : 'a `textarea`'}, and only a \`contenteditable\` field has a caret the page can measure`,
      caseMistake: true,
    }
  }
  const selection = getSelection()
  const offsets = bridge.selection()
  if (
    selection === null ||
    selection.rangeCount === 0 ||
    offsets === null ||
    offsets.anchor === null ||
    offsets.focus === null
  ) {
    return {refused: 'the field has no caret in it', caseMistake: true}
  }
  if (offsets.anchor !== offsets.focus) {
    return {
      refused: `text is selected (${offsets.anchor} to ${offsets.focus} in UTF-16 offsets), so there is no caret to tap`,
      caseMistake: true,
    }
  }
  const range = selection.getRangeAt(0)
  const caret = rangeCaret(range)
  if (caret === undefined) {
    return {
      refused:
        'the caret has no rectangle on the page, and it is not on an empty line, whose start the driver could place instead',
      caseMistake: false,
    }
  }
  const box = field.getBoundingClientRect()
  const visual = window.visualViewport ?? null
  const viewport =
    visual === null
      ? {left: 0, top: 0, width: innerWidth, height: innerHeight, scale: 1}
      : {
          left: visual.pageLeft - scrollX,
          top: visual.pageTop - scrollY,
          width: visual.width,
          height: visual.height,
          scale: visual.scale,
        }
  const hit = document.elementFromPoint(caret.x, (caret.top + caret.bottom) / 2)
  return {
    selection: {
      text: offsets.text,
      anchor: offsets.anchor,
      focus: offsets.focus,
    },
    caret,
    field: {left: box.left, top: box.top, right: box.right, bottom: box.bottom},
    viewport: {
      left: viewport.left,
      top: viewport.top,
      right: viewport.left + viewport.width,
      bottom: viewport.top + viewport.height,
      scale: viewport.scale,
    },
    devicePixelRatio,
    ...(hit !== null && field.contains(hit) ? {} : {coveredBy: describe(hit)}),
    touchEnds: bridge.touchEnds(),
  }

  function rangeCaret(collapsed: Range) {
    const own = measured(collapsed) ?? measured(inText(collapsed))
    if (own !== undefined) {
      return own
    }
    const container = collapsed.startContainer
    const line =
      container instanceof Text && container.length === 0
        ? container.parentElement
        : container
    return line instanceof Element && emptyLine(line)
      ? lineStart(line)
      : undefined
  }

  /** The caret a collapsed range has a rectangle for, the browser's own measurement of that point. */
  function measured(collapsed: Range | undefined) {
    const own =
      collapsed === undefined
        ? undefined
        : [...collapsed.getClientRects()].find((rect) => rect.height > 0)
    return own === undefined
      ? undefined
      : {x: own.left, top: own.top, bottom: own.bottom}
  }

  /**
   * The same point as a collapsed range between an element's children, inside the text node beside it: the end
   * of the text before it, or else the start of the text after it. Chrome measures no rectangle between
   * children, where a script's `collapseToEnd` leaves the caret, but measures the same point inside the text.
   */
  function inText(collapsed: Range) {
    const container = collapsed.startContainer
    if (container instanceof Text) {
      return undefined
    }
    const before = container.childNodes[collapsed.startOffset - 1]
    const after = container.childNodes[collapsed.startOffset]
    const range = document.createRange()
    if (before instanceof Text && before.length > 0) {
      range.setStart(before, before.length)
    } else if (after instanceof Text && after.length > 0) {
      range.setStart(after, 0)
    } else {
      return undefined
    }
    return range
  }

  /** Whether `element` is a line with no text, holding nothing or only a `br`, as an empty line does. */
  function emptyLine(element: Element) {
    const display = getComputedStyle(element).display
    return (
      display !== 'inline' &&
      display !== 'contents' &&
      element.textContent === '' &&
      [...element.children].every((child) => child instanceof HTMLBRElement)
    )
  }

  /**
   * The start of an empty line's content box in its direction, or `undefined` when its text does not start
   * there, as on a centred line.
   */
  function lineStart(line: Element) {
    const style = getComputedStyle(line)
    const rtl = style.direction === 'rtl'
    const align = style.textAlign
    if (!['', 'start', 'justify', rtl ? 'right' : 'left'].includes(align)) {
      return undefined
    }
    const rect = line.getBoundingClientRect()
    const px = (value: string) => Number.parseFloat(value) || 0
    const top = rect.top + px(style.borderTopWidth) + px(style.paddingTop)
    const bottom =
      rect.bottom - px(style.borderBottomWidth) - px(style.paddingBottom)
    if (bottom <= top) {
      return undefined
    }
    return {
      x: rtl
        ? rect.right - px(style.borderRightWidth) - px(style.paddingRight)
        : rect.left + px(style.borderLeftWidth) + px(style.paddingLeft),
      top,
      bottom,
    }
  }

  function describe(node: Element | null) {
    if (node === null) {
      return 'nothing on the page'
    }
    return `<${node.tagName.toLowerCase()}${node.id ? ` id="${node.id}"` : ''}>`
  }
}
