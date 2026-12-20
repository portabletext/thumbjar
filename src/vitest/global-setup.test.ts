import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'
import {CALLS_FILE, TESTS_FILE} from '../records.ts'
import {writeSession, type SessionFields} from '../session.ts'
import globalSetup from './global-setup.ts'

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'thumbjar-global-setup-'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(directory, {recursive: true, force: true})
})

const thumbjar = {
  version: 3 as const,
  device: 'android' as const,
  keyboard: 'en-US' as const,
}

/** The session `thumbjar run` writes for the device it prepared, named in `THUMBJAR_SESSION`. */
function prepared(session: Partial<SessionFields> = {}): string {
  const out = session.out ?? join(directory, 'out')
  mkdirSync(out, {recursive: true})
  const file = join(out, 'thumbjar-session.json')
  writeSession(file, {
    device: 'android',
    keyboard: 'en-US',
    pageUrl: 'http://localhost:8765/editor.html',
    keyMapFile: join(out, 'thumbjar-keys.json'),
    ...session,
    out,
  })
  vi.stubEnv('THUMBJAR_SESSION', file)
  return out
}

describe('the global setup', () => {
  test('accepts the matching tablet session', () => {
    const project = {
      ...thumbjar,
      device: 'ios' as const,
      form: 'tablet' as const,
    }
    const out = prepared({device: 'ios', form: 'tablet'})
    const provide = vi.fn()
    globalSetup({getProvidedContext: () => ({thumbjar: project}), provide})
    expect(provide.mock.calls).toEqual([['thumbjarOutDir', out]])
  })

  test.each(['phone', 'tablet'] as const)(
    'corrects a mismatched %s project',
    (form) => {
      prepared({device: 'ios', form: form === 'phone' ? 'tablet' : 'phone'})
      const project = {...thumbjar, device: 'ios' as const, form}
      expect(() =>
        globalSetup({getProvidedContext: () => ({thumbjar: project})}),
      ).toThrow(
        `thumbjar run --device ios${form === 'tablet' ? ' --form tablet' : ''} --keyboard en-US`,
      )
    },
  )
  test.each([
    {
      differs: 'keyboard',
      project: {device: 'android' as const, keyboard: 'ja-JP'},
      session: {device: 'android' as const, keyboard: 'en-US'},
      message:
        'This project types ja-JP on android, but `thumbjar run` prepared en-US on android. Start your command with `thumbjar run --device android --keyboard ja-JP --page <file.html> -- <command>`.',
    },
    {
      differs: 'device',
      project: {
        device: 'ios' as const,
        form: 'phone' as const,
        keyboard: 'en-US',
      },
      session: {device: 'android' as const, keyboard: 'en-US'},
      message:
        'This project types en-US on ios, but `thumbjar run` prepared en-US on android. Start your command with `thumbjar run --device ios --keyboard en-US --page <file.html> -- <command>`.',
    },
    {
      differs: 'layout',
      project: {
        device: 'android' as const,
        keyboard: 'en-US',
        layout: 'dvorak',
      },
      session: {device: 'android' as const, keyboard: 'en-US'},
      message:
        'This project types en-US (layout dvorak) on android, but `thumbjar run` prepared en-US on android. Start your command with `thumbjar run --device android --keyboard en-US --layout dvorak --page <file.html> -- <command>`.',
    },
  ])(
    'fails before any test when the session differs in its $differs, naming both',
    ({project, session, message}) => {
      const out = join(directory, 'out')
      mkdirSync(out)
      const sessionFile = join(out, 'thumbjar-session.json')
      writeSession(sessionFile, {
        ...session,
        pageUrl: 'http://localhost:8765/editor.html',
        out,
        keyMapFile: join(out, 'thumbjar-keys.json'),
      })
      vi.stubEnv('THUMBJAR_SESSION', sessionFile)
      const provide = vi.fn()

      expect(() =>
        globalSetup({
          getProvidedContext: () => ({thumbjar: {version: 3, ...project}}),
          provide,
        }),
      ).toThrow(message)
      expect(provide.mock.calls).toEqual([])
    },
  )

  test('provides the out directory of the matching session and leaves the records the run owns', () => {
    const out = prepared({
      out: join(directory, 'elsewhere', 'out'),
      device: 'android',
      keyboard: 'ru-RU',
      layout: 'ЙЦУКЕН',
    })
    // What an earlier Vitest invocation of the same command, or an `openJar` call before it, left.
    const kept = ['verdict.json', CALLS_FILE, TESTS_FILE]
    for (const name of kept) {
      writeFileSync(join(out, name), '{}\n')
    }
    const provided: Record<string, unknown> = {}

    globalSetup({
      getProvidedContext: () => ({
        thumbjar: {...thumbjar, keyboard: 'ru-RU', layout: 'ЙЦУКЕН'},
      }),
      provide: (key, value) => {
        provided[key] = value
      },
    })

    expect({
      provided,
      left: kept.map((name) => readFileSync(join(out, name), 'utf8')),
    }).toEqual({
      provided: {thumbjarOutDir: out},
      left: ['{}\n', '{}\n', '{}\n'],
    })
  })

  test('fails before any test without a session, naming the `thumbjar run` line', () => {
    vi.stubEnv('THUMBJAR_SESSION', undefined)

    expect(() => globalSetup({getProvidedContext: () => ({thumbjar})})).toThrow(
      'This project types en-US on android, but no `thumbjar run` prepared a device for it (THUMBJAR_SESSION is not set). Start your command with `thumbjar run --device android --keyboard en-US --page <file.html> -- <command>`.',
    )
  })

  test('fails before any test on a session it cannot read', () => {
    const file = join(directory, 'thumbjar-session.json')
    writeFileSync(file, '{}')
    vi.stubEnv('THUMBJAR_SESSION', file)

    expect(() => globalSetup({getProvidedContext: () => ({thumbjar})})).toThrow(
      `This project types en-US on android, but the device session in ${file} cannot be read. Start your command with \`thumbjar run --device android --keyboard en-US --page <file.html> -- <command>\`.`,
    )
  })

  test('quotes a layout with a space in the `thumbjar run` line', () => {
    prepared({keyboard: 'en-US'})

    expect(() =>
      globalSetup({
        getProvidedContext: () => ({
          thumbjar: {...thumbjar, layout: "English (UK) it's"},
        }),
      }),
    ).toThrow(
      `Start your command with \`thumbjar run --device android --keyboard en-US --layout 'English (UK) it'\\''s' --page <file.html> -- <command>\`.`,
    )
  })

  test('throws when thumbjar metadata is missing', () => {
    expect(() => globalSetup({getProvidedContext: () => ({})})).toThrow(
      'The global setup needs `thumbjar` in the provided context; define the project with `jarProject`.',
    )
  })
})
