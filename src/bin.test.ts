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

test.each([
  {args: ['run'], why: 'no flags and no command'},
  {
    args: [
      'run',
      '--keyboard',
      'en-US',
      '--page',
      'dist/index.html',
      '--',
      'x',
    ],
    why: 'no --device',
  },
  {
    args: [
      'run',
      '--device',
      'android',
      '--page',
      'dist/index.html',
      '--',
      'x',
    ],
    why: 'no --keyboard',
  },
  {
    args: ['run', '--device', 'android', '--keyboard', 'en-US', '--', 'x'],
    why: 'no --page',
  },
  {
    args: [
      'run',
      '--device',
      'linux',
      '--keyboard',
      'en-US',
      '--page',
      'dist/index.html',
      '--',
      'x',
    ],
    why: 'a device neither backend drives',
  },
  {
    args: [
      'run',
      '--device',
      'android',
      '--keyboard',
      'en-US',
      '--page',
      'dist/index.html',
    ],
    why: 'no `--` at all',
  },
  {
    args: [
      'run',
      '--device',
      'android',
      '--keyboard',
      'en-US',
      '--page',
      'dist/index.html',
      '--',
    ],
    why: 'a `--` with no command after it',
  },
  {
    args: [
      'run',
      '--device',
      'android',
      '--keyboard',
      'en-US',
      '--page',
      'dist/index.html',
      'vitest',
      'run',
    ],
    why: 'a command without the `--` before it',
  },
  {
    args: [
      'run',
      'stray',
      '--device',
      'android',
      '--keyboard',
      'en-US',
      '--page',
      'dist/index.html',
      '--',
      'node',
      '-e',
      '0',
    ],
    why: 'a word before `--`, which is neither a flag nor part of the command',
  },
  {
    args: [
      'run',
      'node',
      '--device',
      'android',
      '--keyboard',
      'en-US',
      '--page',
      'dist/index.html',
      '--',
    ],
    why: 'nothing after `--`, with the command written before it',
  },
  {
    args: [
      'run',
      '--device',
      'android',
      '--keyboard',
      'en-US',
      '--page',
      'dist/index.html',
      '--port',
      '0',
      '--',
      'x',
    ],
    why: 'a port outside 1 to 65535',
  },
  {
    args: [
      'run',
      '--device',
      'ios',
      '--keyboard',
      'en-US',
      '--page',
      'dist/index.html',
      '--layout',
      'dvorak',
      '--',
      'x',
    ],
    why: '--layout on ios, where there is no Gboard layout to name',
  },
  {
    args: [
      'run',
      '--device',
      'ios',
      '--keyboard',
      'ja-JP',
      '--page',
      'dist/index.html',
      '--layout',
      'kana',
      '--',
      'x',
    ],
    why: '--layout on ios, before the keyboard it would be resolved against',
  },
])('`thumbjar $args` is a usage error: $why', ({args}) => {
  expect(thumbjar(...args)).toEqual({
    status: 2,
    usage: true,
    unknown: undefined,
  })
})

test('the usage names the run flags and the command after `--`', () => {
  const result = spawnSync(process.execPath, [BIN, '--help'], {
    encoding: 'utf8',
    timeout: 20_000,
    killSignal: 'SIGKILL',
  })
  expect(result.stdout).toContain(
    'thumbjar run --device <android|ios> --keyboard <tag> --page <file.html> [--layout <name>] [--port 8765] -- <command...>',
  )
})
