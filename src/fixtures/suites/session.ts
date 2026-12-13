import {readSession, type Session} from '../../session.ts'

/**
 * The device this suite types on, which `thumbjar run` prepared and `THUMBJAR_SESSION` names, as the
 * driver reads it. The suites run under a `thumbjar run` of their own making, in `runSuite`.
 */
export function suiteSession(): Session {
  const file = process.env.THUMBJAR_SESSION
  const session = file === undefined ? undefined : readSession(file)
  if (session === undefined) {
    throw new Error(
      `This suite needs the device session thumbjar run writes; THUMBJAR_SESSION is ${String(file)}.`,
    )
  }
  return session
}
