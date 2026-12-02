// `big=1` in the page's search params: a larger font and a heading naming the editor and its version, so
// the page reads well on a projector. Open `pte.html?big=1` by hand; the scenarios do not set it.

declare const __PTE_VERSION__: string

export const big = new URLSearchParams(location.search).get('big') === '1'

/** The editor's font size in px. */
export const fontSize = big ? 32 : 20

/** The heading above the field on a `big=1` page: the editor with the version installed when the page was built. */
export function heading(): string {
  return `Portable Text Editor ${__PTE_VERSION__}`
}
