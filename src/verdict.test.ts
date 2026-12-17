import {spawn} from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'
import {type Verdict, writeVerdict} from './verdict.ts'

let directory: string
let root: string
let outDir: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'thumbjar-verdict-'))
  root = join(directory, 'project')
  outDir = join(root, 'out')
  mkdirSync(join(root, 'test'), {recursive: true})
  writeFileSync(join(root, 'test', 'a.test.ts'), '')
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(directory, {recursive: true, force: true})
})

const entry = (file: string, project = 'other') => ({
  project,
  platform: 'android' as const,
  file,
  name: 't',
  outcome: 'passed' as const,
  artifacts: [],
})

const write = () =>
  writeVerdict({
    outDir,
    root,
    project: 'device',
    file: 'test/b.test.ts',
    tests: [entry('test/b.test.ts', 'device')],
    thumbjar: '0.0.0',
  })

const read = () =>
  JSON.parse(readFileSync(join(outDir, 'verdict.json'), 'utf8')) as Verdict

describe(writeVerdict.name, () => {
  test('leaves a file at the old fixed temporary path untouched and leaves no temporary behind', () => {
    mkdirSync(outDir)
    const planted = join(outDir, 'verdict.json.tmp')
    writeFileSync(planted, 'planted')
    write()
    expect(readFileSync(planted, 'utf8')).toBe('planted')
    expect(read().tests.map((test) => test.file)).toEqual(['test/b.test.ts'])
    expect(readdirSync(outDir).sort()).toEqual([
      'verdict.json',
      'verdict.json.tmp',
    ])
  })

  test('drops earlier entries whose file is absolute or outside the root', () => {
    mkdirSync(outDir)
    writeFileSync(join(directory, 'outside.test.ts'), '')
    const earlier: Verdict = {
      version: 1,
      thumbjar: '0.0.0',
      counts: {} as Verdict['counts'],
      tests: [
        entry('test/a.test.ts'),
        entry(join(root, 'test', 'a.test.ts')),
        entry('../outside.test.ts', 'device'),
        entry('test/../../outside.test.ts'),
        entry('/etc/passwd', 'device'),
      ],
    }
    writeFileSync(join(outDir, 'verdict.json'), JSON.stringify(earlier))
    write()
    expect(read().tests.map(({project, file}) => `${project} ${file}`)).toEqual(
      ['other test/a.test.ts', 'device test/b.test.ts'],
    )
  })

  test('replaces, with a warning, an earlier file that is not a version 1 verdict', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mkdirSync(outDir)
    writeFileSync(
      join(outDir, 'verdict.json'),
      JSON.stringify({
        version: 1,
        tests: [entry('test/a.test.ts'), {file: 'test/a.test.ts'}],
      }),
    )
    write()
    expect(read().tests.map((test) => test.file)).toEqual(['test/b.test.ts'])
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('is not a version 1 verdict'),
    )
  })

  test("keeps an earlier run's entry with what that run ran on, and writes this run's with its own", () => {
    mkdirSync(outDir)
    writeFileSync(join(root, 'test', 'b.test.ts'), '')
    const earlierRun = {os: 'Android 16 (API 36)', keyboard: '15.0.04'}
    const thisRun = {os: 'Android 16 (API 36)', keyboard: '15.1.08'}
    writeVerdict({
      outDir,
      root,
      project: 'device',
      file: 'test/a.test.ts',
      tests: [{...entry('test/a.test.ts', 'device'), ranOn: earlierRun}],
      thumbjar: '0.0.0',
    })
    writeVerdict({
      outDir,
      root,
      project: 'device',
      file: 'test/b.test.ts',
      tests: [{...entry('test/b.test.ts', 'device'), ranOn: thisRun}],
      thumbjar: '0.0.0',
    })
    expect(read().tests.map(({file, ranOn}) => ({file, ranOn}))).toEqual([
      {file: 'test/a.test.ts', ranOn: earlierRun},
      {file: 'test/b.test.ts', ranOn: thisRun},
    ])
  })

  test('writes no ranOn on an entry that came without one', () => {
    write()
    expect(Object.keys(read().tests[0]!)).toEqual([
      'project',
      'platform',
      'file',
      'name',
      'outcome',
      'artifacts',
    ])
  })

  test('takes over a lock its holder left behind long ago', () => {
    mkdirSync(outDir)
    const lock = join(outDir, 'verdict.json.lock')
    writeFileSync(lock, '')
    const longAgo = new Date(Date.now() - 60_000)
    utimesSync(lock, longAgo, longAgo)
    write()
    expect(read().tests.map((test) => test.file)).toEqual(['test/b.test.ts'])
    expect(readdirSync(outDir)).toEqual(['verdict.json'])
  })

  test('keeps every entry when processes of several projects write at once', async () => {
    const processes = 6
    const writes = 25
    for (let p = 0; p < processes; p++) {
      for (let w = 0; w < writes; w++) {
        writeFileSync(join(root, 'test', `p${p}-${w}.test.ts`), '')
      }
    }
    // Each process writes a new file of its own project each time, so an entry another process's write
    // dropped is never written again. All start at the same moment.
    const script = `
      const {writeVerdict} = await import(process.argv[1])
      const [outDir, root, project, writes, start] = process.argv.slice(2)
      while (Date.now() < Number(start)) {}
      for (let w = 0; w < Number(writes); w++) {
        const file = 'test/' + project + '-' + w + '.test.ts'
        writeVerdict({
          outDir,
          root,
          project,
          file,
          tests: [{project, platform: 'android', file, name: 't', outcome: 'passed', artifacts: []}],
          thumbjar: '0.0.0',
        })
      }
    `
    const start = String(Date.now() + 1000)
    const exits = await Promise.all(
      Array.from(
        {length: processes},
        (_, p) =>
          new Promise<string>((done) => {
            const child = spawn(
              process.execPath,
              [
                '--input-type=module',
                '--eval',
                script,
                fileURLToPath(new URL('verdict.ts', import.meta.url)),
                outDir,
                root,
                `p${p}`,
                String(writes),
                start,
              ],
              {stdio: ['ignore', 'ignore', 'pipe']},
            )
            let stderr = ''
            child.stderr.on('data', (chunk) => (stderr += chunk))
            child.on('close', (code) => done(`${code} ${stderr}`.trim()))
          }),
      ),
    )
    expect({
      exits,
      entries: read().tests.length,
      counts: read().counts.passed,
      leftovers: readdirSync(outDir).filter((name) => name !== 'verdict.json'),
    }).toEqual({
      exits: Array.from({length: processes}, () => '0'),
      entries: processes * writes,
      counts: processes * writes,
      leftovers: [],
    })
  }, 30_000)
})
