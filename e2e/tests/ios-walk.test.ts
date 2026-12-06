/// <reference lib="dom" />

import {mkdirSync, renameSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import {inject, test} from 'vitest'
import {remote} from 'webdriverio'
import {pagePort, pageUrl} from '../../src/device/page-url.ts'
import {safariCapabilities} from '../../src/ios/capabilities.ts'

type Key = {
  type: string
  name: string | null
  label: string | null
  ordinal: number
  x: number
  y: number
}
type InputObservation = {
  type: string
  inputType?: string
  data?: string | null
  isComposing?: boolean
  value: string
}
type Reading = {
  value: string
  focused: boolean
  events: InputObservation[]
}
type Attempt = {
  page: string
  key: Key
  purpose: 'classify' | 'retap' | 'route' | 'select'
  value: string
  events: InputObservation[]
  focused: boolean
  landed: string | null
  afterClear: string | null
}
type Keyboard = 'English' | 'Japanese Romaji' | 'Japanese Kana' | 'unknown'
type Page = {
  keyboard: Keyboard
  id: string
  fingerprint: string
  walkable: boolean
  keys: Key[]
  classified: Array<{
    key: Key
    effect: 'typed' | 'edge' | 'inert'
    value: string
    attempts: number[]
  }>
}
type Route = {key: Key; from: string; to: string}

const keyIdentity = ({type, name, label, ordinal}: Key) =>
  JSON.stringify([type, name, label, ordinal])

const keyNames = ({name, label}: Pick<Key, 'name' | 'label'>) => [name, label]

const isGlobe = (key: Pick<Key, 'name' | 'label'>) =>
  keyNames(key).some((name) =>
    /^(next keyboard|next language|globe|地球儀|次のキーボード|キーボードを切り替え|🌐)$/iu.test(
      name ?? '',
    ),
  )

function identifyKeyboard(keys: Key[]): Keyboard {
  const names = new Set(
    keys.flatMap(keyNames).map((name) => name?.toLowerCase()),
  )
  if (['あ', 'か', 'さ', 'た', 'な', 'は'].every((kana) => names.has(kana))) {
    return 'Japanese Kana'
  }
  if (['q', 'w', 'e', 'r', 't', 'y'].every((letter) => names.has(letter))) {
    if (['空白', 'スペース', '改行', '変換'].some((name) => names.has(name))) {
      return 'Japanese Romaji'
    }
    if (names.has('space') && names.has('return')) {
      return 'English'
    }
  }
  return 'unknown'
}

// The ordering and geometry of the hierarchy do not contribute to the page identity.
const fingerprint = (keys: Key[]) =>
  JSON.stringify(
    [
      ...new Set(keys.map(({name, label}) => JSON.stringify([name, label]))),
    ].sort(),
  )

test(
  'walk the iOS keyboard',
  async ({signal}) => {
    const project = inject('thumbjar')
    if (project?.device !== 'ios') {
      throw new Error('The probe needs an iOS project')
    }
    const {keyboard: language, page: pagePath} = project
    const out = join(inject('thumbjarOutDir') ?? 'out', language)
    mkdirSync(out, {recursive: true})

    const url = pageUrl(pagePath, pagePort())
    const pages = new Map<string, Page>()
    const attempts: Attempt[] = []
    const routes: Route[] = []
    const wanted = language === 'ja' ? 'Japanese Romaji' : 'English'
    const starts: Partial<Record<Keyboard, string>> = {}
    let start: string | undefined
    let started: number | undefined
    let hierarchySeconds = 0
    let hierarchyReads = 0
    let taps = 0
    let resets = 0
    let error: string | undefined
    const elapsed = () =>
      started === undefined ? 0 : (performance.now() - started) / 1000

    function write(name: string, data: unknown) {
      const path = join(out, `${name}.json`)
      writeFileSync(`${path}.tmp`, `${JSON.stringify(data, null, 2)}\n`)
      renameSync(`${path}.tmp`, path)
    }

    function save(complete: boolean) {
      write('classified', {
        keyboard: language,
        start,
        starts,
        complete,
        error,
        pages: [...pages.values()].map((page) => ({
          ...page,
          classified: page.classified.map((entry) => ({
            ...entry,
            edges: [
              ...new Set(
                attempts
                  .filter(
                    (tap) =>
                      tap.page === page.id &&
                      keyIdentity(tap.key) === keyIdentity(entry.key) &&
                      (tap.landed !== page.id ||
                        !tap.focused ||
                        tap.afterClear !== page.id),
                  )
                  .flatMap((tap) =>
                    !tap.focused
                      ? [null]
                      : [tap.landed, tap.afterClear].filter(
                          (id) => id !== page.id,
                        ),
                  ),
              ),
            ],
          })),
        })),
        attempts,
      })
      const totalSeconds = elapsed()
      write('timing', {
        complete,
        taps,
        resets,
        hierarchyReads,
        totalSeconds,
        hierarchySeconds,
        otherSeconds: totalSeconds - hierarchySeconds,
        hierarchyFraction:
          totalSeconds > 0 ? hierarchySeconds / totalSeconds : null,
      })
    }

    let browser: Awaited<ReturnType<typeof remote>> | undefined
    try {
      const driver = (browser = await remote({
        hostname: '127.0.0.1',
        port: 4723,
        capabilities: {
          ...safariCapabilities(),
          'appium:webviewConnectTimeout': 30_000,
        },
        logLevel: 'warn',
        connectionRetryTimeout: 600_000,
        connectionRetryCount: 0,
      }))
      const contexts = (await driver.getContexts()) as (string | {id: string})[]
      const web = contexts
        .map((context) => (typeof context === 'string' ? context : context.id))
        .find((id) => id.startsWith('WEBVIEW'))
      if (!web) {
        throw new Error('Mobile Safari did not expose a web context')
      }

      const {DOMParser} = new JSDOM('').window
      const parser = new DOMParser()

      const read = async (fallback: Keyboard = 'unknown') => {
        signal.throwIfAborted()
        await driver.switchContext('NATIVE_APP')
        const before = performance.now()
        let xml: string
        try {
          hierarchyReads++
          xml = await driver.getPageSource()
        } finally {
          hierarchySeconds += (performance.now() - before) / 1000
        }
        const tree = parser.parseFromString(xml, 'application/xml')
        if (tree.querySelector('parsererror')) {
          throw new Error('Invalid native hierarchy XML')
        }
        const keyboard = [
          ...tree.querySelectorAll('XCUIElementTypeKeyboard'),
        ].filter((node) => node.getAttribute('visible') !== 'false')
        // iOS 26 can expose the globe in a separate input accessory container.
        const keyNodes = new Set(
          keyboard.flatMap((node) => [
            ...node.querySelectorAll(
              'XCUIElementTypeKey, XCUIElementTypeButton',
            ),
          ]),
        )
        for (const node of keyboard) {
          const inputView = node.parentElement?.parentElement
          for (const button of inputView?.querySelectorAll(
            'XCUIElementTypeButton',
          ) ?? []) {
            if (
              isGlobe({
                name: button.getAttribute('name'),
                label: button.getAttribute('label'),
              })
            ) {
              keyNodes.add(button)
            }
          }
        }
        const ordinals = new Map<string, number>()
        const keys = [...keyNodes]
          .filter((node) => node.getAttribute('visible') !== 'false')
          .flatMap((node) => {
            const name = node.getAttribute('name')
            const label = node.getAttribute('label')
            const type = node.localName
            const width = Number(node.getAttribute('width'))
            const height = Number(node.getAttribute('height'))
            if (width <= 0 || height <= 0) {
              return []
            }
            const x = Math.round(Number(node.getAttribute('x')) + width / 2)
            const y = Math.round(Number(node.getAttribute('y')) + height / 2)
            const identity = JSON.stringify([type, name, label])
            const ordinal = ordinals.get(identity) ?? 0
            ordinals.set(identity, ordinal + 1)
            return [{name, label, type, ordinal, x, y}]
          })
        await driver.switchContext(web!)
        const json = await driver.execute(() => {
          const field = document.querySelector('textarea')!
          const {probeEvents} = window as unknown as {
            probeEvents: InputObservation[]
          }
          const result = JSON.stringify({
            value: field.value,
            focused: document.activeElement === field,
            events: probeEvents,
          })
          if (field.value) {
            field.value = ''
          }
          probeEvents.length = 0
          return result
        })
        const reading: Reading = JSON.parse(json)
        const identified = identifyKeyboard(keys)
        const layout = identified === 'unknown' ? fallback : identified
        let page: Page | null = null
        if (keyboard.length) {
          const signature = fingerprint(keys)
          const identity = JSON.stringify([layout, signature])
          page = pages.get(identity) ?? null
          if (!page) {
            const id = `page-${String(pages.size + 1).padStart(3, '0')}`
            page = {
              id,
              keyboard: layout,
              fingerprint: signature,
              walkable: false,
              keys,
              classified: [],
            }
            pages.set(identity, page)
            writeFileSync(join(out, `${id}.xml`), xml)
          }
        }
        if (
          page &&
          reading.focused &&
          !reading.value &&
          !reading.events.length
        ) {
          page.walkable = true
        }
        return {...reading, keys, page}
      }

      const open = async () => {
        await driver.switchContext(web!)
        await driver.url(url)
        await driver.$('textarea').click()
        await driver.switchContext('NATIVE_APP')
        const keyboard = driver.$('//XCUIElementTypeKeyboard')
        for (let attempt = 0; attempt < 3; attempt++) {
          if (await keyboard.isExisting()) {
            break
          }
          await driver
            .$('(//XCUIElementTypeWebView//XCUIElementTypeTextView)[1]')
            .click()
          await keyboard.waitForExist({timeout: 10_000}).catch(() => {})
        }
        await keyboard.waitForExist({timeout: 5_000})
        const state = await read()
        if (
          !state.page ||
          !state.keys.length ||
          !state.focused ||
          state.value
        ) {
          throw new Error(
            'The purpose textarea did not open empty with a visible keyboard',
          )
        }
        return state
      }

      started = performance.now()
      let live = await open()
      save(false)
      if (language === 'ja' && !live.keys.some(isGlobe)) {
        throw new Error(
          `Safari opened without a visible globe key (${live.page?.id}). Visible keys: ${JSON.stringify(live.keys.map(keyNames))}`,
        )
      }

      const tap = async (key: Key, purpose: Attempt['purpose']) => {
        const page = live.page
        const node = live.keys.find(
          (candidate) => keyIdentity(candidate) === keyIdentity(key),
        )
        if (!page || !node || !live.focused || live.value) {
          throw new Error(
            `Cannot tap ${keyIdentity(key)} on the current empty-field page`,
          )
        }
        await driver.switchContext('NATIVE_APP')
        signal.throwIfAborted()
        taps++
        await driver.execute('mobile: tap', {x: node.x, y: node.y})
        await delay(150, undefined, {signal})
        // A globe tap may change input modes. Other controls stay in the
        // same mode unless the destination exposes a different layout.
        const landed = await read(isGlobe(node) ? 'unknown' : page.keyboard)
        const attempt: Attempt = {
          page: page.id,
          key: node,
          purpose,
          value: landed.value,
          events: landed.events,
          focused: landed.focused,
          landed: landed.page?.id ?? null,
          afterClear: null,
        }
        attempts.push(attempt)
        save(false)
        live =
          landed.value || landed.events.length
            ? await read(landed.page?.keyboard ?? page.keyboard)
            : landed
        if (live.value || (live.events.length && live !== landed)) {
          throw new Error(
            `Input arrived after the probe cleared the field: ${JSON.stringify({
              value: live.value,
              events: live.events,
            })}`,
          )
        }
        attempt.afterClear = live.page?.id ?? null
        if (
          live.page &&
          live.focused &&
          live.page.id !== page.id &&
          !routes.some(
            (route) =>
              route.from === page.id &&
              route.to === live.page!.id &&
              keyIdentity(route.key) === keyIdentity(key),
          )
        ) {
          routes.push({from: page.id, to: live.page.id, key})
        }
        return attempt
      }

      const selectKeyboard = async (target: Keyboard) => {
        const seen = new Set<string>()
        while (live.focused && live.page && !seen.has(live.page.id)) {
          if (identifyKeyboard(live.keys) === target) {
            return live.page
          }
          seen.add(live.page.id)
          const globe = live.keys.find(isGlobe)
          if (!globe) {
            break
          }
          await tap(globe, 'select')
        }
        return undefined
      }

      const requireKeyboard = async (target: Keyboard) => {
        const page = await selectKeyboard(target)
        if (!page) {
          throw new Error(
            `Could not find the ${target} keyboard using the globe key (${live.page?.id}). Visible keys: ${JSON.stringify(live.keys.map(keyNames))}`,
          )
        }
        return page
      }

      let initial = await requireKeyboard(wanted)
      let kana: Page | undefined
      if (language === 'ja') {
        kana = await selectKeyboard('Japanese Kana')
        initial = await requireKeyboard(wanted)
      }
      start = starts[wanted] = initial.id
      save(false)

      let walkingKana = false
      const pendingKey = (page: Page) =>
        page.walkable && (walkingKana || page.keyboard !== 'Japanese Kana')
          ? page.keys.find(
              (key) =>
                !page.classified.some(
                  (entry) => keyIdentity(entry.key) === keyIdentity(key),
                ),
            )
          : undefined

      const routeToPending = (from: Page) => {
        const queue: {page: string; first?: Route}[] = [{page: from.id}]
        const visited = new Set([from.id])
        for (const {page, first} of queue) {
          if (
            first &&
            [...pages.values()].some(
              (candidate) => candidate.id === page && pendingKey(candidate),
            )
          ) {
            return first
          }
          for (const edge of routes) {
            if (edge.from === page && !visited.has(edge.to)) {
              visited.add(edge.to)
              queue.push({page: edge.to, first: first ?? edge})
            }
          }
        }
      }

      const walk = async (target: Keyboard) => {
        let movesWithoutProgress = 0
        while ([...pages.values()].some(pendingKey)) {
          signal.throwIfAborted()
          const page = live.focused ? live.page : null
          const key = page && pendingKey(page)
          if (page && key) {
            const firstIndex = attempts.length
            let result = await tap(key, 'classify')
            if (
              !result.value &&
              result.landed === page.id &&
              result.afterClear === page.id &&
              live.focused
            ) {
              result = await tap(key, 'retap')
            }
            page.classified.push({
              key,
              effect: result.value
                ? 'typed'
                : result.landed !== page.id ||
                    result.afterClear !== page.id ||
                    !result.focused
                  ? 'edge'
                  : 'inert',
              value: result.value,
              attempts: Array.from(
                {length: attempts.length - firstIndex},
                (_, i) => firstIndex + i,
              ),
            })
            movesWithoutProgress = 0
          } else {
            if (++movesWithoutProgress > pages.size * 2 + 2) {
              throw new Error(
                'Could not return to a page with unclassified keys using the recorded routes',
              )
            }
            const edge = page && routeToPending(page)
            if (edge) {
              await tap(edge.key, 'route')
            } else {
              resets++
              live = await open()
              await requireKeyboard(target)
              if (
                live.page &&
                !pendingKey(live.page) &&
                !routeToPending(live.page)
              ) {
                throw new Error(
                  `Reopened at ${live.page.id}, with no recorded route to the remaining pages`,
                )
              }
            }
          }
          save(false)
        }
      }

      await walk(wanted)
      if (kana) {
        live = await open()
        const kanaStart = await requireKeyboard('Japanese Kana')
        starts['Japanese Kana'] = kanaStart.id
        walkingKana = true
        save(false)
        await walk('Japanese Kana')
      }
      save(true)
    } catch (cause) {
      error = String(cause)
      save(false)
      throw cause
    } finally {
      await browser?.deleteSession()
    }
  },
  25 * 60 * 1000 - 15_000,
)
