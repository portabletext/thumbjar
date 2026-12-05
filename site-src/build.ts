// Writes site/index.html from the files in site-src/. Run with `pnpm site`.
// The page is static: code is highlighted here, so the site needs no build.
import {readFile, writeFile} from 'node:fs/promises'
import {codeToHtml} from 'shiki'

const source = new URL('./', import.meta.url)
const read = (name: string) => readFile(new URL(name, source), 'utf8')

let html = await read('page.html')

const styles = (await read('style.css')).trim()
html = html.replace('/* style.css */', () => styles)

const copyScript = (await read('copy.js')).trim()
html = html.replace('/* copy.js */', () => copyScript)

for (const match of html.matchAll(/<!-- code:(\w+):([\w.-]+) -->/g)) {
  const [marker, lang, file] = match
  if (!lang || !file) {
    continue
  }
  const code = (await read(`${file}.txt`)).trimEnd()
  const highlighted = await codeToHtml(code, {
    lang,
    themes: {light: 'github-light', dark: 'github-dark'},
    defaultColor: false,
  })
  html = html.replace(marker, () => highlighted)
}

await writeFile(new URL('../site/index.html', source), html)
