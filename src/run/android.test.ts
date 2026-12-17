import {chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, onTestFinished, test} from 'vitest'
import type {execute} from '../process.ts'
import {android} from './android.ts'
import type {StageContext} from './backend.ts'

const STALE = JSON.stringify({os: 'Android 14 (API 34)', model: 'Pixel_7'})
const FRESH = {os: 'Android 16 (API 36)', model: 'sdk_gphone64_x86_64'}

/** A prepare stage over an `out` that holds the `ran-on.json` of an earlier run, whose `thumbjar prepare` writes `written`. */
function stage(written?: object) {
  const out = mkdtempSync(join(tmpdir(), 'thumbjar-android-'))
  onTestFinished(() => {
    chmodSync(out, 0o755)
    rmSync(out, {recursive: true, force: true})
  })
  writeFileSync(join(out, 'ran-on.json'), STALE)
  const run: typeof execute = () => {
    if (written !== undefined) {
      writeFileSync(join(out, 'ran-on.json'), JSON.stringify(written))
    }
    return Promise.resolve({status: 0, stdout: '', stderr: ''})
  }
  const context = {
    out,
    keyboard: 'en-US',
    pageUrl: 'http://localhost:8765/',
    booted: 1,
    reused: false,
    env: {},
    signal: AbortSignal.timeout(20_000),
    execute: run,
    output: () => {},
    errors: () => {},
    log: () => Promise.resolve(),
    timing: () => {},
    keep: () => ({exited: false}),
  } as StageContext
  mkdirSync(out, {recursive: true})
  return {out, context}
}

describe('the Android prepare stage', () => {
  test('records the ran-on.json its own prep wrote', async () => {
    const {context} = stage(FRESH)
    expect(await android.prepare(context)).toEqual({status: 0, ranOn: FRESH})
  })

  test('records no ranOn from the file an earlier run left when its own prep wrote none', async () => {
    const {context} = stage()
    expect(await android.prepare(context)).toEqual({status: 0})
  })

  test('records no ranOn when the earlier run’s file cannot be removed, rather than reading it', async () => {
    const {out, context} = stage()
    // A directory that cannot be written to keeps its entries: the file stays, readable.
    chmodSync(out, 0o555)
    expect(await android.prepare(context)).toEqual({status: 0})
  })
})
