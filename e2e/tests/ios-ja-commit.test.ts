// Scratch diagnosis probe for thumbjar#78: not for merge. Compares candidates for committing an open
// Romaji composition, since 確定 is not a stable signal (see findings.md). Each candidate types "ka" into
// a fresh field, applies its commit mechanism, clears the field, types "a", and reads whether "a" alone
// came through, which proves the composition was actually closed before the clear.
//
// The test always passes. Outcomes go to out/commit-candidates.json and are printed by summarise.mjs.
// thumbjar-test-count: 1
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {inject, test} from 'vitest'
import {remote} from 'webdriverio'
import {pagePort, pageUrl, openedPageUrl} from '../../src/device/page-url.ts'
import {sleep} from '../../src/device/util.ts'
import {SESSION_START_MS} from '../../src/ios/budget.ts'
import {
  keyboardSettings,
  safariCapabilities,
} from '../../src/ios/capabilities.ts'
import {readyField} from '../../src/ios/field.ts'
import {
  iosKeyboardGrid,
  iosLayout,
  selectIosLayout,
  type IosKeys,
} from '../../src/ios/key-map.ts'
import {nativeKeyboard, enabledKeyboards} from '../../src/ios/keys.ts'

const FIELD_VALUE =
  "return document.getElementById('ed')?.value ?? document.getElementById('ed')?.textContent ?? null"
const CLEAR_FIELD = `const field = document.activeElement
if (field) { field.select?.(); document.execCommand('delete'); if ('value' in field) field.value = '' }`

type Browser = Awaited<ReturnType<typeof remote>>

type CandidateResult = {
  candidate: string
  attempt: number
  error?: string
  afterCandidate?: {
    text: string | null
    returnLabel: string | null
    spaceLabel: string | null
  }
  afterClear?: {
    text: string | null
    returnLabel: string | null
    spaceLabel: string | null
  }
  afterA?: {
    text: string | null
    returnLabel: string | null
    spaceLabel: string | null
  }
  pass?: boolean
  elapsedMs?: number
}

function returnLabel(grid: ReturnType<typeof iosKeyboardGrid>): string | null {
  return grid.find(({id}) => id === 'Return')?.label ?? null
}

function spaceLabel(grid: ReturnType<typeof iosKeyboardGrid>): string | null {
  const more = grid.findIndex(({id}) => id === 'more')
  const ret = grid.findIndex(({id}) => id === 'Return')
  if (more < 0 || ret < more) {
    return null
  }
  const excluded = new Set([
    'delete',
    'Return',
    '次のキーボード',
    'Next keyboard',
    'dictation',
    '絵文字',
    'Emoji',
  ])
  const between = grid.slice(more + 1, ret).filter(({id}) => !excluded.has(id))
  return between.length === 1 ? between[0]!.label : null
}

async function readLabels(session: IosKeys) {
  const xml = await session.source()
  const grid = iosKeyboardGrid(xml)
  return {
    returnLabel: returnLabel(grid),
    spaceLabel: spaceLabel(grid),
    grid,
    xml,
  }
}

test('iOS commit candidates', async (context) => {
  const config = inject('thumbjar')!
  const out = inject('thumbjarOutDir') ?? 'out'
  const url = openedPageUrl(pageUrl(config.page, pagePort()))
  const results: CandidateResult[] = []

  let browser: Browser | undefined
  try {
    browser = await remote({
      hostname: '127.0.0.1',
      port: 4723,
      logLevel: 'warn',
      connectionRetryTimeout: SESSION_START_MS,
      connectionRetryCount: 0,
      capabilities: safariCapabilities(),
    })
    await browser.updateSettings(keyboardSettings)

    const contexts = (await browser.getContexts()) as Array<
      string | {id: string}
    >
    const webId = contexts
      .map((e) => (typeof e === 'string' ? e : e.id))
      .find((id) => id.startsWith('WEBVIEW'))!
    let currentCtx = ''
    const web = async () => {
      if (currentCtx !== webId) {
        await browser!.switchContext(webId)
        currentCtx = webId
      }
    }
    const native = async () => {
      if (currentCtx !== 'NATIVE_APP') {
        await browser!.switchContext('NATIVE_APP')
        currentCtx = 'NATIVE_APP'
      }
    }

    const session: IosKeys = nativeKeyboard(browser, native)

    await web()
    await browser.url(url)
    let field: WebdriverIO.Element | null = null
    await browser.waitUntil(
      async () => (field = await browser!.execute(readyField)) !== null,
      {timeout: 20_000},
    )
    await browser.$(field!).click()
    await native()
    await browser.$('//XCUIElementTypeKeyboard').waitForExist({timeout: 15_000})
    await selectIosLayout(session, 'romaji', enabledKeyboards())

    const tapKey = async (name: string) => {
      await native()
      const key = browser!.$(
        `-ios predicate string:(type == "XCUIElementTypeKey" OR type == "XCUIElementTypeButton") AND name ==[c] ${JSON.stringify(name)}`,
      )
      await key.waitForExist({timeout: 5000})
      await key.click()
    }

    const tapGlobe = async () => {
      await native()
      const globe = browser!.$(
        `-ios predicate string:type == "XCUIElementTypeButton" AND (name == "次のキーボード" OR name == "Next keyboard")`,
      )
      await globe.waitForExist({timeout: 5000})
      await globe.click()
    }

    const readField = async (): Promise<string | null> => {
      await web()
      const value = (await browser!.execute(FIELD_VALUE)) as string | null
      return value
    }

    const clearField = async () => {
      await web()
      await browser!.execute(CLEAR_FIELD)
    }

    const tapReturn = async () => {
      await native()
      const xml = await session.source()
      const grid = iosKeyboardGrid(xml)
      const ret = grid.find(({id}) => id === 'Return')
      if (ret) {
        await session.tapAt(...ret.center)
      }
    }

    const ensureRomaji = async () => {
      const xml = await session.source()
      const grid = iosKeyboardGrid(xml)
      if (iosLayout(grid) !== 'romaji') {
        await selectIosLayout(session, 'romaji', enabledKeyboards())
      }
    }

    type Candidate = {
      name: string
      apply: () => Promise<void>
    }

    const candidates: Candidate[] = [
      {
        name: 'A: tap Return',
        async apply() {
          await tapReturn()
          await sleep(0.5)
        },
      },
      {
        name: 'B: switch page (数字→文字)',
        async apply() {
          await tapKey('more')
          await sleep(0.3)
          await tapKey('more')
          await sleep(0.3)
        },
      },
      {
        name: 'C: blur then refocus',
        async apply() {
          await web()
          await browser!.execute('document.activeElement?.blur()')
          await sleep(0.5)
          field = await browser!.execute(readyField)
          if (field) {
            await browser!.$(field).click()
          }
          await native()
          await browser!
            .$('//XCUIElementTypeKeyboard')
            .waitForExist({timeout: 10_000})
          await sleep(0.3)
        },
      },
      {
        name: 'D: globe to English and back',
        async apply() {
          await tapGlobe()
          await sleep(0.5)
          await tapGlobe()
          await sleep(0.5)
        },
      },
      {
        name: 'E: baseline (clear only)',
        async apply() {
          // no commit action, clear alone
        },
      },
    ]

    for (const candidate of candidates) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const started = Date.now()
        const result: CandidateResult = {candidate: candidate.name, attempt}
        try {
          await ensureRomaji()
          await clearField()
          await sleep(0.3)

          // Type "ka" to open a composition
          await tapKey('k')
          await tapKey('a')
          await sleep(0.5)

          // Apply the candidate
          await candidate.apply()
          await sleep(0.3)

          // Read state after candidate
          const {returnLabel: rl1, spaceLabel: sl1} = await readLabels(session)
          const textAfterCandidate = await readField()
          result.afterCandidate = {
            text: textAfterCandidate,
            returnLabel: rl1,
            spaceLabel: sl1,
          }

          // Clear the field
          await clearField()
          await sleep(0.3)

          // Read state after clear
          const {returnLabel: rl2, spaceLabel: sl2} = await readLabels(session)
          const textAfterClear = await readField()
          result.afterClear = {
            text: textAfterClear,
            returnLabel: rl2,
            spaceLabel: sl2,
          }

          // Ensure we're on romaji for typing "a"
          await ensureRomaji()

          // Type "a"
          await tapKey('a')
          await sleep(0.5)

          // Read the field
          const {returnLabel: rl3, spaceLabel: sl3} = await readLabels(session)
          const textAfterA = await readField()
          result.afterA = {text: textAfterA, returnLabel: rl3, spaceLabel: sl3}

          result.pass = textAfterA === 'あ' || textAfterA === 'a'
        } catch (error) {
          result.error = String(error)
        }
        result.elapsedMs = Date.now() - started
        results.push(result)
      }
    }
  } finally {
    await browser?.deleteSession().catch(() => {})
  }

  writeFileSync(
    join(out, 'commit-candidates.json'),
    JSON.stringify(results, null, 2),
  )

  // Print summary table
  const table: string[] = ['candidate × attempt: pass/fail, texts']
  for (const candidate of [...new Set(results.map((r) => r.candidate))]) {
    const rows = results.filter((r) => r.candidate === candidate)
    const line = rows
      .map((r) => {
        if (r.error) {
          return `ERR(${r.error.slice(0, 40)})`
        }
        return `${r.pass ? 'PASS' : 'FAIL'}[after=${JSON.stringify(r.afterA?.text)}]`
      })
      .join(' | ')
    table.push(`${candidate}: ${line}`)
  }
  // eslint-disable-next-line no-console -- probe output, not production code
  console.warn(table.join('\n'))
})
