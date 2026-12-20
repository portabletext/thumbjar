// The device `thumbjar run` prepared, written to the out directory once it is ready to type and named to
// the command the run starts in `THUMBJAR_SESSION`. `openJar` reads it instead of asking a test runner,
// so the core needs none.

import {randomUUID} from 'node:crypto'
import {readFileSync, writeFileSync} from 'node:fs'
import {isForm, type IosForm} from './ios/form.ts'

/**
 * The shape this thumbjar writes and reads. A reader that does not know a version refuses the file rather
 * than guessing at fields it has no meaning for.
 */
export const SESSION_VERSION = 2

/** The file `thumbjar run` writes in the out directory, which `THUMBJAR_SESSION` names in full. */
export const SESSION_FILE = 'thumbjar-session.json'

/** The device a run prepared, as the session file holds it. */
export type Session = {
  version: typeof SESSION_VERSION
  /**
   * This writing of the file, a new value each time one is written. A process that reads the session twice
   * tells one preparation's device from the next by it, whatever the paths around them.
   */
  id: string
  device: 'android' | 'ios'
  form?: IosForm
  /** The project's keyboard tag, and its layout where the platform has one. */
  keyboard: string
  layout?: string
  /** The page the run serves, which every call opens. */
  pageUrl: string
  /** The out directory of this run, which every artifact goes in. */
  out: string
  /** The key map the preparation walked, whether or not it is there: a run without one writes no map. */
  keyMapFile: string
  /**
   * `host:port` of the server the run hands the device's turn out on, while the command runs. Without one
   * a call waits only for the calls of its own process.
   */
  turnAddress?: string
  /** The Android device every adb call talks to. */
  serial?: string
  /** The simulator an iOS session opens on, and its iOS version. */
  udid?: string
  iosVersion?: string
  wdaPath?: string
  /** Where the Appium XCUITest server an iOS session opens through listens. */
  appiumUrl?: string
}

/** What `thumbjar run` knows about the device it prepared, which it writes as a session of its own. */
export type SessionFields = Omit<Session, 'version' | 'id'>

/**
 * Write `session` to `file`, for the command `thumbjar run` is about to start, under an id of this
 * writing's own. A process that read an earlier session from this path sees the new id and reads the
 * device, the keyboard and the key map again.
 */
export function writeSession(file: string, session: SessionFields): void {
  writeFileSync(
    file,
    `${JSON.stringify({version: SESSION_VERSION, id: randomUUID(), ...session}, null, 2)}\n`,
  )
}

/**
 * The session in `file`, or `undefined` when it is not there, is not this shape, or holds a version this
 * thumbjar does not know. A file half written is never read: `thumbjar run` writes it before it starts the
 * command that reads it.
 *
 * Every field a call drives the device from is checked, the optional ones included: a session naming a
 * simulator as an empty string would open the driver's own default instead of saying it cannot.
 */
export function readSession(file: string): Session | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return undefined
  }
  const session = parsed as Partial<Session>
  return session.version === SESSION_VERSION &&
    (session.device === 'android'
      ? session.form === undefined
      : session.device === 'ios' && isForm(session.form)) &&
    named(session.id) &&
    named(session.keyboard) &&
    named(session.pageUrl) &&
    named(session.out) &&
    named(session.keyMapFile) &&
    optionallyNamed(session.layout) &&
    optionallyNamed(session.turnAddress) &&
    optionallyNamed(session.serial) &&
    optionallyNamed(session.udid) &&
    optionallyNamed(session.iosVersion) &&
    optionallyNamed(session.wdaPath) &&
    optionallyNamed(session.appiumUrl)
    ? (session as Session)
    : undefined
}

/** Whether `value` names something: a string with something in it. */
function named(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** Whether `value` is absent or names something. A field written empty names nothing and is refused. */
function optionallyNamed(value: unknown): value is string | undefined {
  return value === undefined || named(value)
}
