import {request as httpRequest} from 'node:http'
import {request as httpsRequest} from 'node:https'
import {connect} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {
  HTTP_ATTEMPTS,
  HTTP_ATTEMPT_SECONDS,
  HTTP_RETRY_SECONDS,
} from '../device/budget.ts'

/**
 * Whether `url` answers, retrying a refused connection, a timeout and a transient status. Any status below 400 is
 * ready unless `options.status` names the one status that is.
 */
export async function httpReady(
  url: string,
  signal: AbortSignal,
  options: {status?: number} = {},
): Promise<boolean> {
  for (let attempt = 1; attempt <= HTTP_ATTEMPTS; attempt++) {
    const deadline = AbortSignal.timeout(HTTP_ATTEMPT_SECONDS * 1000)
    const result = await new Promise<{ready: boolean; retry: boolean}>(
      (resolve) => {
        const request = (
          new URL(url).protocol === 'https:' ? httpsRequest : httpRequest
        )(
          url,
          {
            signal: AbortSignal.any([signal, deadline]),
          },
          (response) => {
            const status = response.statusCode ?? 0
            if (status >= 400) {
              response.destroy()
              resolve({
                ready: false,
                retry: [408, 429, 500, 502, 503, 504].includes(status),
              })
              return
            }
            response.resume()
            response.on('end', () =>
              resolve({
                ready:
                  options.status === undefined
                    ? status < 400
                    : status === options.status,
                retry: [408, 429, 500, 502, 503, 504].includes(status),
              }),
            )
            response.on('error', () =>
              resolve({ready: false, retry: deadline.aborted}),
            )
          },
        )
        request.on('error', (error) =>
          resolve({
            ready: false,
            retry:
              deadline.aborted ||
              ('code' in error && error.code === 'ECONNREFUSED'),
          }),
        )
        request.end()
      },
    )
    signal.throwIfAborted()
    if (result.ready) {
      return true
    }
    if (!result.retry || attempt === HTTP_ATTEMPTS) {
      return false
    }
    await delay(HTTP_RETRY_SECONDS * 1000, undefined, {signal})
  }
  return false
}

/**
 * Whether `url`'s host takes a connection on its port, the scheme's default when it names none, within one HTTP
 * attempt's time. Asks once and never retries: whether something listens there, not whether it serves a page.
 */
export async function accepts(
  url: string,
  signal: AbortSignal,
): Promise<boolean> {
  signal.throwIfAborted()
  const {hostname, port, protocol} = new URL(url)
  const result = await new Promise<boolean>((resolve) => {
    const socket = connect({
      // `[::1]` is a hostname to the URL and an address to the socket.
      host: hostname.replace(/^\[(.*)\]$/, '$1'),
      port: Number(port !== '' ? port : protocol === 'https:' ? 443 : 80),
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(HTTP_ATTEMPT_SECONDS * 1000),
      ]),
    })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      socket.destroy()
      resolve(false)
    })
  })
  signal.throwIfAborted()
  return result
}
