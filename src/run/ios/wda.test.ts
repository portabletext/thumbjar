import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, expect, test, vi} from 'vitest'
import {wdaTarget} from './wda.ts'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, {recursive: true, force: true})
  }
  vi.unstubAllEnvs()
})

function home(packages: string[]) {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-wda-'))
  directories.push(directory)
  for (const path of packages) {
    mkdirSync(join(directory, path), {recursive: true})
    writeFileSync(
      join(directory, path, 'package.json'),
      JSON.stringify({version: '13.1.0'}),
    )
  }
  vi.stubEnv('HOME', directory)
}

const sysctl = () => Promise.resolve({status: 0, stdout: '1', stderr: ''})
const modules = '.thumbjar/appium/home/node_modules'

test('wdaTarget reads the copy nested in the driver', async () => {
  home([`${modules}/appium-xcuitest-driver/node_modules/appium-webdriveragent`])
  const target = await wdaTarget(sysctl as never)
  expect(target.version).toBe('13.1.0')
  expect(target.directory).toMatch(/\/wda\/13\.1\.0-arm64$/)
})

test('wdaTarget does not fall back to a hoisted appium-webdriveragent', async () => {
  home([`${modules}/appium-webdriveragent`])
  await expect(wdaTarget(sysctl as never)).rejects.toThrow(
    'cannot read the installed appium-webdriveragent version',
  )
})
