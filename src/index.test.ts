import {execFile} from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {promisify} from 'node:util'
import {expect, test} from 'vitest'
import {openJar, type Jar, type Keys, type Thumb} from './index.ts'

// The helpers a test file writes around a chain, each naming the side it takes and the side it returns.
function opened(text: string): Jar {
  return openJar().page('load', text)
}

function composing(chain: Jar, letters: string): Keys {
  return chain.thumb.keys(letters)
}

function committed(word: Keys, candidate: string): Thumb {
  return word.pick(candidate)
}

test('names a chain and its finger side in a helper', () => {
  const thumb = committed(composing(opened('x'), 'kyou'), '今日')

  expect(typeof thumb.enter).toBe('function')
})

test('exports the chain types from the built public types', () => {
  // Vitest runs from the package root.
  const types = readFileSync('dist/index.d.ts', 'utf8')

  const exported = types
    .match(/^export \{(.+)\}/m)?.[1]
    ?.split(',')
    .map((name) => name.trim())

  expect(exported).toEqual([
    'type Jar',
    'type Json',
    'type Keys',
    'type OpenJarOptions',
    'type Run',
    'type Step',
    'type Thumb',
    'UnsupportedStepsError',
    'openJar',
  ])
})

test('a `node:test` suite without Vitest type-checks and runs against `thumbjar`', async () => {
  // A package of its own outside this repository, with the built thumbjar copied in rather than linked:
  // Node resolves a link to its real path, where this repository's own Vitest would answer.
  const consumer = mkdtempSync(join(tmpdir(), 'thumbjar-consumer-'))
  try {
    const thumbjar = join(consumer, 'node_modules', 'thumbjar')
    mkdirSync(thumbjar, {recursive: true})
    cpSync('package.json', join(thumbjar, 'package.json'))
    cpSync('dist', join(thumbjar, 'dist'), {recursive: true})
    mkdirSync(join(consumer, 'node_modules', '@types'))
    symlinkSync(
      dirname(realpathSync('node_modules/@types/node/package.json')),
      join(consumer, 'node_modules', '@types', 'node'),
    )
    writeFileSync(
      join(consumer, 'package.json'),
      JSON.stringify({name: 'consumer', private: true, type: 'module'}),
    )
    writeFileSync(
      join(consumer, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'esnext',
          module: 'nodenext',
          moduleResolution: 'nodenext',
          types: ['node'],
          strict: true,
          noEmit: true,
          allowImportingTsExtensions: true,
          // A declaration file of thumbjar's that names a package the consumer lacks is an error.
          skipLibCheck: false,
        },
        include: ['*.test.ts'],
      }),
    )
    writeFileSync(
      join(consumer, 'jar.test.ts'),
      [
        "import assert from 'node:assert/strict'",
        "import {test} from 'node:test'",
        "import {openJar, UnsupportedStepsError, type Jar, type Run} from 'thumbjar'",
        '',
        "test('a chain outside `thumbjar run` says to start the command with it', async () => {",
        "  const chain: Jar = openJar({name: 'outside a run'})",
        "  const run: Promise<Run> = chain.thumb.type('x').run()",
        '  await assert.rejects(run, (error: Error) => {',
        '    assert.ok(!(error instanceof UnsupportedStepsError))',
        '    assert.match(error.message, /THUMBJAR_SESSION is not set/)',
        '    return true',
        '  })',
        '})',
        '',
      ].join('\n'),
    )
    const run = promisify(execFile)
    // Without the `NODE_PATH` a package manager's bin shim sets to its own store, through which this
    // repository's Vitest would answer.
    const {THUMBJAR_SESSION: _, NODE_PATH: __, ...env} = process.env
    const output = ({stdout}: {stdout: string}) => stdout

    // The consumer has no Vitest to resolve, whatever the machine around it holds.
    const vitest = await run(
      process.execPath,
      ['--input-type=module', '--eval', "import.meta.resolve('vitest')"],
      {cwd: consumer, env},
    ).then(
      () => 'resolved',
      (error: {stderr: string}) =>
        /Cannot find package 'vitest'/.test(error.stderr)
          ? 'not found'
          : error.stderr,
    )
    const types = await run(
      realpathSync('node_modules/.bin/tsc'),
      ['--project', join(consumer, 'tsconfig.json'), '--pretty', 'false'],
      {cwd: consumer, env},
    ).then(output, output)
    const tests = await run(
      process.execPath,
      ['--test', '--test-reporter=tap', 'jar.test.ts'],
      {cwd: consumer, env},
    ).then(output, output)

    expect({
      vitest,
      types: types.trim(),
      tests: tests.match(/^# (?:pass|fail) \d+$/gm),
    }).toEqual({
      vitest: 'not found',
      types: '',
      tests: ['# pass 1', '# fail 0'],
    })
  } finally {
    rmSync(consumer, {recursive: true, force: true})
  }
}, 60_000)
