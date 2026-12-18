/**
 * Whether `output` is a `launchctl list` table: its `PID\tStatus\tLabel` header line is there. A list with no
 * such line is another format, or an error that exited 0, and says nothing about what runs.
 */
export function hasProcessList(output: string): boolean {
  return /^PID\tStatus\tLabel\r?$/m.test(output)
}

/**
 * Whether `launchctl list` output has a running Safari: a row with a live PID and Safari's application label,
 * `<pid>\t<status>\tUIKitApplication:com.apple.mobilesafari[<instance>]…`. A `-` PID is a job that is not running,
 * and the `com.apple.webkit.*` daemons and other bundles' labels are not Safari.
 */
export function safariRunning(output: string): boolean {
  return /^\d+\t[^\t]*\tUIKitApplication:com\.apple\.mobilesafari\[/m.test(
    output,
  )
}
