import {basename} from 'node:path'
import {GLOBAL_SETUP_PAGE_SECONDS} from './budget.ts'

/**
 * The URL the driver opens: `url` as given, serialized. Chrome reports a page target by the serialized
 * URL, so the driver opens and matches this one string.
 */
export function openedPageUrl(url: string): string {
  return new URL(url).href
}

export function purposePageUrl(pageUrl: string, purpose: string): string {
  const url = new URL(pageUrl)
  url.searchParams.set('thumbjar', purpose)
  return url.href
}

/** The port to reverse to the device for a `localhost` page, the scheme's default when the URL has none. */
export function localhostPort(url: string): string | undefined {
  const {hostname, port, protocol} = new URL(url)
  if (hostname !== 'localhost') {
    return undefined
  }
  if (port !== '') {
    return port
  }
  return protocol === 'https:' ? '443' : '80'
}

export function pagePort(): string {
  return process.env.THUMBJAR_PAGE_PORT || '8765'
}

/** The URL of a project's `page`: thumbjar serves the page's directory, so the page is at the root. */
export function pageUrl(page: string, port: string): string {
  return `http://localhost:${port}/${encodeURIComponent(basename(page))}`
}

/** Fail unless `url` answers 200, naming the page so a missing one fails before any device work. */
export async function checkPage(
  url: string,
  hint?: string,
  signal?: AbortSignal,
): Promise<void> {
  const timeout = AbortSignal.timeout(GLOBAL_SETUP_PAGE_SECONDS * 1000)
  const combined = signal ? AbortSignal.any([timeout, signal]) : timeout
  const answer = await fetch(url, {signal: combined}).then(
    (response) => `HTTP ${response.status}`,
    (error: Error) => error.message,
  )
  signal?.throwIfAborted()
  if (answer !== 'HTTP 200') {
    throw new Error(
      `No test page at ${url} (${answer}).${hint ? ` ${hint}` : ''}`,
    )
  }
}
