import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

/** The built `thumbjar/page` for the private textarea used by discovery and dictionary reload. */
export const PAGE_MODULE = fileURLToPath(
  new URL('dist/page.js', import.meta.resolve('thumbjar/package.json')),
)

/**
 * The built `thumbjar/page` at `file`. A source checkout has none until it is built, which a run from
 * source does not do, so a missing file fails telling the reader to build first.
 */
export function readPageModule(file = PAGE_MODULE): Buffer {
  try {
    return readFileSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(
        `thumbjar's private Gboard page serves the built thumbjar/page, and ${file} does not exist. Run \`pnpm run build\` first.`,
        {cause: error},
      )
    }
    throw error
  }
}
