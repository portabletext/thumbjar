import {readFileSync} from 'node:fs'
import {expect, test} from 'vitest'
import {packageNodes} from './hierarchy.ts'
import {cutOffKeys, panelTabs} from './symbols.ts'

const nodes = (fixture: string) =>
  packageNodes(
    readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url), 'utf8'),
    'com.google.android.inputmethod.latin',
  )

test("the keys a scrollable container cuts off are the ones shorter than its tallest key, at the container's edge", () => {
  const read = (fixture: string) =>
    cutOffKeys(
      readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url), 'utf8'),
    ).map(({label, edge}) => `${label} ${edge}`)

  expect({
    en: read('en-symbols.xml'),
    pad: read('ja-numbers.xml'),
    panel: read('ja-rich-symbols.xml'),
  }).toEqual({
    en: [],
    pad: [],
    panel: [
      '° bottom',
      '節記号 bottom',
      '数記号 bottom',
      'ダガー bottom',
      'ダブルダガー bottom',
      '2 点リーダー bottom',
      '省略記号 bottom',
      'パーミル記号 bottom',
    ],
  })
})

test("the 記号キーボード panel's tabs are read off its tab strip, the one the grid shows marked selected, and no other layout has tabs", () => {
  const read = (fixture: string) =>
    panelTabs(
      readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url), 'utf8'),
    ).map(({label, selected}) => (selected ? `[${label}]` : label))
  const tabs = ['履歴', '一般', '括弧', '矢印', '数学', '数字', '図形']

  expect({
    general: read('ja-rich-symbols.xml'),
    history: read('ja-rich-symbols-history.xml'),
    historyKeys: nodes('ja-rich-symbols-history.xml')
      .filter((node) => node.center[1] > 1308 && node.center[1] < 2136)
      .map((node) => node.label),
    others: [
      'en-keyboard.xml',
      'en-symbols.xml',
      'ja-keyboard.xml',
      'ja-alphabet.xml',
      'ja-numbers.xml',
    ].flatMap(read),
  }).toEqual({
    general: tabs.map((tab) => (tab === '一般' ? '[一般]' : tab)),
    history: tabs.map((tab) => (tab === '履歴' ? '[履歴]' : tab)),
    historyKeys: ['@', '*', '#'],
    others: [],
  })
})
