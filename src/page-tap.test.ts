import {readFileSync} from 'node:fs'
import {expect, test, vi} from 'vitest'
import {tapPage, CaretCaseError, CaretTapError} from './caret.ts'
import {iosCoverage, androidCoverage} from './coverage.ts'
import {parseXml} from './gboard/hierarchy.ts'

function fixture(name: string) {
  return readFileSync(
    new URL(`./fixtures/${name}-selection.xml`, import.meta.url),
    'utf8',
  )
}

test.each([
  ['en-US', 16, 381],
  ['ja-JP', 27, 348],
] as const)(
  'uses the menu ancestor and keyboard frames in %s',
  (locale, left, right) => {
    expect(iosCoverage(parseXml(fixture(`ios-${locale}`)))).toEqual([
      {by: 'keyboard', rect: {left: 0, top: 583, right: 402, bottom: 816}},
      {by: 'menu', rect: {left, top: 213, right, bottom: 257}},
    ])
  },
)

test('ignores hidden menu items and keyboards outside the visible menu branch', () => {
  const xml = fixture('ios-en-US').replace(
    '</hierarchy>',
    '<XCUIElementTypeMenuItem visible="false"/><XCUIElementTypeKeyboard visible="false"/></hierarchy>',
  )
  expect(iosCoverage(parseXml(xml))).toEqual(
    iosCoverage(parseXml(fixture('ios-en-US'))),
  )
})

test('uses the Android popup and the active IME package only', () => {
  const xml = fixture('android-en-US')
  expect(
    androidCoverage(parseXml(xml), 'com.google.android.inputmethod.latin'),
  ).toEqual([
    {by: 'menu', rect: {left: 42, top: 196, right: 775, bottom: 322}},
    {by: 'keyboard', rect: {left: 0, top: 1517, right: 1080, bottom: 2400}},
  ])
  expect(
    androidCoverage(
      parseXml(
        '<root><node package="other" bounds="[0,0][0,25]"/><node package="other" bounds="[2,4][8,6]"/><node package="other" bounds="[4,6][9,10]"/></root>',
      ),
      'other',
    ),
  ).toEqual([{by: 'keyboard', rect: {left: 2, top: 4, right: 9, bottom: 10}}])
})

const target = {
  field: {left: 8, top: 8, right: 394, bottom: 70},
  viewport: {left: 0, top: 0, right: 402, bottom: 377, scale: 1},
  devicePixelRatio: 3,
  line: {x: 22, top: 160, bottom: 186},
  rect: {left: 12, right: 32, top: 160, bottom: 186},
  identity: 1,
}
function backend() {
  return {
    read: vi.fn(() => Promise.resolve(target)),
    sources: vi.fn(() =>
      Promise.resolve<[string, string]>(['<root/>', '<root/>']),
    ),
    frame: () => ({
      webView: {left: 0, top: 0, right: 402, bottom: 874},
      editables: [{left: 8, top: 70, right: 394, bottom: 132}],
      webViewIsViewport: false,
    }),
    coverage: iosCoverage,
    unit: () => 1,
    markSent: vi.fn(),
    tap: vi.fn(() => Promise.resolve()),
    arrived: vi.fn(() => Promise.resolve(true)),
    settle: vi.fn(() => Promise.resolve(1)),
    touches: vi.fn(() => Promise.resolve({ends: 0, cancels: 0, settled: 1})),
    pause: () => Promise.reject(new Error('stopped')),
    stopped: () => true,
  }
}

test.each([1, 2])(
  'coverage on read %i refuses before dispatch',
  async (index) => {
    const fake = backend()
    const sources: [string, string] = ['<root/>', '<root/>']
    sources[index - 1] = fixture('ios-en-US')
    fake.sources.mockResolvedValueOnce(sources)
    await expect(tapPage(fake, 'button')).rejects.toThrow(
      /menu.*16,213.*381,257.*22,235/,
    )
    expect(fake.sources).toHaveBeenCalledTimes(1)
    expect(fake.markSent).not.toHaveBeenCalled()
    expect(fake.tap).not.toHaveBeenCalled()
  },
)

test('the iOS menu cover holds the visible Forward chevron beside the items', () => {
  const covers = iosCoverage(parseXml(fixture('ios-en-US')))
  const menu = covers.find(({by}) => by === 'menu')!.rect
  expect(menu.left).toBeLessThanOrEqual(316)
  expect(menu.right).toBeGreaterThanOrEqual(353)
  const inside = (x: number, y: number) =>
    x >= menu.left && x <= menu.right && y >= menu.top && y <= menu.bottom
  expect(inside(340, 235)).toBe(true)
})

// Full hierarchies captured on the simulator, where the menu sits under an invisible window and a chain of
// visible hosts that are wider than the item strip.
test.each([
  ['en-US', {left: 16, top: 213, right: 381, bottom: 257}],
  ['ja-JP', {left: 15, top: 213, right: 366, bottom: 257}],
] as const)(
  'the iOS menu cover on a full %s simulator hierarchy is the menu, not the screen',
  (locale, rect) => {
    const covers = iosCoverage(parseXml(fixture(`ios-${locale}-device`)))
    expect(covers.find(({by}) => by === 'menu')?.rect).toEqual(rect)
  },
)

test('a point on the Forward chevron refuses as menu without touching', async () => {
  const fake = backend()
  fake.read.mockResolvedValue({
    ...target,
    line: {x: 340, top: 160, bottom: 186},
    rect: {left: 330, right: 350, top: 160, bottom: 186},
  })
  fake.sources.mockResolvedValueOnce([
    fixture('ios-en-US'),
    fixture('ios-en-US'),
  ])
  await expect(tapPage(fake, 'button')).rejects.toThrow(/menu.*340,235/)
  expect(fake.markSent).not.toHaveBeenCalled()
  expect(fake.tap).not.toHaveBeenCalled()
})

test('a tap waits for the page to settle after the pointerdown, before returning', async () => {
  const fake = backend()
  const calls: string[] = []
  fake.arrived.mockImplementation(() => {
    calls.push('arrived')
    return Promise.resolve(true)
  })
  fake.settle.mockImplementation(() => {
    calls.push('settle')
    return Promise.resolve(5)
  })
  fake.touches
    .mockImplementationOnce(() => {
      calls.push('touches')
      return Promise.resolve({ends: 1, cancels: 0, settled: 4})
    })
    .mockImplementation(() => {
      calls.push('touches')
      return Promise.resolve({ends: 1, cancels: 0, settled: 5})
    })
  const pause = () => Promise.resolve()
  await tapPage({...fake, pause}, 'button')
  expect(calls).toEqual(['arrived', 'settle', 'touches', 'touches'])
})

test('a changed mapped point is a driver fault, not a case mistake', async () => {
  const fake = backend()
  const frame = fake.frame()
  fake.frame = vi
    .fn()
    .mockReturnValueOnce(frame)
    .mockReturnValueOnce({
      ...frame,
      editables: [{left: 8, top: 80, right: 394, bottom: 142}],
    })
  const failure = tapPage(fake, 'button')
  await expect(failure).rejects.toBeInstanceOf(CaretTapError)
  await expect(failure).rejects.not.toBeInstanceOf(CaretCaseError)
  expect(fake.tap).not.toHaveBeenCalled()
})

test('changed geometry or identity is a case mistake', async () => {
  for (const changed of [
    {...target, identity: 2},
    {...target, rect: {...target.rect, right: 33}},
  ]) {
    const fake = backend()
    fake.read.mockResolvedValueOnce(target).mockResolvedValueOnce(changed)
    await expect(tapPage(fake, 'button')).rejects.toBeInstanceOf(CaretCaseError)
    expect(fake.tap).not.toHaveBeenCalled()
  }
})

test('a changed native origin refuses even with stable page geometry', async () => {
  const fake = backend()
  const frame = fake.frame()
  fake.frame = vi
    .fn()
    .mockReturnValueOnce(frame)
    .mockReturnValueOnce({
      ...frame,
      editables: [{left: 8, top: 80, right: 394, bottom: 142}],
    })
  await expect(tapPage(fake, 'button')).rejects.toThrow('mapped point changed')
  expect(fake.tap).not.toHaveBeenCalled()
})

test('a missing trusted pointerdown fails without resending', async () => {
  const fake = backend()
  fake.arrived.mockResolvedValue(false)
  const failure = tapPage(fake, 'button')
  await expect(failure).rejects.toBeInstanceOf(CaretTapError)
  await expect(failure).rejects.toThrow(/button.*pointerdown/)
  expect(fake.markSent).toHaveBeenCalledWith('tapPage')
  expect(fake.tap).toHaveBeenCalledExactlyOnceWith([22, 235])
})
