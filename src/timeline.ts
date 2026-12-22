import {randomUUID} from 'node:crypto'
import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  writeSync,
} from 'node:fs'
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path'
import {
  currentSignal,
  DeadlineError,
  recordArtifact,
  remainingDeadlineSeconds,
  runAbortable,
} from './device/util.ts'
import {
  MAX_BYTES,
  MAX_ROWS,
  PAGE_LIMITS,
  type Checkpoint,
} from './timeline-protocol.ts'

/**
 * Create `<name>.timeline.jsonl` under `out`, taken as the run gave it: `out` and the links above it are
 * followed. Below `out`, each component is a directory that `mkdir` makes without following a link or an
 * existing real directory, and the file is new and opened without following a link.
 */
function create(out: string, name: string) {
  if (isAbsolute(name) || name.split(/[/\\]/).includes('..')) {
    throw new Error()
  }
  const path = resolve(out, `${name}.timeline.jsonl`)
  let current = resolve(out)
  for (const part of relative(current, dirname(path)).split(sep)) {
    if (!part) {
      continue
    }
    current = join(current, part)
    try {
      mkdirSync(current, {mode: 0o700})
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
        !lstatSync(current).isDirectory()
      ) {
        throw error
      }
    }
  }
  const file = openSync(
    path,
    constants.O_CREAT |
      constants.O_EXCL |
      constants.O_WRONLY |
      constants.O_NOFOLLOW,
    0o600,
  )
  try {
    recordArtifact(path)
  } catch (error) {
    closeSync(file)
    throw error
  }
  return file
}

type Transport = (expression: string, signal: AbortSignal) => Promise<unknown>

export class Timeline {
  private file: number | undefined
  private attempt = ''
  private cursor = 0
  private size = 0
  private ended = false
  /** Rejects when the call's signal aborts, so the one listener serves every exchange. */
  private readonly lost = Promise.withResolvers<never>()
  private readonly out: string
  private readonly name: string
  private readonly steps: number
  private readonly send: Transport
  private readonly signal: AbortSignal | undefined
  phase: 'action' | 'boundary' = 'boundary'
  step = 0

  constructor(
    out: string,
    name: string,
    steps: number,
    send: Transport,
    signal = currentSignal(),
  ) {
    this.out = out
    this.name = name
    this.steps = steps
    this.send = send
    this.signal = signal
    this.lost.promise.catch(() => {})
  }

  private append(text: string) {
    const data = Buffer.from(text)
    if (
      this.size + data.length > MAX_BYTES ||
      writeSync(this.file!, data) !== data.length
    ) {
      throw new Error()
    }
    fsyncSync(this.file!)
    this.size += data.length
  }

  private close() {
    this.ended = true
    if (this.file !== undefined) {
      const file = this.file
      this.file = undefined
      closeSync(file)
    }
  }

  private end(reason?: string, dropped?: number) {
    if (this.ended) {
      return
    }
    try {
      this.append(
        `${JSON.stringify({version: 1, attempt: this.attempt, seq: this.cursor + 1, step: this.step, kind: reason ? 'incomplete' : 'complete', reason, dropped})}\n`,
      )
    } finally {
      this.close()
    }
  }

  private abort = () => {
    const reason: unknown = this.signal?.reason
    this.lost.reject(reason)
    try {
      this.end(reason instanceof DeadlineError ? 'deadline' : 'aborted')
    } catch {
      console.warn('Could not write timeline.jsonl')
    }
  }

  /**
   * One read of the page, bounded by the transport's own limits and the call's cancellation and deadline.
   * A read that fails is sent once more, which the page answers from its buffer without repeating a record.
   */
  private async exchange(request: Checkpoint) {
    if (remainingDeadlineSeconds() <= 0) {
      throw new DeadlineError('the call has no time left for the timeline')
    }
    const signal = this.signal ?? new AbortController().signal
    const expression = `(window.__thumbjar?.timeline?.(${JSON.stringify(request)}) ?? null)`
    const read = async () => {
      signal.throwIfAborted()
      return await runAbortable(signal, () => this.send(expression, signal))
    }
    return await Promise.race([read().catch(read), this.lost.promise])
  }

  async checkpoint(kind: Exclude<Checkpoint['kind'], 'ack'>) {
    if (this.ended) {
      return
    }
    let writing = false
    try {
      if (!this.attempt) {
        writing = true
        this.attempt = randomUUID()
        this.file = create(this.out, this.name)
        if (this.signal?.aborted) {
          this.abort()
          return
        }
        this.signal?.addEventListener('abort', this.abort, {once: true})
        writing = false
      }
      const request: Checkpoint = {
        limits: PAGE_LIMITS,
        kind,
        attempt: this.attempt,
        step: this.step,
        steps: this.steps,
        cursor: this.cursor,
        phase: this.phase,
      }
      const reply = await this.exchange(request)
      if (this.ended) {
        return
      }
      if (typeof reply !== 'string') {
        writing = true
        return this.end('connection lost')
      }
      if (reply.length > 2 * MAX_BYTES + 3 * MAX_ROWS + 128) {
        throw new Error()
      }
      const {lines, dropped} = JSON.parse(reply) as {
        lines: string[]
        dropped: number
      }
      if (
        !Array.isArray(lines) ||
        lines.length > MAX_ROWS ||
        !Number.isSafeInteger(dropped) ||
        dropped < 0
      ) {
        throw new Error()
      }
      let cursor = this.cursor
      let size = this.size
      for (const line of lines) {
        if (
          typeof line !== 'string' ||
          line.indexOf('\n') !== line.length - 1 ||
          (size += Buffer.byteLength(line)) > PAGE_LIMITS.bytes
        ) {
          throw new Error()
        }
        const row = JSON.parse(line)
        if (
          row.attempt !== this.attempt ||
          row.version !== 1 ||
          !Number.isSafeInteger(row.generation) ||
          row.generation < 1 ||
          !Number.isFinite(row.ms) ||
          row.kind === 'complete' ||
          row.kind === 'incomplete' ||
          row.seq !== ++cursor ||
          cursor > PAGE_LIMITS.rows
        ) {
          throw new Error()
        }
      }
      if (!dropped && kind !== 'finish' && !lines.length) {
        throw new Error()
      }
      writing = true
      if (lines.length) {
        this.append(lines.join(''))
      }
      this.cursor = cursor
      if (dropped) {
        this.end('limit', dropped)
      } else if (kind === 'finish' || kind === 'failed') {
        this.end()
        await this.exchange({...request, kind: 'ack', cursor}).catch(() => {})
      }
    } catch (error) {
      if (this.ended && !writing) {
        return
      }
      if (!writing) {
        try {
          this.end(error instanceof DeadlineError ? 'deadline' : 'transport')
          return
        } catch {}
      }
      try {
        this.close()
      } catch {}
      console.warn('Could not write timeline.jsonl')
    } finally {
      if (this.ended) {
        this.signal?.removeEventListener('abort', this.abort)
      }
    }
  }
}
