import type {TestProject} from 'vitest/node'
import {readSession} from '../session.ts'
import type {} from './context.ts'

/**
 * Fail before any test unless the command runs under `thumbjar run` and the device, form, keyboard and layout it
 * prepared are the ones this project declares. `thumbjar run` has booted the device, served the page and
 * checked that it answers before it starts the command, so none of that is checked again here.
 *
 * The out directory is the session's, the one `thumbjar run` writes to, so this project and the run around
 * it agree on where the records go. The run owns what is in it: it empties the directory before its first
 * attempt, or removes its own records from it when it is a symlink, and moves the first attempt's aside
 * before a retry, so everything there belongs to the attempt running now, whether an earlier `vitest run`
 * in the same command or an `openJar` call before it wrote it.
 *
 * `jarProject` hands this file to Vitest through the package specifier `thumbjar/vitest/global-setup`. It is not documented for use.
 *
 * @public
 */
export default function setup(
  project: Pick<TestProject, 'getProvidedContext'> & {
    provide?: TestProject['provide']
  },
): void {
  const thumbjar = project.getProvidedContext().thumbjar
  if (thumbjar === undefined) {
    throw new Error(
      'The global setup needs `thumbjar` in the provided context; define the project with `jarProject`.',
    )
  }
  const declared = typing(thumbjar)
  const form = thumbjar.form === 'tablet' ? ' --form tablet' : ''
  const layout =
    thumbjar.layout === undefined
      ? ''
      : ` --layout ${/^[^\s'"$`\\]+$/.test(thumbjar.layout) ? thumbjar.layout : `'${thumbjar.layout.replaceAll("'", `'\\''`)}'`}`
  const runLine = `\`thumbjar run --device ${thumbjar.device}${form} --keyboard ${thumbjar.keyboard}${layout} --page <file.html> -- <command>\``
  const file = process.env.THUMBJAR_SESSION
  const session = file === undefined ? undefined : readSession(file)
  if (session === undefined) {
    throw new Error(
      `This project types ${declared}, but ${file === undefined ? 'no `thumbjar run` prepared a device for it (THUMBJAR_SESSION is not set)' : `the device session in ${file} cannot be read`}. Start your command with ${runLine}.`,
    )
  }
  const prepared = typing(session)
  if (
    session.device !== thumbjar.device ||
    session.keyboard !== thumbjar.keyboard ||
    session.layout !== thumbjar.layout ||
    session.form !== thumbjar.form
  ) {
    throw new Error(
      `This project types ${declared}, but \`thumbjar run\` prepared ${prepared}. Start your command with ${runLine}.`,
    )
  }
  // This project's workers write their artifacts here.
  project.provide?.('thumbjarOutDir', session.out)
}

/** A device and the keyboard on it, in the words both sides of the check are named in. */
function typing(target: {
  device: 'android' | 'ios'
  keyboard: string
  form?: 'phone' | 'tablet'
  layout?: string
}): string {
  return `${target.keyboard}${target.layout === undefined ? '' : ` (layout ${target.layout})`} on ${target.device}${target.form === 'tablet' ? ' tablet' : ''}`
}
