import {spawnSync} from 'node:child_process'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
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
  {args: ['setup', 'android', '--tablet'], why: 'tablet setup on Android'},
  ...[
    ['android', 'phone'],
    ['ios', 'unknown'],
  ].map(([device, form]) => ({
    args: [
      'run',
      '--device',
      device!,
      '--form',
      form!,
      '--keyboard',
      'en-US',
      '--page',
      'page.html',
      '--',
      'x',
    ],
    why: 'unsupported form',
  })),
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
  {
    args: [
      'run',
      '--device',
      'android',
      '--keyboard',
      'en-US',
      '--page',
      'dist/index.html',
      '--url',
      'http://localhost:5173/',
      '--',
      'x',
    ],
    why: 'both --page and --url, two pages for one run',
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
      '--server',
      'vite',
      '--',
      'x',
    ],
    why: '--server with --page, which the run serves itself',
  },
  {
    args: [
      'run',
      '--device',
      'android',
      '--keyboard',
      'en-US',
      '--server',
      'vite',
      '--',
      'x',
    ],
    why: '--server without --url, so no URL to wait for',
  },
  {
    args: [
      'run',
      '--device',
      'android',
      '--keyboard',
      'en-US',
      '--url',
      'http://localhost:5173/',
      '--port',
      '5173',
      '--',
      'x',
    ],
    why: '--port with --url, whose port is in the URL',
  },
  {
    args: [
      'run',
      '--device',
      'android',
      '--keyboard',
      'en-US',
      '--url',
      'file:///tmp/index.html',
      '--',
      'x',
    ],
    why: 'a --url that is not http or https',
  },
  {
    args: [
      'run',
      '--device',
      'android',
      '--keyboard',
      'en-US',
      '--url',
      'localhost:5173',
      '--',
      'x',
    ],
    why: 'a --url without its scheme',
  },
  {
    args: [
      'run',
      '--device',
      'android',
      '--keyboard',
      'en-US',
      '--url',
      'http://localhost:5173/',
      '--server',
      '',
      '--',
      'x',
    ],
    why: 'an empty --server',
  },
])('`thumbjar $args` is a usage error: $why', ({args}) => {
  expect(thumbjar(...args)).toEqual({
    status: 2,
    usage: true,
    unknown: undefined,
  })
})

test('passes an explicit iOS form to the run', () => {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-form-'))
  try {
    const hooks = join(directory, 'hooks.mjs')
    writeFileSync(
      hooks,
      `import {registerHooks} from 'node:module'
registerHooks({load(url,context,next){if(url.endsWith('/run/run.ts'))return {format:'module',shortCircuit:true,source:'export async function run(options){process.stdout.write(options.form);return 0}'};return next(url,context)}})`,
    )
    for (const form of ['tablet', 'phone']) {
      const result = spawnSync(
        process.execPath,
        [
          '--import',
          hooks,
          BIN,
          'run',
          '--device',
          'ios',
          '--form',
          form,
          '--keyboard',
          'en-US',
          '--page',
          'dist/index.html',
          '--',
          'x',
        ],
        {encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL'},
      )
      expect(result.stdout).toBe(form)
    }
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})

test('the usage names the run flags and the command after `--`', () => {
  const result = spawnSync(process.execPath, [BIN, '--help'], {
    encoding: 'utf8',
    timeout: 20_000,
    killSignal: 'SIGKILL',
  })
  expect(result.stdout).toContain(
    'thumbjar run --device <android|ios> --keyboard <tag> --page <file.html> [--layout <name>] [--form <phone|tablet>] [--port 8765] -- <command...>',
  )
  expect(result.stdout).toContain(
    'thumbjar run --device <android|ios> --keyboard <tag> --url <url> [--server <command>] [--layout <name>] [--form <phone|tablet>] -- <command...>',
  )
})

test('`thumbjar run` serves the page on 8765 without --port, and on the port it is given with it, as a number', () => {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-port-'))
  try {
    // Replaces the run with a stand-in that prints the options bin.ts dispatched to it.
    const hooks = join(directory, 'hooks.mjs')
    writeFileSync(
      hooks,
      `import {registerHooks} from 'node:module'
registerHooks({load(url,context,next){if(url.endsWith('/run/run.ts'))return {format:'module',shortCircuit:true,source:'export async function run(options){process.stdout.write(JSON.stringify(options.port));return 0}'};return next(url,context)}})
`,
    )
    const ports = [[], ['--port', '9123'], ['--port', '08765']].map((flags) => {
      const result = spawnSync(
        process.execPath,
        [
          '--import',
          hooks,
          BIN,
          'run',
          '--device',
          'android',
          '--keyboard',
          'en-US',
          '--page',
          'dist/index.html',
          ...flags,
          '--',
          'x',
        ],
        {encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL'},
      )
      return {status: result.status, port: result.stdout}
    })
    expect(ports).toEqual([
      {status: 0, port: '"8765"'},
      {status: 0, port: '"9123"'},
      {status: 0, port: '"8765"'},
    ])
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})

test('`thumbjar run --url` hands the run the URL and the server command, and no port or page', () => {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-url-'))
  try {
    // Replaces the run with a stand-in that prints the page options bin.ts dispatched to it.
    const hooks = join(directory, 'hooks.mjs')
    writeFileSync(
      hooks,
      `import {registerHooks} from 'node:module'
registerHooks({load(url,context,next){if(url.endsWith('/run/run.ts'))return {format:'module',shortCircuit:true,source:'export async function run(options){process.stdout.write(JSON.stringify({page:options.page,port:options.port,url:options.url,server:options.server}));return 0}'};return next(url,context)}})
`,
    )
    const dispatched = [
      [],
      ['--server', 'vite --host 127.0.0.1 --port 5173 --strictPort'],
    ].map((flags) => {
      const result = spawnSync(
        process.execPath,
        [
          '--import',
          hooks,
          BIN,
          'run',
          '--device',
          'android',
          '--keyboard',
          'en-US',
          '--url',
          'http://localhost:5173/',
          ...flags,
          '--',
          'x',
        ],
        {encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL'},
      )
      return {
        status: result.status,
        options: JSON.parse(result.stdout || 'null') as unknown,
      }
    })
    expect(dispatched).toEqual([
      {status: 0, options: {url: 'http://localhost:5173/'}},
      {
        status: 0,
        options: {
          url: 'http://localhost:5173/',
          server: 'vite --host 127.0.0.1 --port 5173 --strictPort',
        },
      },
    ])
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})
