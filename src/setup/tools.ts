// Finding and timing the host tools `thumbjar setup` runs.

import {accessSync, constants} from 'node:fs'
import {delimiter, join} from 'node:path'

export function onPath(name: string): string | undefined {
  return (process.env.PATH ?? '')
    .split(delimiter)
    .filter((directory) => directory !== '')
    .map((directory) => join(directory, name))
    .find(executable)
}

export function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** `seconds` in whole minutes when it is, else in seconds. */
export function duration(seconds: number): string {
  const [count, unit] =
    seconds % 60 === 0 ? [seconds / 60, 'minute'] : [seconds, 'second']
  return `${count} ${unit}${count === 1 ? '' : 's'}`
}
