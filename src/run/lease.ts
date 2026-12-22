import {randomBytes} from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmdirSync,
} from 'node:fs'
import {join} from 'node:path'

/**
 * Where the leases of this user's thumbjar runs are kept: one fixed directory, so that runs started from any
 * working directory, with any `TMPDIR` or `HOME`, find each other's.
 */
const REGISTRY = `/tmp/thumbjar-leases-${process.getuid?.()}`

/** How often a contender looks again when the lease it found turned over while it read it. */
const LOOKS = 8

/** A token is its holder's PID and a nonce, so two holders never share one and a PID alone never names it. */
const TOKEN = /^([1-9]\d*)-[0-9a-f]{16}$/

/**
 * Why a lease was not taken: `pid` is the process that holds it, or `undefined` when the registry does not say who
 * does, which is never taken to mean nobody.
 */
export class LeaseBusy extends Error {
  readonly pid: number | undefined
  constructor(pid: number | undefined, entry: string) {
    super(
      pid === undefined
        ? `${entry} does not say which process holds it`
        : `held by the process with PID ${pid}`,
    )
    this.pid = pid
  }
}

/**
 * Takes the lease named `resource` for this process, or throws {@link LeaseBusy} when another holds it or when it
 * cannot be told who does. It ends only with `release`, or with its process: a lease whose holder is gone is taken
 * over, and one whose holder is alive never is, however long it has been held.
 *
 * A lease is a directory named `resource` that holds one empty directory for its holder, which a holder publishes
 * whole by renaming a directory it prepared onto that name. A rename onto a directory that holds anything fails,
 * so one contender wins, and onto an empty one succeeds, so a lease whose holder left is simply taken. Nothing ever
 * removes a name recursively: a holder removes its own token and a contender the token of a holder that is gone,
 * each only as the exact path it read, which a successor's token can never be.
 *
 * It assumes what thumbjar runs on one host as one user share: this registry, and the PIDs it names. A PID that has
 * been reused by another process keeps a lease from being taken, and nothing here stops a process that does not ask.
 */
export function acquire(
  resource: string,
  registry: string = REGISTRY,
): {release: () => void} {
  privateDirectory(registry)
  const entry = join(registry, resource)
  const stage = mkdtempSync(join(registry, '.stage-'))
  const token = `${process.pid}-${randomBytes(8).toString('hex')}`
  mkdirSync(join(stage, token))
  const abandon = () => {
    rmdirSync(join(stage, token))
    rmdirSync(stage)
  }
  try {
    for (let look = 0; look < LOOKS; look++) {
      try {
        renameSync(stage, entry)
        return release(entry, token)
      } catch (error) {
        if (!occupied(error)) {
          throw error
        }
      }
      let holders: string[]
      try {
        holders = readdirSync(entry)
      } catch (error) {
        if (code(error) === 'ENOENT') {
          continue
        }
        throw new LeaseBusy(undefined, entry)
      }
      if (holders.length === 0) {
        // Released between the rename and the read: the name is free to rename onto again.
        continue
      }
      const holder = holders.length === 1 ? TOKEN.exec(holders[0]!) : null
      if (holder === null) {
        throw new LeaseBusy(undefined, entry)
      }
      const pid = Number(holder[1])
      if (alive(pid)) {
        throw new LeaseBusy(pid, entry)
      }
      try {
        rmdirSync(join(entry, holders[0]!))
      } catch (error) {
        if (code(error) !== 'ENOENT') {
          throw new LeaseBusy(undefined, entry)
        }
      }
    }
    throw new LeaseBusy(undefined, entry)
  } catch (error) {
    try {
      abandon()
    } catch {}
    throw error
  }
}

/**
 * Gives up the lease whose holder is `token`, which only removes that token. The name is then an empty directory, which
 * a contender renames onto or removes while it is empty, and which no removal here can take from a holder that has
 * already replaced it. Never throws: the run it ends has its own result, and a token that stays names a process that
 * ends, after which it is taken over.
 */
function release(entry: string, token: string) {
  let released = false
  return {
    release: () => {
      if (released) {
        return
      }
      released = true
      try {
        rmdirSync(join(entry, token))
      } catch (error) {
        if (code(error) !== 'ENOENT') {
          process.stderr.write(
            `thumbjar run: could not remove ${join(entry, token)}: ${String(error)}\n`,
          )
        }
        return
      }
      try {
        // Only an empty directory goes: one a successor has published holds its token.
        rmdirSync(entry)
      } catch {}
    },
  }
}

/** Creates `directory` for this user alone when it is missing, and refuses one that is anyone else's or a link. */
function privateDirectory(directory: string) {
  try {
    mkdirSync(directory, {mode: 0o700})
  } catch (error) {
    if (code(error) !== 'EEXIST') {
      throw error
    }
  }
  const found = lstatSync(directory)
  if (
    !found.isDirectory() ||
    found.uid !== process.getuid?.() ||
    (found.mode & 0o077) !== 0
  ) {
    throw new Error(
      `${directory} must be a directory that only this user can use, and is not`,
    )
  }
}

/** Whether `error` is a rename refused because the name holds something that is not an empty directory. */
function occupied(error: unknown) {
  return ['ENOTEMPTY', 'EEXIST', 'ENOTDIR'].includes(code(error) ?? '')
}

/** Whether the process `pid` exists, which a process this user may not signal still does. */
function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return code(error) !== 'ESRCH'
  }
}

function code(error: unknown) {
  return (error as NodeJS.ErrnoException).code
}
