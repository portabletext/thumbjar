import {fileURLToPath} from 'node:url'
import {deviceProject} from 'thumbjar/vitest'
import {defineConfig} from 'vitest/config'

const keyboard = process.env.THUMBJAR_GBOARD_EVENTS_LANGUAGE
if (keyboard !== 'en' && keyboard !== 'ja') {
  throw new Error('Set THUMBJAR_GBOARD_EVENTS_LANGUAGE to en or ja')
}

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../node_modules/.vite', import.meta.url)),
  test: {
    projects: [
      deviceProject({
        keyboard,
        page: 'page/editor.html',
        include: ['tests/gboard-events.test.ts'],
      }),
    ],
  },
})
