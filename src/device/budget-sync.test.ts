// Keep the CI workflow and guide's written time limits in step with thumbjar.
// Change the source constant first. This test identifies the copies to update.
// The prose scan finds digits followed by seconds or minutes and their abbreviations.
// It does not discover number words, hours, the m unit, or numbers whose unit
// appears earlier in the sentence. Explicit phrases can still check those copies.
import {readFileSync} from 'node:fs'
import {expect, test} from 'vitest'
import {parse} from 'yaml'
import {MMAP_GRACE_SECONDS} from '../gboard/dictionary.ts'
import {
  ARCHIVE_ATTEMPTS,
  ARCHIVE_RETRY_SECONDS,
} from '../setup/install-archive.mjs'
import {TIMED_STAGES_SECONDS as EMULATOR_INSTALL_SECONDS} from '../setup/install-emulator.mjs'
import {
  ARCHIVE_ATTEMPT_SECONDS as IMAGE_ATTEMPT_SECONDS,
  TIMED_STAGES_SECONDS as IMAGE_INSTALL_SECONDS,
  UNPACK_SECONDS as IMAGE_UNPACK_SECONDS,
} from '../setup/install-system-image.ts'
import {KVM_WORST_SECONDS, SETTLE_SECONDS} from '../setup/kvm.ts'
import {
  AVDMANAGER_SECONDS,
  JAVA_VERSION_SECONDS,
  SDKMANAGER_CALL_COUNT,
  SDKMANAGER_SECONDS,
  SETUP_WORST_SECONDS,
} from '../setup/setup.ts'
import {deviceProject} from '../vitest/index.ts'
import {
  COMMAND_KILL_SECONDS,
  DEVICE_TEST_TIMEOUT_SECONDS,
  DICTIONARY_LOAD_SECONDS,
  EMULATOR_BOOT_SECONDS,
  FETCH_U2_JAR_WORST_SECONDS,
  KILL_GRACE_SECONDS,
  PAGE_URL_READ_SECONDS,
  RUN_ON_DEVICE_WORST_SECONDS,
  U2_JAR_ATTEMPT_SECONDS,
  U2_JAR_ATTEMPTS,
  U2_JAR_RETRY_SECONDS,
  countDeviceTests,
  prepWorstSeconds,
  runStepWorstSeconds,
} from './budget.ts'

function read(path: string) {
  return readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
}

const workflowPath = '.github/workflows/device.yml'
const guidePath = 'docs/ci.md'
const workflow = read(workflowPath)
const guide = read(guidePath)
const minutes = (seconds: number) => Math.ceil(seconds / 60)
const commandGrace = COMMAND_KILL_SECONDS + KILL_GRACE_SECONDS
// Round the timed stages up, then allow a minute for untimed setup work.
const setupMinutes = minutes(SETUP_WORST_SECONDS) + 1

function runBudget(lang: 'ja' | 'en') {
  const tests = countDeviceTests(read(`e2e/tests/${lang}.test.ts`))
  const seconds = runStepWorstSeconds(lang, tests)
  // The guide rounds each run up before budgeting for the initial run and one retry.
  return {
    tests,
    seconds,
    minutes: minutes(seconds),
    runMinutes: 2 * minutes(seconds),
  }
}

const ja = runBudget('ja')
const en = runBudget('en')

// GitHub runner and repository work outside thumbjar's timed stages.
const workflowOnlyMinutes = {
  install: 8, // pnpm install backstop
  build: 5, // thumbjar and fixture page build backstop
  upload: 5, // GitHub artifact upload backstop
  jobOverhead: 21, // checkout, Node setup, install and build allowance
}
const jobMinutes =
  setupMinutes +
  Math.max(ja.runMinutes, en.runMinutes) +
  workflowOnlyMinutes.upload +
  workflowOnlyMinutes.jobOverhead

function fields(
  value: unknown,
  keys: string[],
  path = '',
): Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return {}
  }
  const found: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    // The workflow has names and the guide's example has only commands/actions.
    const label =
      path.endsWith('.steps') && Array.isArray(value)
        ? (child?.name ?? child?.run ?? child?.uses ?? key)
        : key
    const location = path ? `${path}.${label}` : key
    if (keys.includes(key)) {
      found[location] = child
    }
    for (const [field, budget] of Object.entries(
      fields(child, keys, location),
    )) {
      expect(found, `Duplicate budget field ${field}`).not.toHaveProperty([
        field,
      ])
      found[field] = budget
    }
  }
  return found
}

const job = 'jobs.android'
const matrix = `${job}.strategy.matrix.include`
const runExpression = '${{ matrix.runMinutes }}'
const sharedFields = {
  [`${job}.timeout-minutes`]: jobMinutes,
  [`${matrix}.0.lang`]: 'ja',
  [`${matrix}.0.runMinutes`]: ja.runMinutes,
  [`${matrix}.1.lang`]: 'en',
  [`${matrix}.1.runMinutes`]: en.runMinutes,
}
const budgetFields = ['timeout-minutes', 'runMinutes', 'lang']

test(`${workflowPath} uses the computed job, step and matrix budgets`, () => {
  expect(
    workflowOnlyMinutes.jobOverhead,
    'Job overhead must cover install and build',
  ).toBeGreaterThanOrEqual(
    workflowOnlyMinutes.install + workflowOnlyMinutes.build,
  )
  expect(fields(parse(workflow), budgetFields)).toEqual({
    ...sharedFields,
    [`${job}.steps.Install project dependencies.timeout-minutes`]:
      workflowOnlyMinutes.install,
    [`${job}.steps.Build thumbjar and the test pages.timeout-minutes`]:
      workflowOnlyMinutes.build,
    [`${job}.steps.Set up the Android SDK.timeout-minutes`]: setupMinutes,
    [`${job}.steps.Run on emulator.timeout-minutes`]: runExpression,
    [`${job}.steps.Upload the diagnostics.timeout-minutes`]:
      workflowOnlyMinutes.upload,
  })
})

function yamlExamples(markdown: string): string[] {
  const examples: string[] = []
  let open: {marker: string; language: string; start: number} | undefined
  for (const match of markdown.matchAll(/^[ \t]*(`{3,}|~{3,})([^\r\n]*)$/gm)) {
    const [, marker = '', info = ''] = match
    if (!open) {
      const [language = ''] = info.trim().toLowerCase().split(/\s+/)
      open = {marker, language, start: match.index + match[0].length}
    } else if (marker.startsWith(open.marker) && !info.trim()) {
      if (open.language === 'yaml' || open.language === 'yml') {
        examples.push(markdown.slice(open.start, match.index))
      }
      open = undefined
    }
  }
  if (open) {
    throw new Error(
      `${guidePath}: unclosed ${open.marker}${open.language} fence`,
    )
  }
  return examples
}

test(`${guidePath} uses the computed budgets in its YAML example`, () => {
  const examples = yamlExamples(guide)
  expect(
    examples,
    `${guidePath}: expected one fenced YAML example`,
  ).toHaveLength(1)
  expect(fields(parse(examples[0] ?? ''), budgetFields)).toEqual({
    ...sharedFields,
    [`${job}.steps.npx thumbjar setup --with-kvm.timeout-minutes`]:
      setupMinutes,
    [`${job}.steps.npx thumbjar run tests/${'${{ matrix.lang }}'}.test.ts.timeout-minutes`]:
      runExpression,
  })
})

const numberWords = ['zero', 'one', 'two', 'three']

type WrittenBudget = [phrase: string, ...values: number[]]

function checkProse(path: string, prose: string, budgets: WrittenBudget[]) {
  let remaining = prose.replace(/\s+/g, ' ')
  for (const [phrase, ...values] of budgets) {
    const pattern = new RegExp(
      phrase
        .split('#')
        .map((part) => RegExp.escape(part))
        .join(`(\\d+(?:\\.\\d+)?|${numberWords.join('|')})`),
      'g',
    )
    const matches = [...remaining.matchAll(pattern)]
    expect
      .soft(matches, `${path}: expected one copy of "${phrase}"`)
      .toHaveLength(1)
    for (const [matched, ...numbers] of matches) {
      expect
        .soft(
          numbers.map((number) => {
            const word = numberWords.indexOf(number)
            return word < 0 ? Number(number) : word
          }),
          `${path}: "${matched}"`,
        )
        .toEqual(values)
    }
    remaining = remaining.replace(pattern, ' ')
  }
  const untracked = remaining
    .replace(/[*_`]/g, '')
    .match(
      /\b\d+(?:\.\d+)?(?:\s*-\s*|\s*)(?:seconds?|minutes?|secs?|mins?|s)\b/gi,
    )
  expect(
    untracked ?? [],
    `${path}: time limits without a budget or allow-list entry`,
  ).toEqual([])
}

test(`${workflowPath} explains the computed budgets in its comments`, () => {
  checkProse(workflowPath, workflow.replace(/^\s*#\s?/gm, ''), [
    [
      'step caps, # + # + #, plus # for checkout',
      setupMinutes,
      en.runMinutes,
      workflowOnlyMinutes.upload,
      workflowOnlyMinutes.jobOverhead,
    ],
    [
      'included: # seconds, # minutes, for `ja` with # tests and #, # minutes, for `en` with #.',
      ja.seconds,
      ja.minutes,
      ja.tests,
      en.seconds,
      en.minutes,
      en.tests,
    ],
    [
      'Its timed stages total # seconds, including # for the image install and # each for installing platform-tools and reviewing image licences with sdkmanager.',
      SETUP_WORST_SECONDS,
      IMAGE_INSTALL_SECONDS,
      SDKMANAGER_SECONDS + commandGrace,
    ],
  ])
})

test(`${guidePath} explains the computed budgets in prose`, () => {
  checkProse(guidePath, guide, [
    [
      'Allow # minutes for setup, including time for work outside its timed stages.',
      setupMinutes,
    ],
    [
      "one run's figure: # minutes for `ja` with # tests and # for `en` with # in thumbjar's own workflow, so # and # minutes.",
      ja.minutes,
      ja.tests,
      en.minutes,
      en.tests,
      ja.runMinutes,
      en.runMinutes,
    ],
    [
      "One `runOnDevice` call takes at most # seconds. The device project's test timeout is # seconds.",
      RUN_ON_DEVICE_WORST_SECONDS,
      DEVICE_TEST_TIMEOUT_SECONDS,
    ],
    [
      'Preparing the device takes at most # seconds for `ja` and # for `en`.',
      prepWorstSeconds('ja'),
      prepWorstSeconds('en'),
    ],
    [
      'Vitest config in at most # seconds: #, # to stop and # of kill grace.',
      PAGE_URL_READ_SECONDS + commandGrace,
      PAGE_URL_READ_SECONDS,
      COMMAND_KILL_SECONDS,
      KILL_GRACE_SECONDS,
    ],
    [
      'The timed stages of `thumbjar setup --with-kvm` total # seconds (# minutes and # seconds).',
      SETUP_WORST_SECONDS,
      Math.floor(SETUP_WORST_SECONDS / 60),
      SETUP_WORST_SECONDS % 60,
    ],
    [
      'Allow # seconds for `java -version`, # for the KVM rule, # each for the # `sdkmanager` calls',
      JAVA_VERSION_SECONDS + commandGrace,
      KVM_WORST_SECONDS,
      SDKMANAGER_SECONDS + commandGrace,
      SDKMANAGER_CALL_COUNT,
    ],
    [
      ', # for the pinned emulator, # for the pinned system image (# #-second downloads, # #-second waits and a #-second unzip), # for `avdmanager create avd` and # for the uiautomator2 jar.',
      EMULATOR_INSTALL_SECONDS,
      IMAGE_INSTALL_SECONDS,
      ARCHIVE_ATTEMPTS,
      IMAGE_ATTEMPT_SECONDS,
      ARCHIVE_ATTEMPTS - 1,
      ARCHIVE_RETRY_SECONDS,
      IMAGE_UNPACK_SECONDS,
      AVDMANAGER_SECONDS + commandGrace,
      FETCH_U2_JAR_WORST_SECONDS,
    ],
    [
      'bounds include # seconds to stop and # seconds of kill grace',
      COMMAND_KILL_SECONDS,
      KILL_GRACE_SECONDS,
    ],
    ['waits up to # seconds for the emulator', EMULATOR_BOOT_SECONDS],
    [
      'that is # minutes for `ja` with # tests and # for `en` with #, and the run step',
      ja.minutes,
      ja.tests,
      en.minutes,
      en.tests,
    ],
    ['Each added test adds up to # seconds', DEVICE_TEST_TIMEOUT_SECONDS],
  ])
})

test('docs/host.md explains setup stage limits', () => {
  const path = 'docs/host.md'
  checkProse(path, read(path), [
    [
      'Setup gives this step # minutes, including license prompts.',
      minutes(SDKMANAGER_SECONDS),
    ],
    ['gives you # minutes to respond', minutes(SDKMANAGER_SECONDS)],
    [
      'Setup gives `avdmanager` # minutes to create the AVD.',
      minutes(AVDMANAGER_SECONDS),
    ],
    [
      'tries the download # times, # seconds apart, each bounded at # seconds',
      U2_JAR_ATTEMPTS,
      U2_JAR_RETRY_SECONDS,
      U2_JAR_ATTEMPT_SECONDS,
    ],
    ['`/dev/kvm` is still not usable # seconds later', SETTLE_SECONDS],
  ])
})

test('docs/running.md explains config, boot and dictionary limits', () => {
  const path = 'docs/running.md'
  checkProse(path, read(path), [
    [
      'Vitest does not resolve the config within # seconds',
      PAGE_URL_READ_SECONDS,
    ],
    ['waits up to # seconds for the emulator', EMULATOR_BOOT_SECONDS],
    ['The # seconds cover all of it', EMULATOR_BOOT_SECONDS],
    ['the #-second wait for the Japanese dictionary', DICTIONARY_LOAD_SECONDS],
    ['fails after # seconds without it', EMULATOR_BOOT_SECONDS],
    [
      'dictionary load, at most # seconds after the emulator came online',
      DICTIONARY_LOAD_SECONDS,
    ],
    [
      'no load follows within # seconds, preparation fails then, without waiting out the # seconds',
      MMAP_GRACE_SECONDS,
      DICTIONARY_LOAD_SECONDS,
    ],
  ])
})

test('docs/vitest.md explains the device project timeouts', () => {
  const {test: ios} = deviceProject({
    device: 'ios',
    keyboard: 'en',
    page: 'editor.html',
    include: [],
  })
  const path = 'docs/vitest.md'
  checkProse(path, read(path), [
    [
      'On Android the test and hook timeouts are # seconds',
      DEVICE_TEST_TIMEOUT_SECONDS,
    ],
    ['On iOS they are # seconds', (ios?.testTimeout ?? NaN) / 1000],
  ])
})

test('the thumbjar skill references explain prep and test limits', () => {
  const running = 'skills/thumbjar/references/running.md'
  const writing = 'skills/thumbjar/references/writing-tests.md'
  checkProse(running, read(running), [
    [
      'preparation (up to about # minutes) and up to # seconds per test',
      minutes(Math.max(prepWorstSeconds('ja'), prepWorstSeconds('en'))),
      DEVICE_TEST_TIMEOUT_SECONDS,
    ],
  ])
  checkProse(writing, read(writing), [
    ['gives tests a #-second timeout on Android', DEVICE_TEST_TIMEOUT_SECONDS],
  ])
})
