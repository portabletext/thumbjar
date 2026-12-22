import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {adb, adbPassthrough} from '../device/adb.ts'
import {JAPANESE_SETUP_SECONDS} from '../device/budget.ts'
import {Device, type UiObject} from '../device/u2.ts'
import {sleep} from '../device/util.ts'
import {parseXml} from '../gboard/hierarchy.ts'
import {
  chooseLayout,
  currentSubtype,
  enabledGboard,
  GBOARD,
  matchesKeyboard,
  registeredSubtypes,
  selectGboardSubtype,
  subtypeTag,
} from '../gboard/subtype.ts'
import {composes} from '../keyboard.ts'

async function enabledFor(keyboard: string, deadline?: number) {
  const {hashes, ime} = await enabledGboard()
  let dump = await adb(['shell', 'dumpsys', 'input_method'])
  if (deadline !== undefined) {
    dump = await waitForSubtypes(hashes, deadline, dump)
  }
  const current = currentSubtype(dump)
  const candidates =
    hashes.length === 0 && current !== undefined ? [current] : hashes
  return {
    dump,
    hashes,
    matching: candidates.filter((hash) =>
      matchesKeyboard(subtypeTag(dump, hash), keyboard),
    ),
    // Gboard's own records for this keyboard that Android has not enabled.
    registered: registeredSubtypes(dump, ime).filter(
      ({hash, record}) =>
        !candidates.includes(hash) &&
        matchesKeyboard(subtypeTag(record, hash), keyboard),
    ),
  }
}

export async function setupLayout(
  keyboard: string,
  layout: string | undefined,
  out: string,
  addJapanese?: () => Promise<void>,
): Promise<void> {
  const deadline = performance.now() + JAPANESE_SETUP_SECONDS * 1_000
  const japanese = composes(keyboard)
  const wanted = japanese ? 'QWERTY' : layout
  let state = await enabledFor(keyboard)
  let hash = reusableHash(state, wanted)
  if (hash === undefined && japanese && addJapanese !== undefined) {
    await addJapanese()
    state = await enabledFor(keyboard, deadline)
    hash = reusableHash(state, wanted)
  }
  hash ??= await addLayout(keyboard, wanted, out, state, deadline)

  const keep = [hash]
  if (japanese) {
    const english = await enabledFor('en-US')
    keep.push(
      reusableHash(english, undefined) ??
        (await addLayout('en-US', undefined, out, english, deadline)),
    )
  }
  const ime = await keepEnabled(keep)
  await waitForSubtypes(keep, deadline)
  await selectGboardSubtype(ime, keyboard, hash, deadline)
  writeFileSync(
    join(out, 'gboard-layout.json'),
    JSON.stringify({keyboard, layout, hash}),
  )
}

async function keepEnabled(keep: string[]) {
  const {entries, index, ime, hashes} = await enabledGboard()
  if (ime === undefined) {
    throw new Error('Gboard is missing from Android’s enabled input methods.')
  }
  if (
    hashes.length === keep.length &&
    keep.every((hash) => hashes.includes(hash))
  ) {
    return ime
  }
  entries[index] = [ime, ...keep].join(';')
  // adb passes this argument through the device shell, where semicolons are command separators.
  const value = entries.join(':').replaceAll("'", "'\\''")
  await adb([
    'shell',
    'settings',
    'put',
    'secure',
    'enabled_input_methods',
    `'${value}'`,
  ])
  const enabled = await enabledGboard()
  if (
    enabled.hashes.length !== keep.length ||
    !keep.every((hash) => enabled.hashes.includes(hash))
  ) {
    throw new Error(
      `Gboard did not keep the requested subtypes (${keep.join(', ')}).`,
    )
  }
  return ime
}

async function waitForSubtypes(
  hashes: string[],
  deadline: number,
  initialDump?: string,
): Promise<string> {
  let dump = initialDump
  while (true) {
    const current = dump
    if (
      current !== undefined &&
      hashes.every((hash) => subtypeTag(current, hash) !== undefined)
    ) {
      return current
    }
    const secondsLeft = (deadline - performance.now()) / 1_000
    if (secondsLeft <= 0) {
      throw new Error(
        `Gboard did not report the enabled subtypes (${hashes.join(', ')}) as installed within the setup time limit.`,
      )
    }
    dump = await adb(
      ['shell', 'dumpsys', 'input_method'],
      Math.min(30, secondsLeft),
    )
  }
}

type Enabled = Awaited<ReturnType<typeof enabledFor>>

function subtypeLayout(dump: string, hash: string) {
  const line =
    dump
      .split(/\r?\n/)
      .find(
        (line) =>
          line.match(/\bmSubtypeHashCode=(-?\d+)(?=\s|$)/)?.[1] === hash,
      ) ?? ''
  const read = (key: string) =>
    new RegExp(`\\b${key}=(.*?)\\s+\\w+=`)
      .exec(line)?.[1]
      ?.trim()
      .toLocaleLowerCase()
  return {
    name: read('mSubtypeNameOverride')
      ?.replaceAll('（', '(')
      .replaceAll('）', ')'),
    type: read('mPkLayoutType'),
    label: read('mLayoutLabelNonLocalized'),
  }
}

function fitsLayout(
  dump: string,
  hash: string,
  layout: string | undefined,
  registered: boolean,
) {
  const wanted = layout?.toLocaleLowerCase()
  const {name, type, label} = subtypeLayout(dump, hash)
  if (wanted !== undefined) {
    // A registered record is reused only on a label or name suffix, never on the physical type.
    return (
      (!registered && type === wanted) ||
      label === wanted ||
      name?.endsWith(`(${wanted})`)
    )
  }
  // Gboard uses the regional name for its default and adds a layout suffix for alternatives.
  return registered
    ? Boolean(name) && !/\)\s*\([^()]+\)$/.test(name!)
    : !name || !/\)\s*\([^()]+\)$/.test(name)
}

function installedHash(
  {dump, matching}: Enabled,
  layout: string | undefined,
): string | undefined {
  const matches = matching.filter((hash) =>
    fitsLayout(dump, hash, layout, false),
  )
  return matches.length === 1 ? matches[0] : undefined
}

// An enabled match wins. Otherwise one registered record whose own line fits is reused.
function reusableHash(state: Enabled, layout: string | undefined) {
  const {dump, matching, registered} = state
  if (matching.some((hash) => fitsLayout(dump, hash, layout, false))) {
    return installedHash(state, layout)
  }
  const hashes = new Set(
    registered
      .filter(({hash, record}) => fitsLayout(record, hash, layout, true))
      .map(({hash}) => hash),
  )
  return hashes.size === 1 ? [...hashes][0] : undefined
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function addLayout(
  keyboard: string,
  layout: string | undefined,
  out: string,
  first: Enabled,
  deadline: number,
): Promise<string> {
  const device = await Device.connect()
  const back = () =>
    adbPassthrough(['shell', 'input', 'keyevent', 'KEYCODE_BACK'])
  const tap = async (row: UiObject) => {
    await row.click(15)
    await sleep(1.5)
  }
  const done = device.find({textMatches: '(?i)^(Done|Add)$'})
  const locale = new Intl.Locale(keyboard)
  const languageName = (language: string) =>
    new Intl.DisplayNames(language, {
      type: 'language',
      languageDisplay: 'standard',
    }).of(locale.language)
  const english = languageName('en')
  const names = [english, languageName(locale.language)].filter(
    (name) => name !== undefined,
  )
  const languageRow = new RegExp(
    `^(?:${names.map(escapeRegex).join('|')})(?=[\\s(（]|$)`,
    'iu',
  )
  const query = english
    ?.normalize('NFD')
    .replace(/\p{M}/gu, '')
    .match(/^[\w -]+/)?.[0]
    .trim()
  const titleId = 'android:id/title'
  const titles = async () => [
    ...new Set(
      parseXml(await device.dumpHierarchy()).flatMap(({attrs}) =>
        attrs['resource-id'] === titleId && attrs.text ? [attrs.text] : [],
      ),
    ),
  ]

  async function openRows() {
    await tap(device.find({textMatches: '(?i)^Add keyboard$'}))
    const inline = device.find({
      className: 'android.widget.EditText',
      text: 'Search language',
    })
    let search: UiObject = inline
    if (!(await inline.exists())) {
      await device.find({description: 'Search for a language'}).click()
      search = device.find({resourceId: `${GBOARD}:id/search_src_text`})
    }
    await search.click()
    if (query) {
      await adbPassthrough([
        'shell',
        'input',
        'text',
        query.replaceAll(' ', '%s'),
      ])
    }
    await sleep(1)
    let rows = (await titles()).filter((title) => languageRow.test(title))
    if (!rows.length) {
      await back()
      await sleep(1)
      rows = (await titles()).filter((title) => languageRow.test(title))
    }
    return rows
  }

  try {
    await adbPassthrough([
      'shell',
      'am',
      'start',
      '-n',
      `${GBOARD}/com.google.android.apps.inputmethod.latin.preference.SettingsActivity`,
    ])
    await tap(device.find({textMatches: '(?i)^Languages$'}))
    if (layout !== undefined && first.matching.length) {
      // The default subtype's name can omit its layout, which the Languages screen shows separately.
      const rows = parseXml(await device.dumpHierarchy()).flatMap(({attrs}) => {
        const description = attrs['content-desc']?.toLocaleLowerCase()
        return description &&
          attrs.package === GBOARD &&
          attrs.clickable === 'true'
          ? [description]
          : []
      })
      const installed = first.matching.filter((hash) => {
        const {name} = subtypeLayout(first.dump, hash)
        return name && rows.includes(`${name}, ${layout.toLocaleLowerCase()}`)
      })
      if (installed.length === 1) {
        await adbPassthrough(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
        return installed[0]!
      }
    }
    const pending = (await openRows()).map((row) => [row])
    let before = first
    while (pending.length) {
      const path = pending.shift()!
      for (const title of path) {
        await tap(
          device.find({
            resourceId: titleId,
            textMatches: `(?iu)^${escapeRegex(title)}$`,
          }),
        )
      }
      if (await done.exists()) {
        const xml = await device.dumpHierarchy()
        writeFileSync(join(out, 'gboard-layouts.xml'), xml)
        const tiles = parseXml(xml).flatMap(({attrs}) => {
          const name = attrs['content-desc']
          return name &&
            name !== 'Navigate up' &&
            attrs.package === GBOARD &&
            attrs.clickable === 'true'
            ? [{name, selected: attrs.selected === 'true'}]
            : []
        })
        const hasLayout =
          layout === undefined ||
          tiles.some(
            ({name}) => name.toLocaleLowerCase() === layout.toLocaleLowerCase(),
          )
        // If the tile is absent, use the default to identify the row's region before reporting a layout error.
        const chosen = chooseLayout(
          keyboard,
          tiles,
          hasLayout ? layout : undefined,
        )
        if (chosen !== undefined) {
          await selectTile(device, tiles, chosen)
        }
        await tap(done)
        const after = await enabledFor(keyboard, deadline)
        const added = after.matching.filter(
          (hash) => !before.hashes.includes(hash),
        )
        const hash =
          added.length === 1 ? added[0] : installedHash(after, layout)
        if (hash !== undefined) {
          if (!hasLayout && installedHash(after, layout) === undefined) {
            await keepEnabled(first.hashes)
            void chooseLayout(keyboard, tiles, layout)
          }
          await adbPassthrough(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
          return hash
        }
        before = after
      } else {
        if (path.length === 1) {
          pending.unshift(
            ...(await titles())
              .filter((title) => title !== path[0])
              .map((title) => [...path, title]),
          )
        }
        // The regional list is inside Add keyboard. Back through it and out of search.
        for (const _ of path) {
          await back()
        }
        await back()
        await device.find({textMatches: '(?i)^Add keyboard$'}).wait(10)
      }
      if (pending.length) {
        await openRows()
      }
    }
    throw new Error(
      `Gboard did not offer a language row that enabled ${keyboard}${layout === undefined ? '' : ` (${layout})`}.`,
    )
  } finally {
    await device.close()
  }
}

async function selectTile(
  device: Device,
  tiles: {name: string}[],
  chosen: string,
) {
  // Select the requested tile before clearing the default. Gboard requires one selection.
  for (const {name} of [...tiles].sort(
    (a, b) => Number(b.name === chosen) - Number(a.name === chosen),
  )) {
    const select = name === chosen
    const item = device.find({description: name})
    for (
      let tap = 0;
      tap < 3 && Boolean((await item.info()).selected) !== select;
      tap++
    ) {
      await item.click()
      await sleep(0.25)
    }
    if (Boolean((await item.info()).selected) !== select) {
      throw new Error(`Gboard could not select layout ${chosen}.`)
    }
  }
}
