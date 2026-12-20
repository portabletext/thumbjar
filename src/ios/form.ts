export type IosForm = 'phone' | 'tablet'

export function simulatorName(form: IosForm): string {
  return form === 'tablet' ? 'thumbjar-tablet' : 'thumbjar'
}

/** CoreSimulator device types are stable across simulator renames and Safari user agents. */
export function simulatorForm(identifier: string): IosForm | undefined {
  const prefix = 'com.apple.CoreSimulator.SimDeviceType.'
  if (!identifier.startsWith(prefix)) {
    return undefined
  }
  const type = identifier.slice(prefix.length)
  if (/^iPhone(?:-|$)/.test(type)) {
    return 'phone'
  }
  if (/^iPad-Pro-11-inch(?:-|$)/.test(type)) {
    return 'tablet'
  }
  return undefined
}

export function isForm(value: unknown): value is IosForm {
  return value === 'phone' || value === 'tablet'
}

export function unsupportedKeyboard(
  form: IosForm,
  keyboard: string,
): string | undefined {
  return form === 'tablet' && keyboard !== 'en-US'
    ? `The tablet form supports only the en-US keyboard, not ${keyboard}. Use \`--keyboard en-US\` (thumbjar run) or \`keyboard: 'en-US'\` (jarProject), or the phone form.`
    : undefined
}
