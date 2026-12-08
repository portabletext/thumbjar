// `thumbjar setup android`'s KVM check on Linux. The x86_64 emulator needs to open /dev/kvm, which GitHub's hosted Ubuntu
// runners ship as root:kvm 0660 with the runner's user outside the kvm group. With `--with-kvm`, setup installs the udev
// rule GitHub documents for those runners, with non-interactive sudo, and checks again. Without it, setup only says
// what to run. macOS has no /dev/kvm: the emulator uses Hypervisor.framework there.

import {accessSync, constants, existsSync} from 'node:fs'
import {delimiter, join} from 'node:path'
import {COMMAND_KILL_SECONDS, KILL_GRACE_SECONDS} from '../device/budget.ts'
import {execute} from '../process.ts'

export type KvmAccess = 'usable' | 'denied' | 'missing'

/** Runs `sudo` with `args` and `stdin`, or answers `missing` when there is no sudo to run. */
export type Sudo = (
  args: string[],
  stdin?: string,
) => Promise<{status: number; stderr: string; timedOut?: true} | 'missing'>

const DEVICE = '/dev/kvm'
const RULE_FILE = '/etc/udev/rules.d/99-kvm4all.rules'
const RULE =
  'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"'

/** The udev rule's install, as sudo arguments with the stdin each takes. */
const STEPS: {args: string[]; stdin?: string; shown: string}[] = [
  {
    args: ['tee', RULE_FILE],
    stdin: `${RULE}\n`,
    shown: `echo '${RULE}' | SUDO tee ${RULE_FILE}`,
  },
  {
    args: ['udevadm', 'control', '--reload-rules'],
    shown: 'SUDO udevadm control --reload-rules',
  },
  {
    args: ['udevadm', 'trigger', '--name-match=kvm'],
    shown: 'SUDO udevadm trigger --name-match=kvm',
  },
]

/** How long a check after the trigger waits for udev to apply the rule, polling each second. */
const SETTLE_SECONDS = 5

/** Each sudo call: `tee` and `udevadm` take well under a second. With 5 to stop and 2 of kill grace, the fix takes at most 3 × 27 + 5 seconds. */
const SUDO_SECONDS = 20

export const KVM_WORST_SECONDS =
  STEPS.length * (SUDO_SECONDS + COMMAND_KILL_SECONDS + KILL_GRACE_SECONDS) +
  SETTLE_SECONDS

function shown(sudo: string): string[] {
  return STEPS.map(({shown}) => `  ${shown.replace('SUDO ', sudo)}`)
}

/**
 * Checks /dev/kvm on Linux, and with `withKvm` lets every user open it when this one cannot. Resolves `true` when the
 * emulator can use it, or on macOS, which has none.
 */
export async function kvm(
  options: {platform: NodeJS.Platform; withKvm: boolean},
  io: {
    access?: () => KvmAccess
    sudo?: Sudo
    sleep?: (seconds: number) => Promise<void>
    out: (text: string) => void
    ok: (line: string) => void
    fail: (lines: string[]) => void
  },
): Promise<boolean> {
  if (options.platform !== 'linux') {
    if (options.withKvm) {
      io.out(
        '--with-kvm does nothing on macOS, where the emulator uses Hypervisor.framework, not /dev/kvm.\n',
      )
    }
    return true
  }
  const access = io.access ?? kvmAccess
  const state = access()
  if (state === 'usable') {
    io.ok(DEVICE)
    return true
  }
  if (state === 'missing') {
    io.fail([
      `${DEVICE} is missing, so the emulator cannot use KVM. Turn on hardware virtualization (nested virtualization on a VM) and load the kvm kernel module.`,
    ])
    return false
  }
  if (!options.withKvm) {
    io.fail([
      `${DEVICE} is not readable and writable by this user, so the emulator cannot use KVM. Run thumbjar setup android --with-kvm to let every user open it, or run:`,
      ...shown('sudo '),
    ])
    return false
  }

  io.out(
    [
      `${DEVICE} is not readable and writable by this user. Letting every user open it with a udev rule, with sudo:`,
      ...shown('sudo -n '),
      '',
    ].join('\n'),
  )
  const sudo = io.sudo ?? runSudo
  for (const step of STEPS) {
    const result = await sudo(['-n', ...step.args], step.stdin)
    if (result === 'missing') {
      io.fail([
        'sudo is not on PATH, so thumbjar cannot install the udev rule. Run these as root, then thumbjar setup android again:',
        ...shown(''),
      ])
      return false
    }
    if (result.status !== 0 || result.timedOut) {
      const command = `sudo -n ${step.args.join(' ')}`
      const why = result.stderr.trim().split('\n').at(-1)
      io.fail([
        result.timedOut
          ? `${command} did not finish within ${SUDO_SECONDS} seconds, so thumbjar stopped it.`
          : `${command} exited with ${result.status}${why ? `: ${why}` : ''}`,
        'Run these yourself, then thumbjar setup android again:',
        ...shown('sudo '),
      ])
      return false
    }
  }

  // `udevadm trigger` returns before udev has applied the rule to the device node.
  const sleep =
    io.sleep ??
    ((seconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000)))
  for (let waited = 0; ; waited++) {
    if (access() === 'usable') {
      io.ok(
        `${DEVICE}, readable and writable by every user through ${RULE_FILE}`,
      )
      return true
    }
    if (waited >= SETTLE_SECONDS) {
      break
    }
    await sleep(1)
  }
  io.fail([
    `${DEVICE} is still not readable and writable by this user ${SETTLE_SECONDS} seconds after installing the udev rule. Check its owner and mode with ls -l ${DEVICE}, or run:`,
    ...shown('sudo '),
  ])
  return false
}

function kvmAccess(): KvmAccess {
  if (!existsSync(DEVICE)) {
    return 'missing'
  }
  try {
    accessSync(DEVICE, constants.R_OK | constants.W_OK)
    return 'usable'
  } catch {
    return 'denied'
  }
}

const runSudo: Sudo = (args, stdin) => {
  const sudo = (process.env.PATH ?? '')
    .split(delimiter)
    .filter((directory) => directory !== '')
    .map((directory) => join(directory, 'sudo'))
    .find((file) => {
      try {
        accessSync(file, constants.X_OK)
        return true
      } catch {
        return false
      }
    })
  if (sudo === undefined) {
    return Promise.resolve('missing')
  }
  return execute(sudo, args, {
    group: false,
    seconds: SUDO_SECONDS,
    killAfter: COMMAND_KILL_SECONDS,
    ...(stdin === undefined ? {} : {stdin: {text: stdin}}),
  })
}
