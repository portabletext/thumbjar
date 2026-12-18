// Writes site/index.html from the files in site-src/. Run with `pnpm site`.
// The page is static: code is highlighted here, so the site needs no build.
import {readFile, writeFile} from 'node:fs/promises'
import {codeToHtml} from 'shiki'

const source = new URL('./', import.meta.url)
const read = (name: string) => readFile(new URL(name, source), 'utf8')

let html = await read('page.html')

function fill(marker: string, content: string) {
  const parts = html.split(marker)
  if (parts.length !== 2) {
    throw new Error(
      `page.html needs ${marker} exactly once, found ${parts.length - 1}`,
    )
  }
  html = parts.join(content)
}

fill('/* style.css */', (await read('style.css')).trim())
fill('/* copy.js */', (await read('copy.js')).trim())

for (const [marker, body] of html.matchAll(/<!--\s*code:([\s\S]*?)-->/g)) {
  const [, lang, file] = /^(\w+):([\w.-]+) $/.exec(body ?? '') ?? []
  if (!lang || !file) {
    throw new Error(`page.html has a malformed marker: ${marker}`)
  }
  const code = (await read(`${file}.txt`)).trimEnd()
  const highlighted = await codeToHtml(code, {
    lang,
    themes: {light: 'github-light', dark: 'github-dark'},
    defaultColor: false,
  })
  fill(marker, highlighted)
}

await writeFile(new URL('../site/index.html', source), html)
