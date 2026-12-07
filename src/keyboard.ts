export function regionalKeyboard(tag: string): string {
  let locale: Intl.Locale
  try {
    locale = new Intl.Locale(Intl.getCanonicalLocales(tag)[0]!)
  } catch {
    throw new Error(
      `Keyboard ${JSON.stringify(tag)} must be a valid BCP-47 tag with a region.`,
    )
  }
  if (!locale.region) {
    const regional = locale.maximize()
    const suggestion = regional.region
      ? ` Use ${new Intl.Locale(locale, {region: regional.region})}.`
      : ' Use a regional tag such as en-US.'
    throw new Error(
      `Keyboard ${JSON.stringify(tag)} needs a region.${suggestion}`,
    )
  }
  return locale.toString()
}

export function resolveKeyboard(
  tag: string,
  layout?: string,
): {keyboard: string; layout?: string} {
  const keyboard = regionalKeyboard(tag)
  if (composes(keyboard)) {
    if (layout !== undefined && layout.toLowerCase() !== 'qwerty') {
      throw new Error(
        'thumbjar types Japanese with the romaji QWERTY layout. Drop the layout name.',
      )
    }
    return {keyboard}
  }
  return {keyboard, ...(layout === undefined ? {} : {layout})}
}

export function composes(tag: string): boolean {
  return new Intl.Locale(tag).language === 'ja'
}
