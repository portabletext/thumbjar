import {readFileSync} from 'node:fs'
import {expect, test} from 'vitest'
import {packageNodes} from './hierarchy.ts'
import {LAYOUTS, TEXT_SYMBOLS} from './symbols.ts'

test('recorded held keys supply every popup character in the layout table', () => {
  const labels: Record<string, string> = {
    'underline': '_',
    'Middle dot': '·',
    '中点': '・',
    '下線': '_',
  }
  for (const [keyboard, layout, fixture, label, popupY] of [
    ['en', 'symbols', 'en-symbols-dash-held.xml', 'Dash', 1701],
    ['ja', 'richSymbols', 'ja-rich-symbols-dash-held.xml', 'ダッシュ', 1555],
  ] as const) {
    const nodes = packageNodes(
      readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url), 'utf8'),
      'com.google.android.inputmethod.latin',
    )
    expect(
      nodes
        .filter((node) => node.center[1] === popupY)
        .map((node) => labels[node.label] ?? node.label),
    ).toEqual(LAYOUTS[keyboard][layout]!.keys['-']!.popup)
    expect(LAYOUTS[keyboard][layout]!.keys['-']!.label).toEqual(label)
  }
})

test("'#' and '*' are typed on the symbol layouts by the labels their recorded dumps show, with no popup recorded", () => {
  expect(TEXT_SYMBOLS).toEqual(['-', ' ', '#', '*'])
  for (const [keyboard, layout, fixture] of [
    ['en', 'symbols', 'en-symbols.xml'],
    ['ja', 'richSymbols', 'ja-rich-symbols.xml'],
  ] as const) {
    const labels = packageNodes(
      readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url), 'utf8'),
      'com.google.android.inputmethod.latin',
    ).map((node) => node.label)
    const keys = LAYOUTS[keyboard][layout]!.keys
    expect({'#': keys['#'], '*': keys['*']}).toEqual({
      '#': {label: '#'},
      '*': {label: '*'},
    })
    for (const {label} of Object.values(keys)) {
      expect(labels).toContain(label)
    }
  }
})
