import {mkdtempSync, realpathSync, rmSync, symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {delimiter, join} from 'node:path'
import {onPath} from './sdk.ts'

/**
 * `path` with `adb` there running `adb`, for the run's stages, which call adb by name. When `path` finds another adb
 * first, it puts a directory holding only an `adb` link to it ahead, so every other command `path` finds stays the
 * same. `remove` deletes that directory.
 */
export function withAdb(
  adb: string,
  path: string | undefined,
): {path: string | undefined; remove: () => void} {
  const found = onPath('adb', path)
  if (found !== undefined && realpathSync(found) === realpathSync(adb)) {
    return {path, remove: () => {}}
  }
  const directory = mkdtempSync(join(tmpdir(), 'thumbjar-adb-'))
  symlinkSync(adb, join(directory, 'adb'))
  return {
    path: path ? `${directory}${delimiter}${path}` : directory,
    remove: () => rmSync(directory, {recursive: true, force: true}),
  }
}
