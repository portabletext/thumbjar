import type {Checkpoint} from './timeline-protocol.ts'

let encoder: TextEncoder | undefined
const bytes = (text: string) =>
  (encoder ??= new TextEncoder()).encode(text).length

function copy(value: unknown) {
  let left = 16384
  function charge(text: string) {
    if (text.length > left || (left -= bytes(text)) < 0) {
      throw new Error()
    }
  }
  function visit(item: unknown, depth: number): unknown {
    if (depth > 32 || left <= 0) {
      throw new Error()
    }
    if (item === null || typeof item !== 'object') {
      if (
        item !== null &&
        !['string', 'boolean', 'number'].includes(typeof item)
      ) {
        throw new Error()
      }
      if (typeof item === 'string' && item.length > left) {
        throw new Error()
      }
      if (typeof item === 'number' && !Number.isFinite(item)) {
        throw new Error()
      }
      charge(JSON.stringify(item))
      return item
    }
    charge('{}')
    if (Array.isArray(item)) {
      const array: unknown[] = []
      for (let index = 0; index < item.length; index++) {
        if (index) {
          charge(',')
        }
        const element: unknown = item[index]
        if (element === undefined) {
          charge('null')
          array.push(null)
        } else {
          array.push(visit(element, depth + 1))
        }
      }
      return array
    }
    const object: Record<string, unknown> = Object.create(null)
    let first = true
    for (const key in item) {
      if (!Object.hasOwn(item, key)) {
        continue
      }
      const property: unknown = (item as Record<string, unknown>)[key]
      if (property === undefined) {
        continue
      }
      if (key.length > left) {
        throw new Error()
      }
      charge(`${first ? '' : ','}${JSON.stringify(key)}:`)
      first = false
      object[key] = visit(property, depth + 1)
    }
    return object
  }
  return visit(value, 0)
}

type BufferState = {
  limits: Checkpoint['limits']
  attempt: string
  step: number
  seq: number
  size: number
  lines: {seq: number; line: string}[]
  stopped: boolean
  dropped: number
  last?: string
}

const documents = new WeakMap<
  Document,
  {generation: number; buffer?: BufferState}
>()

export function pageTimeline(channels: Record<string, () => unknown>) {
  const owner = documents.get(document) ?? {generation: 0}
  documents.set(document, owner)
  const generation = ++owner.generation

  function record(
    kind: string,
    data: Record<string, unknown> = {},
    readers?: Record<string, () => unknown>,
  ) {
    const buffer = owner.buffer
    if (!buffer || buffer.stopped) {
      return
    }
    if (
      buffer.dropped ||
      buffer.seq >= buffer.limits.rows ||
      buffer.size >= buffer.limits.bytes
    ) {
      buffer.dropped++
      return
    }
    const row: Record<string, unknown> = {
      version: 1,
      attempt: buffer.attempt,
      generation,
      seq: buffer.seq + 1,
      ms: performance.now(),
      step: buffer.step,
      kind,
      ...data,
    }
    const errors: string[] = []
    for (const [name, read] of Object.entries(readers ?? {})) {
      try {
        row[name] = copy(read())
      } catch {
        errors.push(name)
      }
    }
    if (errors.length) {
      row.errors = errors
    }
    const line = `${JSON.stringify(row)}\n`
    const size = bytes(line)
    if (buffer.size + size > buffer.limits.bytes) {
      buffer.dropped++
      return
    }
    buffer.size += size
    buffer.lines.push({seq: ++buffer.seq, line})
  }

  function read(request: Checkpoint) {
    const {attempt, step, kind, cursor, steps} = request
    if (
      (kind === 'baseline' || (kind === 'failed' && step === 0 && !cursor)) &&
      owner.buffer?.attempt !== attempt
    ) {
      owner.buffer = {
        limits: request.limits,
        attempt,
        step: 0,
        seq: 0,
        size: 0,
        lines: [],
        stopped: false,
        dropped: 0,
      }
    }
    const buffer = owner.buffer
    if (!buffer || buffer.attempt !== attempt || cursor > buffer.seq) {
      return null
    }
    buffer.lines = buffer.lines.filter((row) => row.seq > cursor)
    if (kind === 'ack') {
      return ''
    }
    const mark = `${kind}:${step}`
    if (buffer.last !== mark && !buffer.stopped) {
      const hadCheckpoint = buffer.last !== undefined
      buffer.last = mark
      buffer.step = step
      if (kind === 'failed') {
        if (!hadCheckpoint) {
          record('baseline', {errors: ['boundary']})
        }
        record('failed', {phase: request.phase, skipped: steps - step})
      } else if (kind !== 'finish') {
        record(kind, {selectionUnit: 'UTF-16'}, channels)
        if (step < steps) {
          buffer.step++
          record('start')
        }
      }
      if (kind === 'failed' || kind === 'finish' || buffer.dropped) {
        buffer.stopped = true
      }
    }
    return JSON.stringify({
      lines: buffer.lines.map((row) => row.line),
      dropped: buffer.dropped,
    })
  }

  return {
    read,
    disconnect: () => record('disconnect'),
    event(entry: Record<string, unknown>, trusted: boolean, index: number) {
      if (!owner.buffer || owner.buffer.stopped) {
        return
      }
      record(
        'event',
        {
          type: entry.type,
          isTrusted: trusted,
          eventIndex: index,
          provisional: true,
          selectionUnit: 'UTF-16',
        },
        {
          event: () =>
            Object.fromEntries(
              Object.entries(entry).filter(([, value]) => value !== undefined),
            ),
        },
      )
    },
  }
}
