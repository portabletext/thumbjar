import {spawnSync} from 'node:child_process'
import {readdirSync, readFileSync} from 'node:fs'

// The preparation fixture also imports this module in a plain Node child, outside Vitest.
// Both macOS tools exit 1 with no output when the pid has gone. A broken probe must fail the test.
function inspect(tool: string, args: string[]) {
  const {error, status, stdout, stderr} = spawnSync(tool, args, {
    encoding: 'utf8',
  })
  if (error) {
    throw error
  }
  if (status === 1 && !stdout && !stderr) {
    return ''
  }
  if (status !== 0 || !stdout.trim()) {
    throw new Error(`${tool} ${args.join(' ')} exited ${status}: ${stderr}`)
  }
  return stdout
}

/** A zombie waiting to be reaped no longer runs. */
export function processAlive(pid: number) {
  if (process.platform === 'darwin') {
    const state = inspect('/bin/ps', ['-p', String(pid), '-o', 'stat=']).trim()
    return state !== '' && !state.startsWith('Z')
  }
  try {
    return !/^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw error
  }
}

export function openDescriptors(pid: number) {
  if (process.platform === 'darwin') {
    // Only numbered descriptors, not the working directory or mapped files.
    const files = inspect('/usr/sbin/lsof', ['-nP', '-p', String(pid), '-Ff'])
    return Array.from(files.matchAll(/^f(\d+)$/gm), (match) => match[1]!)
  }
  try {
    return readdirSync(`/proc/${pid}/fd`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return []
    }
    throw error
  }
}
