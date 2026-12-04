import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {onTestFinished} from 'vitest'

export function processAlive(pid: number) {
  try {
    return !/^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'))
  } catch {
    return false
  }
}

/**
 * A launcher shaped like cmdline-tools' `sdkmanager` and `avdmanager`: a shell script that prints a line, runs
 * `java -version` in a pipeline, `$(java -version 2>&1 | awk ...)`, and then `exec`s the tool's JVM. Here the version
 * check hangs, as a stalled JVM would. Node stands in for java and awk, since a fixture's PATH may hold only its fakes.
 * Every process the launcher starts records its pid, and all of them are killed once the test ends, however it ends.
 */
export function hangingLauncher() {
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-launcher-'))
  const pids = join(directory, 'pids')
  writeFileSync(pids, '')
  const node = JSON.stringify(process.execPath)
  const script = (name: string, body: string) => {
    const file = join(directory, `${name}.js`)
    writeFileSync(
      file,
      `require('node:fs').appendFileSync(${JSON.stringify(pids)},process.pid+'\\n');${body}`,
    )
    return JSON.stringify(file)
  }
  const read = () =>
    readFileSync(pids, 'utf8').trim().split('\n').filter(Boolean).map(Number)
  onTestFinished(() => {
    for (const pid of read()) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
    rmSync(directory, {recursive: true, force: true})
  })
  return {
    script: `#!/bin/sh
echo $$ >> ${JSON.stringify(pids)}
echo working
VERSION=$(${node} ${script('java', 'setInterval(()=>{},1000)')} 2>&1 | ${node} ${script('awk', 'process.stdin.pipe(process.stdout)')})
exec ${node} ${script('main', '')}
`,
    /** The launcher's processes still alive. */
    alive: () => read().filter(processAlive),
  }
}
