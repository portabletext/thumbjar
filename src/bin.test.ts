import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {expect, test} from 'vitest'

const BIN = fileURLToPath(new URL('./bin.ts', import.meta.url))

/**
 * Runs `thumbjar` with `args` in an empty temporary directory. Every case here is rejected before setup imports
 * anything, so none of them touches a host tool.
 */
function thumbjar(...args: string[]) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    timeout: 20_000,
    killSignal: 'SIGKILL',
  })
  return {
    status: result.status,
    usage: result.stderr.startsWith('Usage:'),
    unknown: /Unknown option '([^']+)'/.exec(result.stderr)?.[1],
  }
}

test.each([
  {args: ['setup'], why: 'no platform'},
  {args: ['setup', 'linux'], why: 'an unknown platform'},
  {args: ['setup', 'android', 'ios'], why: 'two platforms'},
  {args: ['setup', '--with-kvm'], why: '--with-kvm without a platform'},
  {args: ['setup', 'ios', '--with-kvm'], why: '--with-kvm on ios'},
])('`thumbjar $args` is a usage error: $why', ({args}) => {
  expect(thumbjar(...args)).toEqual({
    status: 2,
    usage: true,
    unknown: undefined,
  })
})

test('the usage names both platforms and keeps --with-kvm on android', () => {
  const result = spawnSync(process.execPath, [BIN, '--help'], {
    encoding: 'utf8',
    timeout: 20_000,
    killSignal: 'SIGKILL',
  })
  expect(result.stdout).toContain('thumbjar setup <android|ios> [--with-kvm]')
  expect(result.stdout).toContain(
    'With --with-kvm on Linux, which android takes and ios does not',
  )
})
