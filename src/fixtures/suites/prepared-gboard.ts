import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {inject} from 'vitest'
import {composes} from '../../keyboard.ts'

export function writePreparedGboard() {
  const project = inject('thumbjar')
  if (project?.device !== 'android') {
    return
  }
  const out =
    inject('thumbjarOutDir') ??
    (process.env.THUMBJAR_OUT_DIR ??= mkdtempSync(
      join(tmpdir(), 'thumbjar-device-'),
    ))
  const {keyboard, layout} = project
  const hash = composes(keyboard) ? '2' : '1'
  writeFileSync(
    join(out, 'gboard-layout.json'),
    JSON.stringify({keyboard, layout, hash}),
  )
}
