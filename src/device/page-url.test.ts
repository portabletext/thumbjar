import {describe, expect, test, vi} from 'vitest'
import {
  checkPage,
  localhostPort,
  openedPageUrl,
  pagePort,
  pageUrl,
  purposePageUrl,
} from './page-url.ts'

describe(openedPageUrl.name, () => {
  test('a bare origin gets the path Chrome reports for it', () => {
    expect(openedPageUrl('http://localhost:8765')).toEqual(
      'http://localhost:8765/',
    )
  })

  test('the query and fragment are opened as given, with no parameter added', () => {
    expect(
      openedPageUrl(
        'http://localhost:8765/editor.html?mode=a&prefix=old#field',
      ),
    ).toEqual('http://localhost:8765/editor.html?mode=a&prefix=old#field')
  })

  test('a page without a query is opened without one', () => {
    expect(openedPageUrl('http://localhost:8765/editor.html')).toEqual(
      'http://localhost:8765/editor.html',
    )
  })

  test('a default port is dropped as Chrome drops it', () => {
    expect(openedPageUrl('http://localhost:80/editor.html')).toEqual(
      'http://localhost/editor.html',
    )
  })
})

describe(localhostPort.name, () => {
  test('an explicit port is reversed', () => {
    expect(localhostPort('http://localhost:8765/editor.html')).toEqual('8765')
  })

  test('a default port is reversed, explicit or not', () => {
    expect([
      localhostPort('http://localhost:80/editor.html'),
      localhostPort('http://localhost/editor.html'),
      localhostPort('https://localhost/editor.html'),
    ]).toEqual(['80', '80', '443'])
  })

  test('a page on another host is not reversed', () => {
    expect(localhostPort('http://example.com:8765/editor.html')).toEqual(
      undefined,
    )
  })
})

describe(purposePageUrl.name, () => {
  test('preserves the Japanese dictionary URL including existing parameters and hash', () => {
    expect(
      purposePageUrl(
        'http://localhost/app?foo=a%20b&thumbjar=old#field',
        'dictionary-check',
      ),
    ).toEqual('http://localhost/app?foo=a+b&thumbjar=dictionary-check#field')
  })
  test('adds the English warm-up parameter to the configured page URL', () => {
    expect(
      purposePageUrl('http://localhost/app?foo=bar#field', 'english-warmup'),
    ).toEqual('http://localhost/app?foo=bar&thumbjar=english-warmup#field')
  })
})

test('a project page is served at the root, because thumbjar serves its directory', () => {
  expect(pageUrl('page/editor.html', '8765')).toBe(
    'http://localhost:8765/editor.html',
  )
  expect(pageUrl('editor.html', '8765')).toBe(
    'http://localhost:8765/editor.html',
  )
  expect(pageUrl('page/editor.html', '9000')).toBe(
    'http://localhost:9000/editor.html',
  )
  expect(pageUrl('dist/my page#1.html', '8765')).toBe(
    'http://localhost:8765/my%20page%231.html',
  )
})

test('pagePort reads THUMBJAR_PAGE_PORT or defaults to 8765', () => {
  const original = process.env.THUMBJAR_PAGE_PORT
  try {
    delete process.env.THUMBJAR_PAGE_PORT
    expect(pagePort()).toBe('8765')
    process.env.THUMBJAR_PAGE_PORT = '9000'
    expect(pagePort()).toBe('9000')
  } finally {
    if (original === undefined) {
      delete process.env.THUMBJAR_PAGE_PORT
    } else {
      process.env.THUMBJAR_PAGE_PORT = original
    }
  }
})

describe(checkPage.name, () => {
  test('an already-aborted signal rejects with the abort reason, not a page error', async () => {
    const realFetch = globalThis.fetch
    const fetched: string[] = []
    vi.stubGlobal(
      'fetch',
      (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url
        fetched.push(url)
        if (init?.signal?.aborted) {
          return Promise.reject(init.signal.reason)
        }
        return Promise.resolve(new Response('OK', {status: 200}))
      },
    )
    try {
      const reason = new Error('test timed out')
      const controller = new AbortController()
      controller.abort(reason)
      await expect(
        checkPage(
          'http://localhost:8765/editor.html',
          undefined,
          controller.signal,
        ),
      ).rejects.toBe(reason)
      expect(fetched).toEqual(['http://localhost:8765/editor.html'])
    } finally {
      vi.stubGlobal('fetch', realFetch)
    }
  })
})
