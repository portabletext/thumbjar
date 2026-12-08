import type {ChildProcess} from 'node:child_process'
import {KILL_GRACE_SECONDS} from '../device/budget.ts'
import {killGroup} from '../process.ts'

/**
 * A child `thumbjar run` leaves running beside its stages, the Android log recorder and the iOS Appium server, and
 * whether it has exited, which its exit handler records once it has killed what was left of its process group: from
 * then on its pid is no longer its own, so nothing signals it.
 */
export type Background = {child: ChildProcess; exited: boolean}

/**
 * Watches `child`, which the caller spawned detached so it leads its own process group, and kills the rest of that
 * group the moment it exits, while its pid cannot yet be another's.
 */
export function background(child: ChildProcess): Background {
  const started: Background = {child, exited: false}
  child.once('exit', () => {
    killGroup(child.pid, 'SIGKILL')
    started.exited = true
  })
  return started
}

/**
 * Stops a background child and the process group it leads, and waits for it to exit, for at most twice
 * `KILL_GRACE_SECONDS`: SIGTERM, then SIGKILL once the first grace has passed. The run stops it however its stages
 * end, so neither outlives the run; its own bound is for a run that dies before this. A child that has exited it
 * leaves alone, as its exit handler killed the rest of its group as it exited.
 */
export async function stopBackground(running: Background): Promise<void> {
  const {child} = running
  // A child that never started has no process to stop or wait for.
  if (child.pid === undefined || running.exited) {
    return
  }
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve())
  })
  const graced = async (seconds: number) => {
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        exited.then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(resolve, seconds * 1000, false)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  killGroup(child.pid, 'SIGTERM')
  if (!(await graced(KILL_GRACE_SECONDS))) {
    killGroup(child.pid, 'SIGKILL')
    await graced(KILL_GRACE_SECONDS)
  }
  // A child of its own, `adb logcat` or Appium's driver, may outlive the leader that SIGTERM ended at once; it is in
  // the same group, and gets the SIGKILL the leader's exit handler sends. A leader that outlived both graces has not
  // exited, and its group gets it here.
  if (!running.exited) {
    killGroup(child.pid, 'SIGKILL')
  }
}
