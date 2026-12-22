import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import type {FieldRect} from '../../gboard/field.ts'
import {composes} from '../../keyboard.ts'
import {suiteSession} from './session.ts'

export const fieldRect: FieldRect = {
  x: 100,
  y: 100,
  width: 200,
  height: 30,
  devicePixelRatio: 1,
  viewportLeft: 0,
  viewportTop: 0,
  scale: 1,
}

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
