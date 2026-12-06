import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, beforeEach, describe, expect, test} from 'vitest'
import {JAR_SHA256, PATCH_SHA256, packagedJar} from './u2-jar.ts'

const foo = {
  data: 'foo',
  sha256: '2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae',
}
const bar = {
  data: 'bar',
  sha256: 'fcde2b2edba56bf408601fb721fe9b5c338d10ee429ea04fae5511b68fbf8fb9',
}

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'u2-jar-'))
})

afterEach(() => {
  rmSync(directory, {recursive: true, force: true})
})

describe(packagedJar.name, () => {
  test("returns `vendor/u2/u2.jar` in thumbjar's package, whose sha256 is the pinned one", () => {
    expect(packagedJar()).toEqual(
      fileURLToPath(new URL('../../vendor/u2/u2.jar', import.meta.url)),
    )
  })

  test('returns a jar with the expected hash', () => {
    const path = join(directory, 'u2.jar')
    writeFileSync(path, foo.data)

    expect(packagedJar({path, sha256: foo.sha256})).toEqual(path)
  })

  test('rejects a jar with another hash, naming its path and both hashes', () => {
    const path = join(directory, 'u2.jar')
    writeFileSync(path, bar.data)

    expect(() => packagedJar({path, sha256: foo.sha256})).toThrowError(
      `The uiautomator2 server jar ${path} has sha256 ${bar.sha256}, expected ${foo.sha256}. Reinstall thumbjar.`,
    )
  })

  test('rejects a missing jar, naming its path', () => {
    const path = join(directory, 'u2.jar')

    expect(() => packagedJar({path, sha256: foo.sha256})).toThrowError(
      `The uiautomator2 server jar ${path} is missing. Reinstall thumbjar.`,
    )
  })
})

test('pins the sha256 of `vendor/u2/u2.jar`', () => {
  const jar = readFileSync(new URL('../../vendor/u2/u2.jar', import.meta.url))

  expect(JAR_SHA256).toEqual(createHash('sha256').update(jar).digest('hex'))
})

test('pins the sha256 of `vendor/u2/events.patch`, the patch `vendor/u2/u2.jar` was built from', () => {
  const patch = readFileSync(
    new URL('../../vendor/u2/events.patch', import.meta.url),
  )

  expect(PATCH_SHA256).toEqual(createHash('sha256').update(patch).digest('hex'))
})

test("`vendor/u2/build.sh`'s archive checks fail when a reader fails", () => {
  const result = spawnSync(
    'bash',
    [fileURLToPath(new URL('../../vendor/u2/checks.test.sh', import.meta.url))],
    {encoding: 'utf8'},
  )

  expect({
    status: result.status,
    failed: result.stdout
      .split('\n')
      .filter((line) => line.startsWith('not ok')),
    stderr: result.stderr,
  }).toEqual({status: 0, failed: [], stderr: ''})
})
