// thumbjar's own Vitest provided context, which `jarProject` and the global setup fill in and the
// setup file, `jar(context).run()` and `thumbjar run` read back. Internal: a module that imports this
// one sees the keys on Vitest's `inject`, and a package that doesn't, doesn't.

import type {KeyMap} from '../key-map.ts'

declare module 'vitest' {
  /**
   * Device project metadata supplied by `jarProject`.
   *
   * @internal
   */
  export interface ProvidedContext {
    thumbjar?: {
      version: 2
      device: 'android' | 'ios'
      keyboard: string
      layout?: string
      page: string
    }
    /** The project's `out` directory, which the global setup provides. */
    thumbjarOutDir?: string
    thumbjarKeys?: KeyMap
  }
}
