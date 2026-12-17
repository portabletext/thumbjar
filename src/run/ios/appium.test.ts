import {describe, expect, test} from 'vitest'
import {statusVersion} from './appium.ts'

describe(statusVersion.name, () => {
  test('reads the version Appium answers `GET /status` with', () => {
    expect(
      statusVersion({
        value: {
          ready: true,
          message: 'The server is ready to accept new connections',
          build: {version: '4.0.0'},
        },
      }),
    ).toBe('4.0.0')
  })

  test('reads none from a body that names no version', () => {
    expect({
      empty: statusVersion({}),
      noBuild: statusVersion({value: {ready: true}}),
      notText: statusVersion({value: {build: {version: 4}}}),
      notJson: statusVersion(undefined),
      nullBody: statusVersion(null),
    }).toEqual({
      empty: undefined,
      noBuild: undefined,
      notText: undefined,
      notJson: undefined,
      nullBody: undefined,
    })
  })
})
