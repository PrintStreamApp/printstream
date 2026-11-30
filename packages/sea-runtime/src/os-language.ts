import { execFileSync } from 'node:child_process'

/**
 * The operating system's ordered language preferences, for native hosts that show their own text
 * (tray menus, the setup window) before or without a web app to ask. Generic: it returns BCP 47
 * tags and leaves choosing a supported language to the caller (`resolveLocale` in
 * `@printstream/shared`), so this package never needs the catalogs.
 *
 * POSIX locale variables are read the way gettext reads them: `LANGUAGE` (a colon-separated list)
 * first, unless the effective locale (the first of `LC_ALL`, `LC_MESSAGES`, `LANG` that is set) is
 * `C` or `POSIX`, in which case gettext ignores `LANGUAGE` and so does this; then that effective
 * locale. On Windows the user's display languages come next (Settings, Time & language, the order
 * Windows shows its own text in), read from the registry, because the runtime's default locale
 * follows the regional format, which can differ. The runtime's default locale (`Intl`) comes last.
 *
 * @param env Environment to read; defaults to `process.env`.
 * @param runtimeLocale The JavaScript runtime's default locale; defaults to `Intl`'s.
 * @param displayLanguages The Windows display languages in order; defaults to reading them on
 *   Windows (empty elsewhere). Tests pass their own.
 */
export function osLanguagePreferences(
  env: Record<string, string | undefined> = process.env,
  runtimeLocale: string | undefined = defaultRuntimeLocale(),
  displayLanguages: readonly string[] = process.platform === 'win32' ? windowsDisplayLanguages() : []
): string[] {
  const candidates: string[] = []
  const effective = ['LC_ALL', 'LC_MESSAGES', 'LANG']
    .map((name) => env[name]?.trim())
    .find((value): value is string => Boolean(value))
  const effectiveIsPlain = effective !== undefined && posixLocaleToTag(effective) === null
  const language = env.LANGUAGE?.trim()
  if (language && !effectiveIsPlain) candidates.push(...language.split(':'))
  if (effective) candidates.push(effective)
  candidates.push(...displayLanguages)
  if (runtimeLocale) candidates.push(runtimeLocale)

  const tags: string[] = []
  for (const candidate of candidates) {
    const tag = posixLocaleToTag(candidate)
    if (tag && !tags.includes(tag)) tags.push(tag)
  }
  return tags
}

/**
 * The Windows user's display languages, most preferred first, from the registry
 * (`HKCU\Control Panel\International\User Profile`, value `Languages`), or an empty list when
 * it cannot be read. Synchronous and quick: hosts call it once at start.
 */
export function windowsDisplayLanguages(
  read: () => string = () => execFileSync('reg', ['query', 'HKCU\\Control Panel\\International\\User Profile', '/v', 'Languages'], { encoding: 'utf8', windowsHide: true, timeout: 3000 })
): string[] {
  try {
    const line = read().split(/\r?\n/).find((entry) => /\bLanguages\b.*REG_MULTI_SZ/.test(entry))
    if (!line) return []
    const value = line.split('REG_MULTI_SZ')[1]?.trim() ?? ''
    return value.split('\\0').map((tag) => tag.trim()).filter(Boolean)
  } catch {
    return []
  }
}

/**
 * A POSIX locale name (`fr_CA.UTF-8`, `de_DE@euro`) or a BCP 47 tag as a BCP 47 tag (`fr-CA`), or
 * null for `C`, `POSIX` and anything that is not a language.
 */
export function posixLocaleToTag(value: string): string | null {
  const base = value.trim().split('.')[0]?.split('@')[0] ?? ''
  if (!base || base === 'C' || base === 'POSIX') return null
  const tag = base.replaceAll('_', '-')
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(tag)) return null
  return tag
}

function defaultRuntimeLocale(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale
  } catch {
    return undefined
  }
}
