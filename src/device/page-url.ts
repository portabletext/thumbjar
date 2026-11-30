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
