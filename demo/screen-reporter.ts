import {appendFileSync} from 'node:fs'
import type {Step} from 'thumbjar'
import type {Reporter, TestCase, TestModule} from 'vitest/node'

/** What a scenario test attaches for this reporter: name and steps as test options, the editor's `text` once it ran. */
export type ScreenMeta = {name: string; steps: Step[]; text?: string | null}

declare module 'vitest' {
  interface TaskMeta {
    screen?: ScreenMeta
  }
}

/**
 * The audience's view of a `demo/mac.sh` run: one line per scenario with what is typed and what the
 * editor ended up holding, then a summary. It appends to the file named by `DEMO_SCREEN`, which mac.sh
 * copies to its terminal while the run goes on; Vitest's own reporters and the PHASE lines stay in the
 * log. A file rather than stdout or an inherited descriptor because `thumbjar run` pipes Vitest's output
 * and its process guard detaches Vitest from the terminal. `DEMO_SCREEN_LIVE=1` shows the running
 * scenario as a line that its result then replaces; `DEMO_SCREEN_COLOR=1` adds colour.
 */
export class ScreenReporter implements Reporter {
  private readonly path: string
  private readonly live: boolean
  private readonly color: boolean
  private nameWidth = 30
  private typedWidth = 16
  private headed = false
  private running = false
  private started = Date.now()
  private passed = 0
  private failed = 0
  private writeFailed = false

  constructor(path: string, env: NodeJS.ProcessEnv = process.env) {
    this.path = path
    this.live = env.DEMO_SCREEN_LIVE === '1'
    this.color = env.DEMO_SCREEN_COLOR === '1'
  }

  onTestRunStart(): void {
    this.started = Date.now()
  }

  onTestModuleCollected(testModule: TestModule): void {
    for (const test of testModule.children.allTests()) {
      const meta = test.meta().screen
      if (meta) {
        this.nameWidth = Math.max(this.nameWidth, width(meta.name))
        this.typedWidth = Math.max(this.typedWidth, width(typed(meta.steps)))
      }
    }
    this.header()
  }

  onTestCaseReady(test: TestCase): void {
    this.header()
    if (this.live) {
      this.running = true
      this.write(this.row(this.paint('36', '⠿'), test, this.paint('2', '…')))
    }
  }

  onTestCaseResult(test: TestCase): void {
    this.header()
    this.clearRunning()
    const meta = test.meta().screen
    const result = test.result()
    if (result.state === 'skipped' || result.state === 'pending') {
      return
    }
    const got = meta?.text == null ? '–' : quoted(meta.text)
    if (result.state === 'failed') {
      this.failed += 1
      this.write(`${this.row(this.paint('31', '✗'), test, got)}\n`)
      const reasons = result.errors.map((error) => firstLine(error.message))
      const more = reasons.length > 1 ? ` (+${reasons.length - 1} more)` : ''
      this.write(
        `      ${this.paint('31', `${clip(reasons[0] ?? 'failed', 110)}${more}`)}\n`,
      )
    } else {
      this.passed += 1
      this.write(`${this.row(this.paint('32', '✓'), test, got)}\n`)
    }
  }

  onTestRunEnd(
    testModules: ReadonlyArray<TestModule>,
    unhandledErrors: ReadonlyArray<{message?: string}>,
  ): void {
    this.clearRunning()
    for (const testModule of testModules) {
      for (const error of testModule.errors()) {
        const file = testModule.moduleId.split('/').at(-1)
        this.write(
          `  ${this.paint('31', `✗ ${file} did not load: ${clip(firstLine(error.message), 100)}`)}\n`,
        )
      }
    }
    for (const error of unhandledErrors) {
      this.write(
        `  ${this.paint('31', `✗ unhandled error: ${clip(firstLine(error.message ?? String(error)), 100)}`)}\n`,
      )
    }
    const seconds = Math.round((Date.now() - this.started) / 1000)
    const counts = [
      this.paint('32', `${this.passed} passed`),
      ...(this.failed > 0 ? [this.paint('31', `${this.failed} failed`)] : []),
    ].join(', ')
    this.write(
      `\n  ${counts} in ${seconds} s · screenshots, final.png and full log in demo/out/\n`,
    )
  }

  private header(): void {
    if (this.headed) {
      return
    }
    this.headed = true
    const title = 'Typing on real Gboard keys'
    // The title spans the mark, the name and the typed column, so "editor got" sits over the results.
    const gap = 2 + this.nameWidth + 3 + this.typedWidth + 2 - title.length
    this.write(
      `\n  ${this.paint('1', title)}${' '.repeat(Math.max(1, gap))}${this.paint('2', 'editor got')}\n`,
    )
  }

  private row(mark: string, test: TestCase, got: string): string {
    const meta = test.meta().screen
    const name = meta?.name ?? test.name
    const keys = meta === undefined ? '' : typed(meta.steps)
    return `  ${mark} ${pad(name, this.nameWidth)}   ${this.paint('2', pad(keys, this.typedWidth))}  ${got}`
  }

  private paint(code: string, text: string): string {
    return this.color ? `\u001b[${code}m${text}\u001b[0m` : text
  }

  private clearRunning(): void {
    if (this.running) {
      this.running = false
      this.write('\r\u001b[K')
    }
  }

  private write(text: string): void {
    try {
      appendFileSync(this.path, text)
    } catch (error) {
      // The screen is a convenience; Vitest's default report in the log has the same results. Its first
      // failure goes to stderr, which mac.sh sends to run.log, so that a missing screen is explained.
      if (!this.writeFailed) {
        this.writeFailed = true
        process.stderr.write(
          `ScreenReporter: cannot append to ${this.path}: ${String(error)}\n`,
        )
      }
    }
  }
}

/** The keys a scenario presses: letters, ␣ for a Space commit, a picked candidate, ⏎ and ⌫. */
export function typed(steps: Step[]): string {
  const keys: string[] = []
  for (const step of steps) {
    if (step.type === 'compose') {
      keys.push(step.letters ?? step.text)
      const commit = step.commit ?? 'space'
      if (commit === 'space') {
        keys.push('␣')
      } else if (commit !== 'none') {
        keys.push(commit.candidate)
      }
    } else if (step.type === 'enter') {
      keys.push('⏎')
    } else if (step.type === 'backspace') {
      keys.push(...Array<string>(step.times ?? 1).fill('⌫'))
    }
  }
  return keys.join(' ')
}

/** The editor's text, one quoted string per block. */
export function quoted(text: string): string {
  return text
    .split('\n')
    .map((block) => `"${block}"`)
    .join(' / ')
}

function firstLine(text: string): string {
  return text.split('\n').find((line) => line.trim() !== '') ?? text
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Terminal columns: CJK, kana and full-width forms take two. */
function width(text: string): number {
  let columns = 0
  for (const char of text) {
    const code = char.codePointAt(0)!
    columns +=
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6)
        ? 2
        : 1
  }
  return columns
}

function pad(text: string, columns: number): string {
  return text + ' '.repeat(Math.max(0, columns - width(text)))
}
