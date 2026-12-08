import {expect, test} from 'vitest'
import {type KvmAccess, type Sudo, kvm} from './kvm.ts'

const RULE =
  'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"'
const BY_HAND = [
  `  echo '${RULE}' | sudo tee /etc/udev/rules.d/99-kvm4all.rules`,
  '  sudo udevadm control --reload-rules',
  '  sudo udevadm trigger --name-match=kvm',
]

/**
 * Runs the KVM check with /dev/kvm answering `access` in turn, the last answer repeating, and `sudo` answering each
 * call with the next of `sudo`, every call succeeding once they run out.
 */
async function check(
  options: {platform?: NodeJS.Platform; withKvm?: boolean},
  given: {
    access: KvmAccess[]
    sudo?: (Awaited<ReturnType<Sudo>> | undefined)[] | 'missing'
  },
) {
  const out: string[] = []
  const calls: string[] = []
  const answers = [...given.access]
  const replies = given.sudo === 'missing' ? [] : [...(given.sudo ?? [])]
  let waited = 0
  const result = await kvm(
    {platform: options.platform ?? 'linux', withKvm: options.withKvm ?? false},
    {
      access: () => (answers.length > 1 ? answers.shift()! : answers[0]!),
      sudo: (args, stdin) => {
        calls.push(
          `sudo ${args.join(' ')}${stdin === undefined ? '' : ` < ${JSON.stringify(stdin)}`}`,
        )
        if (given.sudo === 'missing') {
          return Promise.resolve('missing')
        }
        return Promise.resolve(replies.shift() ?? {status: 0, stderr: ''})
      },
      sleep: (seconds) => {
        waited += seconds
        return Promise.resolve()
      },
      out: (text) => out.push(text),
      ok: (line) => out.push(`✓ ${line}\n`),
      fail: (lines) => out.push(`✗ ${lines.join('\n  ')}\n`),
    },
  )
  return {result, calls, waited, out: out.join('').trimEnd().split('\n')}
}

test('on Linux, a /dev/kvm this user can read and write passes with and without --with-kvm, and changes nothing', async () => {
  expect([
    await check({}, {access: ['usable']}),
    await check({withKvm: true}, {access: ['usable']}),
  ]).toEqual([
    {result: true, calls: [], waited: 0, out: ['✓ /dev/kvm']},
    {result: true, calls: [], waited: 0, out: ['✓ /dev/kvm']},
  ])
})

test('on Linux without --with-kvm, a /dev/kvm this user cannot open fails with --with-kvm and the commands to run by hand, and runs no sudo', async () => {
  expect(await check({}, {access: ['denied']})).toEqual({
    result: false,
    calls: [],
    waited: 0,
    out: [
      '✗ /dev/kvm is not readable and writable by this user, so the emulator cannot use KVM. Run thumbjar setup android --with-kvm to let every user open it, or run:',
      ...BY_HAND.map((line) => `  ${line}`),
    ],
  })
})

test('on Linux with --with-kvm, installs the udev rule with non-interactive sudo, reloads and triggers it, and checks again', async () => {
  expect(await check({withKvm: true}, {access: ['denied', 'usable']})).toEqual({
    result: true,
    calls: [
      `sudo -n tee /etc/udev/rules.d/99-kvm4all.rules < ${JSON.stringify(`${RULE}\n`)}`,
      'sudo -n udevadm control --reload-rules',
      'sudo -n udevadm trigger --name-match=kvm',
    ],
    waited: 0,
    out: [
      '/dev/kvm is not readable and writable by this user. Letting every user open it with a udev rule, with sudo:',
      `  echo '${RULE}' | sudo -n tee /etc/udev/rules.d/99-kvm4all.rules`,
      '  sudo -n udevadm control --reload-rules',
      '  sudo -n udevadm trigger --name-match=kvm',
      '✓ /dev/kvm, readable and writable by every user through /etc/udev/rules.d/99-kvm4all.rules',
    ],
  })
})

test('waits for udev to apply the triggered rule, up to 5 seconds', async () => {
  const late = await check(
    {withKvm: true},
    {access: ['denied', 'denied', 'usable']},
  )
  expect({result: late.result, waited: late.waited}).toEqual({
    result: true,
    waited: 1,
  })
})

test('fails with the commands to run by hand when the rule is in place but /dev/kvm is still not usable', async () => {
  const result = await check({withKvm: true}, {access: ['denied']})
  expect({
    result: result.result,
    calls: result.calls.length,
    waited: result.waited,
    out: result.out.slice(4),
  }).toEqual({
    result: false,
    calls: 3,
    waited: 5,
    out: [
      '✗ /dev/kvm is still not readable and writable by this user 5 seconds after installing the udev rule. Check its owner and mode with ls -l /dev/kvm, or run:',
      ...BY_HAND.map((line) => `  ${line}`),
    ],
  })
})

test('fails at the first sudo call that fails, saying why, with the commands to run by hand', async () => {
  const result = await check(
    {withKvm: true},
    {
      access: ['denied'],
      sudo: [{status: 1, stderr: 'sudo: a password is required\n'}],
    },
  )
  expect({
    result: result.result,
    calls: result.calls.length,
    out: result.out.slice(4),
  }).toEqual({
    result: false,
    calls: 1,
    out: [
      '✗ sudo -n tee /etc/udev/rules.d/99-kvm4all.rules exited with 1: sudo: a password is required',
      '  Run these yourself, then thumbjar setup android again:',
      ...BY_HAND.map((line) => `  ${line}`),
    ],
  })
})

test('names a later sudo call that fails, with no output', async () => {
  const result = await check(
    {withKvm: true},
    {access: ['denied'], sudo: [undefined, {status: 3, stderr: ''}]},
  )
  expect({result: result.result, out: result.out.slice(4, 6)}).toEqual({
    result: false,
    out: [
      '✗ sudo -n udevadm control --reload-rules exited with 3',
      '  Run these yourself, then thumbjar setup android again:',
    ],
  })
})

test('fails with the commands to run as root when there is no sudo', async () => {
  const result = await check(
    {withKvm: true},
    {access: ['denied'], sudo: 'missing'},
  )
  expect({result: result.result, out: result.out.slice(4)}).toEqual({
    result: false,
    out: [
      '✗ sudo is not on PATH, so thumbjar cannot install the udev rule. Run these as root, then thumbjar setup android again:',
      ...BY_HAND.map((line) => `  ${line.replaceAll('sudo ', '')}`),
    ],
  })
})

test('on Linux, a missing /dev/kvm fails with and without --with-kvm, which cannot create it', async () => {
  const missing = [
    '✗ /dev/kvm is missing, so the emulator cannot use KVM. Turn on hardware virtualization (nested virtualization on a VM) and load the kvm kernel module.',
  ]
  expect([
    await check({}, {access: ['missing']}),
    await check({withKvm: true}, {access: ['missing']}),
  ]).toEqual([
    {result: false, calls: [], waited: 0, out: missing},
    {result: false, calls: [], waited: 0, out: missing},
  ])
})

test('on macOS, checks nothing, and --with-kvm is a no-op with a note', async () => {
  expect([
    await check({platform: 'darwin'}, {access: ['missing']}),
    await check({platform: 'darwin', withKvm: true}, {access: ['missing']}),
  ]).toEqual([
    {result: true, calls: [], waited: 0, out: ['']},
    {
      result: true,
      calls: [],
      waited: 0,
      out: [
        '--with-kvm does nothing on macOS, where the emulator uses Hypervisor.framework, not /dev/kvm.',
      ],
    },
  ])
})
