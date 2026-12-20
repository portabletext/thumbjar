/// <reference lib="dom" />
// The page side of a touch on the field: one read, in the page, of where the finger goes, the field's caret or
// the middle of one grapheme of its text, and whether it may go there. It runs in Chrome over the DevTools
// Protocol and in Safari over WebDriver, both of which take it as source text, so it uses nothing from outside
// its own body.

import type {Bridge} from './bridge.ts'

/** A rectangle in CSS pixels of the layout viewport, as `getBoundingClientRect` answers. */
export type ClientRect = {
  left: number
  top: number
  right: number
  bottom: number
}

/** Where a finger may go, which every read answers beside its target. */
type Placement = {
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
  /** What is at the target's middle, when it is not the field or something in it. */
  coveredBy?: string
}

/** A refusal. Its `caseMistake` says it is a mistake in the case, which a test author fixes, rather than a limit of the driver's. */
type Refusal = {refused: string; caseMistake: boolean}

/** A vertical line in client pixels: its x and its top and bottom. The finger goes to its middle. */
export type TargetLine = {x: number; top: number; bottom: number}

/** What the page says about its caret: why a finger may not go there, or where it is. */
export type CaretRead =
  | Refusal
  | (Placement & {
      /**
       * The field's text and its selection in UTF-16 offsets, as the bridge's `selection()` answers: the
       * selection the tap must leave as it is.
       */
      selection: {text: string | null; anchor: number; focus: number}
      /** The caret as a line: its x and the top and bottom of its line, in client pixels. */
      caret: TargetLine
      /** The bridge's count of trusted touch ends in the field, before the tap. */
      touchEnds: number
    })

/**
 * The bridge's counts of the trusted touches that ended in the field, by a `pointerup` and by a `pointercancel`,
 * and the latest settle mark after which the page rendered its quiet frames.
 */
export type Touches = {ends: number; cancels: number; settled: number}

/** What the page says about one grapheme of the field's text: why a finger may not go there, or where it is. */
export type GlyphRead =
  | Refusal
  | (Placement & {
      /** The field's text and its selection in UTF-16 offsets, or `null` when the selection is outside the field. */
      selection: {text: string | null; anchor: number; focus: number} | null
      /** The grapheme. */
      grapheme: string
      /** The line through the middle of the grapheme's rectangle, from its top to its bottom, in client pixels. */
      glyph: TargetLine
      /** The bridge's counts of touches before the touch. */
      touches: Touches
    })

/**
 * Read where a finger goes in the field the page connected, or answer `null` while the page is not connected:
 * its caret when `at` is `null`, else the middle of grapheme `at` of the field's text. It never changes the
 * selection.
 *
 * The caret's rectangle comes from the selection's own collapsed range. A collapsed range can have no
 * rectangle, as Safari's has none at the edge of a text node. The caret is then placed only on an empty line,
 * at the start of the line's content box in its direction: its left edge when it runs left to right, its right
 * edge when it runs right to left, as long as the line's text starts there. Anywhere else the caret's edge
 * depends on bidi text, padding and nested inline boxes the page cannot see from beside it, so the read
 * refuses.
 *
 * A grapheme's rectangle comes from a range over its UTF-16 span in the field's text nodes, counted as the
 * bridge's `selection()` counts them. A grapheme with no rectangle, or drawn in more than one, as one split
 * across two lines is, has no one middle, so the read refuses it rather than pick one.
 */
export function readTarget(
  at: number | null | string,
): CaretRead | GlyphRead | null {
  const bridge = (window as {__thumbjar?: Bridge}).__thumbjar
  if (bridge === undefined) {
    return null
  }
  if (
    typeof bridge.touchEnds !== 'function' ||
    (at !== null &&
      (typeof bridge.touchCancels !== 'function' ||
        typeof bridge.settle !== 'function' ||
        typeof bridge.settled !== 'function'))
  ) {
    return {
      refused:
        at === null
          ? "the page's `thumbjar/page` is older than the driver and does not count touches, so the tap's arrival could not be seen"
          : "the page's `thumbjar/page` is older than the driver and does not count touches, so the touch's arrival could not be seen",
      caseMistake: true,
    }
  }
  const field = bridge.field()
  if (
    field instanceof HTMLInputElement ||
    field instanceof HTMLTextAreaElement
  ) {
    const kind =
      field instanceof HTMLInputElement ? 'an `input`' : 'a `textarea`'
    return {
      refused:
        at === null
          ? `the field is ${kind}, and only a \`contenteditable\` field has a caret the page can measure`
          : `the field is ${kind}, and only a \`contenteditable\` field has text the page can measure`,
      caseMistake: true,
    }
  }
  const offsets = bridge.selection()
  if (typeof at === 'string') {
    let expected: Element = field
    let glyph: TargetLine
    if (at === 'selectionStart' || at === 'selectionEnd') {
      const selection = getSelection()
      if (
        !offsets ||
        offsets.anchor == null ||
        offsets.focus == null ||
        !selection?.rangeCount ||
        selection.isCollapsed
      )
        return {refused: 'no field selection', caseMistake: true}
      const edge = selection.getRangeAt(0).cloneRange()
      edge.collapse(at === 'selectionStart')
      const rect = measured(edge) ?? measured(inText(edge))
      if (!rect) return {refused: 'no collapsed edge rect', caseMistake: false}
      const height = at === 'selectionEnd' ? rect.bottom + 5 : rect.top - 5
      glyph = {x: rect.x, top: height, bottom: height}
      expected = document.documentElement
    } else {
      const button = document.querySelector(at)
      if (!button || field.contains(button) || !button.getClientRects().length)
        return {refused: 'no visible toolbar target', caseMistake: true}
      expected = button
      const rect = button.getBoundingClientRect()
      glyph = {
        x: (rect.left + rect.right) / 2,
        top: rect.top,
        bottom: rect.bottom,
      }
    }
    return {
      glyph,
      grapheme: at,
      selection: null,
      touches: {
        ends: bridge.touchEnds(),
        cancels: bridge.touchCancels(),
        settled: bridge.settled(),
      },
      ...placement(glyph, expected),
    }
  }
  if (at !== null) {
    return readGlyph(at)
  }
  const selection = getSelection()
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
  return {
    selection: {
      text: offsets.text,
      anchor: offsets.anchor,
      focus: offsets.focus,
    },
    caret,
    ...placement(caret),
    touchEnds: bridge.touchEnds(),
  }

  /** The grapheme `index` of the field's text, as a line through the middle of its one rectangle. */
  function readGlyph(index: number): GlyphRead {
    const text = field.textContent ?? ''
    const graphemes = [
      ...new Intl.Segmenter(undefined, {granularity: 'grapheme'}).segment(text),
    ]
    const segment = graphemes[index]
    if (segment === undefined) {
      return {
        refused: `the field's text has ${graphemes.length} grapheme${graphemes.length === 1 ? '' : 's'}, so there is no grapheme ${index}`,
        caseMistake: true,
      }
    }
    const range = textRange(
      segment.index,
      segment.index + segment.segment.length,
    )
    const rects =
      range === undefined
        ? []
        : [...range.getClientRects()].filter((rect) => rect.height > 0)
    const rect = rects[0]
    if (rect === undefined || rects.length > 1) {
      return {
        refused:
          rect === undefined
            ? `grapheme ${index} (${JSON.stringify(segment.segment)}) has no rectangle on the page`
            : `grapheme ${index} (${JSON.stringify(segment.segment)}) is drawn in ${rects.length} pieces, as across two lines, so it has no one middle to touch`,
        caseMistake: false,
      }
    }
    const glyph = {
      x: (rect.left + rect.right) / 2,
      top: rect.top,
      bottom: rect.bottom,
    }
    return {
      selection:
        offsets === null || offsets.anchor === null || offsets.focus === null
          ? null
          : {text: offsets.text, anchor: offsets.anchor, focus: offsets.focus},
      grapheme: segment.segment,
      glyph,
      ...placement(glyph),
      touches: {
        ends: bridge!.touchEnds(),
        cancels: bridge!.touchCancels(),
        settled: bridge!.settled(),
      },
    }
  }

  /**
   * A range from UTF-16 offset `start` to `end` of the field's text, through its text nodes in order, which is
   * how `textContent` and the bridge's selection count it, or `undefined` when the text nodes do not reach it.
   */
  function textRange(start: number, end: number) {
    const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    let offset = 0
    let started = false
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      const length = (node as Text).length
      if (!started && start < offset + length) {
        range.setStart(node, start - offset)
        started = true
      }
      if (started && end <= offset + length) {
        range.setEnd(node, end - offset)
        return range
      }
      offset += length
    }
    return undefined
  }

  /** The field's box, the visual viewport, the pixel ratio and what covers `line`'s middle, read now. */
  function placement(
    line: {x: number; top: number; bottom: number},
    expected: Element = field,
  ) {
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
    const hit = document.elementFromPoint(line.x, (line.top + line.bottom) / 2)
    return {
      field: {
        left: box.left,
        top: box.top,
        right: box.right,
        bottom: box.bottom,
      },
      viewport: {
        left: viewport.left,
        top: viewport.top,
        right: viewport.left + viewport.width,
        bottom: viewport.top + viewport.height,
        scale: viewport.scale,
      },
      devicePixelRatio,
      ...(hit !== null && expected.contains(hit)
        ? {}
        : {coveredBy: describe(hit)}),
    }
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
