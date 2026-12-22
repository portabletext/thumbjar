export const MAX_ROWS = 1024
export const MAX_BYTES = 1024 * 1024
export const PAGE_LIMITS = {rows: MAX_ROWS - 2, bytes: MAX_BYTES - 1024}

export type Checkpoint = {
  limits: typeof PAGE_LIMITS
  attempt: string
  cursor: number
  step: number
  steps: number
  kind: 'baseline' | 'boundary' | 'failed' | 'finish' | 'ack'
  phase?: 'action' | 'boundary'
}
