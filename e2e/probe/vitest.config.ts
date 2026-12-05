import {fileURLToPath} from 'node:url'
import {deviceProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

// thumbjar run selects a project by test file. Limit each matrix job to its keyboard.
const keyboards = ['en', 'ja'] as const
const selected = process.env.PROBE_KEYBOARD
if (selected && !keyboards.some((keyboard) => keyboard === selected)) {
  throw new Error(`Unknown probe keyboard: ${selected}`)
}

export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../../node_modules/.vite', import.meta.url)),
  test: {
    projects: keyboards
      .filter((keyboard) => !selected || keyboard === selected)
      .map((keyboard) =>
        deviceProject({
          keyboard,
          page: 'page/editor.html',
          include: ['probe/pages.test.ts'],
        }),
      ),
  },
})
