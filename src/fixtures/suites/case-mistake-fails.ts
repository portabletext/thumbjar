import {beforeEach, test, vi} from 'vitest'
import type {Thumb} from '../../chain.ts'
import {PageExceptionError} from '../../device/cdp.ts'
import {expectPageException, jar} from '../../vitest/jar.ts'

// Tests whose caret tap is refused as a mistake in the case, on the fake Gboard device, each ending in another
// way: under `test.fails`, caught and passed, caught and skipped, caught and followed by a healthy call, and
// caught on a Vitest retry before a passing one. Each fails the file and its report.

/** Chrome's hierarchy: the address bar outside the web view, and the field inside it. */
const CHROME_DUMP = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node class="android.widget.EditText" package="com.android.chrome" resource-id="com.android.chrome:id/url_bar" bounds="[210,136][670,267]" />
  <node class="android.webkit.WebView" package="com.android.chrome" bounds="[0,275][1080,1520]">
    <node class="android.widget.EditText" package="com.android.chrome" resource-id="ed" bounds="[21,296][1063,1406]" />
  </node>
</hierarchy>`

beforeEach(() => {
  globalThis.gboardDevice.reset()
  globalThis.gboardDevice.caretDump = CHROME_DUMP
  globalThis.gboardDevice.caret = {
    refused:
      'text is selected (0 to 1 in UTF-16 offsets), so there is no caret to tap',
    caseMistake: true,
  }
  vi.useFakeTimers()
})

/** Run `chain` while the fake timers run, and answer what `.run()` returned. */
async function drive(chain: Pick<Thumb, 'run'>) {
  const running = chain.run()
  await vi.runAllTimersAsync()
  return running
}

/** The refusal of the first call is spent: the next call finds a caret to tap. */
function mistakeSpent() {
  globalThis.gboardDevice.caret = undefined
}

test.fails('Scenario: A refused caret tap under test.fails', async (context) => {
  await drive(jar(context).thumb.tapCaret())
})

test('Scenario: A refused caret tap, caught, and the test passes', async (context) => {
  await drive(jar(context).thumb.tapCaret()).catch(() => {})
})

test('Scenario: A refused caret tap, caught, then a skip', async (context) => {
  await drive(jar(context).thumb.tapCaret()).catch(() => {})
  context.skip('caught it')
})

test('Scenario: A refused caret tap, caught, then a healthy call', async (context) => {
  await drive(jar(context).thumb.tapCaret()).catch(() => {})
  mistakeSpent()
  await drive(jar(context).thumb.enter())
})

test(
  'Scenario: A refused caret tap on the first attempt, a healthy retry',
  {retry: 1},
  async (context) => {
    if (context.task.result?.retryCount === 0) {
      await drive(jar(context).thumb.tapCaret()).catch(() => {})
      throw new Error('the first attempt gives up')
    }
    mistakeSpent()
    await drive(jar(context).thumb.enter())
  },
)

test.fails('Scenario: A refused caret tap, caught, then the declared page exception', async (context) => {
  await drive(jar(context).thumb.tapCaret()).catch(() => {})
  mistakeSpent()
  globalThis.gboardDevice.pageActionErrors = [
    new PageExceptionError(
      'Uncaught in `window.__thumbjar.action("load")`: Error: getSnapshot failed',
    ),
  ]
  await drive(
    expectPageException(context, /getSnapshot failed/).page('load', 'foo'),
  )
})

test.fails('Scenario: The declared page exception, with no mistake in the case', async (context) => {
  mistakeSpent()
  globalThis.gboardDevice.pageActionErrors = [
    new PageExceptionError(
      'Uncaught in `window.__thumbjar.action("load")`: Error: getSnapshot failed',
    ),
  ]
  await drive(
    expectPageException(context, /getSnapshot failed/).page('load', 'foo'),
  )
})
