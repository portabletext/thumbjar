import {readFileSync} from 'node:fs'
import {gridForMap, keyboardGrid} from '../../gboard/key-map.ts'
import {pageIdentity, type ClassifiedKey, type KeyMap} from '../../key-map.ts'

function grid(file: string) {
  return gridForMap(
    keyboardGrid(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')),
  )
}

const capitals = grid('en-keyboard.xml')
const letters = capitals.map((key) => ({
  ...key,
  label:
    key.id === 'key_pos_shift'
      ? 'Shift'
      : /^[A-Z]$/.test(key.label)
        ? key.label.toLowerCase()
        : key.label,
}))
const symbols = grid('en-symbols.xml')
const ids = [letters, capitals, symbols].map(pageIdentity)

export const fixtureKeyMap: KeyMap = {
  keyboard: 'en-US',
  layout: 'default',
  panelComplete: true,
  pages: [letters, capitals, symbols].map((keys, index) => ({
    id: ids[index]!,
    name: ['letters', 'capitals', 'symbols'][index]!,
    keys: keys.map(({id, label, slot}): ClassifiedKey => {
      const key = {id, label, slot}
      switch (id) {
        case 'key_pos_switch_to_symbol':
          return {...key, effect: 'edge', to: [ids[2]!]}
        case 'key_pos_back_to_prime':
          return {...key, effect: 'edge', to: ids.slice(0, 2)}
        case 'key_pos_shift':
          if (index < 2) {
            return {...key, effect: 'edge', to: [ids[1 - index]!]}
          }
          break
        case 'key_pos_space':
          return {...key, effect: 'types', typed: ' '}
      }
      const typed = label === 'Dash' ? '-' : label
      return [...typed].length === 1
        ? {...key, effect: 'types', typed}
        : {...key, effect: 'inert'}
    }),
  })),
}

const japanese = [
  'ja-keyboard.xml',
  'ja-alphabet.xml',
  'ja-numbers.xml',
  'ja-rich-symbols.xml',
  'ja-rich-symbols-history.xml',
].map(grid)
const japaneseIds = japanese.map(pageIdentity)

export const fixtureJapaneseKeyMap: KeyMap = {
  keyboard: 'ja-JP',
  layout: 'romaji-qwerty',
  panelComplete: true,
  pages: japanese.map((keys, index) => ({
    id: japaneseIds[index]!,
    name: ['romaji', 'alphabet', 'numbers', '一般', '履歴'][index]!,
    keys: keys.map(({id, label, slot}): ClassifiedKey => {
      const key = {id, label, slot}
      const destinations =
        id === 'key_pos_switch_to_symbol' && index === 0
          ? [1]
          : id === 'key_pos_switch_hiragana_alphabet' && index === 1
            ? [2]
            : id === 'key_pos_switch_hiragana_alphabet' && index === 2
              ? [0]
              : id === 'key_pos_switch_to_symbol' && index === 2
                ? [3, 4]
                : id === 'key_pos_back_to_prime' && index >= 3
                  ? [2]
                  : id === 'tab' && label === '一般' && index === 4
                    ? [3]
                    : []
      if (destinations.length) {
        return {
          ...key,
          effect: 'edge',
          to: destinations.map((destination) => japaneseIds[destination]!),
        }
      }
      const typed = label === '節記号' ? '§' : label
      return [...typed].length === 1
        ? {...key, effect: 'types', typed}
        : {...key, effect: 'inert'}
    }),
  })),
}
