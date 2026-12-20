import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect, onTestFinished, test} from 'vitest'
import {readSession, writeSession} from './session.ts'

test.each(['phone', 'tablet'] as const)(
  'requires a current iOS session with form %s',
  (form) => {
    const directory = mkdtempSync(join(tmpdir(), 'thumbjar-session-'))
    onTestFinished(() => rmSync(directory, {recursive: true, force: true}))
    const file = join(directory, 'session.json')
    const fields = {
      device: 'ios' as const,
      form,
      keyboard: 'en-US',
      pageUrl: 'page',
      out: directory,
      keyMapFile: 'keys',
    }
    writeSession(file, fields)
    const session = readSession(file)
    expect(session).toEqual({...fields, version: 2, id: session?.id})
    for (const invalid of [
      {version: 1},
      {form: undefined},
      {form: 'other'},
      {device: 'android'},
    ]) {
      writeFileSync(file, JSON.stringify({...session, ...invalid}))
      expect(readSession(file)).toBeUndefined()
    }
  },
)
