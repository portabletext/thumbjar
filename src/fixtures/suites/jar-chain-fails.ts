import {expect, test} from 'vitest'
import {jar} from '../../vitest/jar.ts'

test.fails('Scenario: A forgotten second chain in a test marked fails', async (context) => {
  await jar(context).thumb.enter().run()
  jar(context).thumb.keys('a')
})

test.fails('Scenario: A forgotten second chain in a test marked fails whose assertion also fails', async (context) => {
  await jar(context).thumb.enter().run()
  jar(context).thumb.enter()
  expect('ok').toEqual('the text the second chain would have typed')
})

test('Scenario: A chain in a test skipped as it ran', (context) => {
  jar(context).thumb.enter()
  context.skip()
})

test.concurrent('Scenario: A forgotten chain in a concurrent test', (context) => {
  jar(context).thumb.enter()
})

test.concurrent('Scenario: A chain that ran in a concurrent test', async (context) => {
  const run = await jar(context).thumb.enter().run()

  expect(run.text).toEqual('foo\n')
})
