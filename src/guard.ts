import {KILL_GRACE_SECONDS} from './device/budget.ts'
import {killGroup, runChildProcess, type ChildOptions} from './process-child.ts'

if (process.send === undefined) {
  process.stderr.write('thumbjar guard must be started by thumbjar\n')
  process.exit(2)
}

const {
  command,
  args,
  seconds,
  killAfter,
}: {
  command: string
  args: string[]
  seconds?: number
  killAfter: number
} = JSON.parse(process.argv[2]!)
const controller = new AbortController()
const options: ChildOptions = {
  ...(seconds === undefined ? {} : {seconds}),
  killAfter,
  killWait: KILL_GRACE_SECONDS,
  signal: controller.signal,
  groupPid: process.pid,
  // Says so as the deadline stops the stage, since a stage that ignores SIGTERM ends in a SIGKILL of the whole group,
  // the guard included, before the guard could send its status.
  timeoutReason: () => {
    if (process.connected) {
      process.send?.({timedOut: true})
    }
  },
  output: 'inherit',
  // The stage reads what execute gave the guard: nothing by default, else its own stdin or the text it wrote. The
  // guard's session has no controlling terminal, so a stage reading an inherited terminal is never stopped by SIGTTIN.
  stdin: 'inherit',
  release: true,
}
const stop = (grace: number) => {
  options.killAfter = Math.min(options.killAfter, grace)
  controller.abort()
}
process.on('SIGTERM', () => {})
process.on('SIGINT', () => {})
process.on('disconnect', () => stop(killAfter))
process.on('message', (message: {killAfter: number}) => stop(message.killAfter))
if (!process.connected) {
  stop(killAfter)
}
const result = await runChildProcess(command, args, options)
if (result.error) {
  process.stderr.write(`${result.error.message}\n`)
}
// The guard shares its group with the stage so killing the guard also ends descendants holding its pipes.
if (process.connected) {
  process.send?.({status: result.status}, () =>
    killGroup(process.pid, 'SIGKILL'),
  )
} else {
  killGroup(process.pid, 'SIGKILL')
}
