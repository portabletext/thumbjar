import {spawnSync} from 'node:child_process'
import {opendirSync, readFileSync} from 'node:fs'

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

// Open /proc while the stage is live. A zombie's fd directory can become root-owned.
// Read it only at the assertion: an earlier read could buffer entries from before the kill.
export function descriptorProbe(pid: number) {
  const directory =
    process.platform === 'darwin' ? undefined : opendirSync(`/proc/${pid}/fd`)
  return {
    read() {
      if (directory) {
        const files: string[] = []
        for (
          let file = directory.readSync();
          file;
          file = directory.readSync()
        ) {
          files.push(file.name)
        }
        return files
      }
      // Only numbered descriptors, not the working directory or mapped files.
      const files = inspect('/usr/sbin/lsof', ['-nP', '-p', String(pid), '-Ff'])
      return Array.from(files.matchAll(/^f(\d+)$/gm), (match) => match[1]!)
    },
    close() {
      directory?.closeSync()
    },
  }
}
