import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {composes} from '../../keyboard.ts'
import {suiteSession} from './session.ts'

export function writePreparedGboard() {
  const session = suiteSession()
  if (session.device !== 'android') {
    return
  }
  const {keyboard, layout, out} = session
  const hash = composes(keyboard) ? '2' : '1'
  writeFileSync(
    join(out, 'gboard-layout.json'),
    JSON.stringify({keyboard, layout, hash}),
  )
}
