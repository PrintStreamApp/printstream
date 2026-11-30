/**
 * The catalog rules `check:l10n` enforces (app-standards LOC-9), as pure functions over catalog
 * objects and source text so each rule is tested on its own. `check.mjs` reads the files and
 * reports; nothing here touches the disk.
 */

/** CLDR plural categories, the last segment of a plural key (`printer.count.one`). */
export const PLURAL_CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other']

/** The base key of a plural form (`printer.count` for `printer.count.one`), or null. */
export function pluralBase(key) {
  const dot = key.lastIndexOf('.')
  if (dot < 0 || !PLURAL_CATEGORIES.includes(key.slice(dot + 1))) return null
  return key.slice(0, dot)
}

/** The keys code may name: plain keys, and the base of each plural group. */
export function nameableKeys(catalog) {
  const names = new Set()
  for (const key of Object.keys(catalog)) names.add(pluralBase(key) ?? key)
  return names
}

/**
 * The plural categories a wording catalog's language needs (`['one', 'other']` for English,
 * `['other']` for Japanese, `['one', 'many', 'other']` for French).
 */
export function pluralCategoriesFor(wording) {
  return new Intl.PluralRules(wording).resolvedOptions().pluralCategories
}

/** Every `{{name}}` placeholder in a value, sorted, so two wordings can be compared. */
export function placeholders(value) {
  return [...value.matchAll(/{{\s*(\w+)\s*}}/g)].map((match) => match[1]).sort()
}

/**
 * The inline markup tags in a value (`<strong>` in a `RichText` sentence), sorted, so a
 * translation keeps the same styled runs.
 */
export function markupTags(value) {
  return [...value.matchAll(/<([a-z][a-z0-9]*)>/g)].map((match) => match[1]).sort()
}

/**
 * Problems in one translated catalog measured against `en-US`.
 *
 * @param {string} wording The catalog's label in messages (`fr-FR`, or `public fr-FR`).
 * @param {Record<string, string>} english The `en-US` catalog.
 * @param {Record<string, string>} catalog The catalog being checked.
 * @param {{ requireComplete: boolean, locale?: string }} options `requireComplete`: whether every
 *   English key and every plural form the language uses must be present (on since the catalogs
 *   were drafted); keys that are present are held to every other rule either way. `locale`: the
 *   language whose plural categories apply, when `wording` is a label rather than a locale tag.
 * @returns {string[]} One message per problem.
 */
export function catalogProblems(wording, english, catalog, { requireComplete, locale = wording }) {
  const problems = []
  const englishPlurals = new Set(Object.keys(english).map(pluralBase).filter(Boolean))

  // The English text a translated key is measured against: its own entry, or for a plural form
  // English lacks (French `many`), English's `other` form.
  const sourceFor = (key) => {
    if (Object.hasOwn(english, key)) return english[key]
    const base = pluralBase(key)
    return base && englishPlurals.has(base) ? english[`${base}.other`] : undefined
  }

  for (const [key, value] of Object.entries(catalog)) {
    const source = sourceFor(key)
    if (source === undefined) {
      problems.push(`${wording}: "${key}" is not an en-US key`)
      continue
    }
    if (typeof value !== 'string' || !value.trim()) {
      problems.push(`${wording}: "${key}" is empty`)
      continue
    }
    if (placeholders(value).join() !== placeholders(source).join()) {
      problems.push(`${wording}: "${key}" has placeholders {${placeholders(value).join(', ')}}, en-US has {${placeholders(source).join(', ')}}`)
    }
    if (markupTags(value).join() !== markupTags(source).join()) {
      problems.push(`${wording}: "${key}" has markup <${markupTags(value).join('>, <')}>, en-US has <${markupTags(source).join('>, <')}>`)
    }
  }

  if (requireComplete) {
    for (const key of Object.keys(english)) {
      if (pluralBase(key) === null && !Object.hasOwn(catalog, key)) problems.push(`${wording}: "${key}" is missing`)
    }
    // A plural group needs the forms this language uses, which need not be English's.
    for (const base of englishPlurals) {
      for (const category of pluralCategoriesFor(locale)) {
        if (!Object.hasOwn(catalog, `${base}.${category}`)) problems.push(`${wording}: "${base}.${category}" is missing`)
      }
    }
  }
  return problems
}

/** Problems that apply to the text of any catalog: empty values and house writing rules. */
export function wordingProblems(wording, catalog) {
  const problems = []
  for (const [key, value] of Object.entries(catalog)) {
    if (typeof value !== 'string' || !value.trim()) problems.push(`${wording}: "${key}" is empty`)
    else if (value.includes('\u2014')) problems.push(`${wording}: "${key}" contains an em dash`)
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/.test(key)) {
      problems.push(`${wording}: "${key}" is not a dotted, lower-case kebab key (D-099)`)
    }
  }
  return problems
}

/**
 * Catalog keys a source file names. A key is a quoted dotted id passed to one of the translation
 * calls (`tr`, `t`, `text`, `message`, `i18nKey=`, the desktop host's `nativeText` and
 * `packageResource`, the local shell's `hostText` and `hostHtml`, the Android host's Java
 * `NativeText.text("key", ...)` and `HostTextException.text("key")`, and the recovery page's
 * `data-host-text="key"`), so English sentences and unrelated strings are never mistaken for keys.
 */
export function keysUsedIn(source) {
  const keys = new Set()
  const call = /\b(?:tr|t|text|hasMessage|chainTexts|validationMessage|nativeText|packageResource|hostText|hostHtml)\(\s*['"`]([a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+)['"`]/g
  const messageCall = /\bmessage\(\s*[^,()]+,\s*['"`]([a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+)['"`]/g
  const attribute = /\b(?:i18nKey|data-host-text)=\s*['"]([a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+)['"]/g
  for (const pattern of [call, messageCall, attribute]) {
    for (const match of source.matchAll(pattern)) keys.add(match[1])
  }
  // `i18nKey={condition ? 'a.key' : 'b.key'}`: every quoted key inside the braces.
  for (const expression of source.matchAll(/\bi18nKey=\{([^{}]*)\}/g)) {
    for (const match of expression[1].matchAll(/['"`]([a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+)['"`]/g)) keys.add(match[1])
  }
  return keys
}

/**
 * User-facing API errors still thrown as English literals: `badRequest('...')` and its siblings,
 * and `new HttpError(400, '...')`. `check:l10n` holds this count to a ratchet so the number only
 * falls as step 2 converts them to catalog keys.
 */
export function literalErrorCount(source) {
  const helper = /\b(?:badRequest|unauthorized|forbidden|notFound|conflict)\(\s*['"`]/g
  const constructed = /\bnew HttpError\(\s*\d+\s*,\s*['"`]/g
  return (source.match(helper)?.length ?? 0) + (source.match(constructed)?.length ?? 0)
}

/**
 * Staff-only and developer-only screens, which stay English (LOC-1: developer and staff surfaces
 * are not localized), so their literals are not counted by the JSX ratchet. The hosted edition's
 * operator console: every `Platform*` screen and dialog under `apps/web/src/private/`, plus the
 * helpers only those screens open; and the development-only sign-in form. A file added to the
 * console takes a `Platform` name or joins this list.
 */
const STAFF_ONLY_FILES = new Set([
  'apps/web/src/plugins/auth-local/AuthLocalDevelopmentSignIn.tsx',
  'apps/web/src/private/cloud/AccountFilterControl.tsx',
  'apps/web/src/private/cloud/PriceReviewDialog.tsx',
  'apps/web/src/private/cloud/ProviderConfirmationDialog.tsx',
  'apps/web/src/private/cloud/WorkspaceManagementSection.tsx',
  'apps/web/src/private/cloud/feature-usage/WorkspaceUsageDialog.tsx'
])

/** Whether `relative` (a repo-relative path) is a staff-only screen the JSX ratchet skips. */
export function isStaffOnlyFile(relative) {
  if (STAFF_ONLY_FILES.has(relative)) return true
  if (!relative.startsWith('apps/web/src/private/')) return false
  return relative.slice(relative.lastIndexOf('/') + 1).startsWith('Platform') || STAFF_ONLY_FILES.has(relative)
}

/**
 * Problems with the Windows package's language declaration (LOC-10): the `<Resource Language>`
 * entries the MSIX script writes must be the supported identities in the standard order, so the
 * Store and Windows offer exactly the languages the app speaks.
 *
 * @param scriptSource The text of the script that writes the package manifest.
 * @param supported The supported identities, in order.
 */
export function windowsPackageDeclarationProblems(scriptSource, supported) {
  const declared = [...scriptSource.matchAll(/<Resource\s+Language="([^"]+)"\s*\/>/g)].map((match) => match[1])
  if (declared.join(',') === supported.join(',')) return []
  return [`the Windows package declares [${declared.join(', ')}]; it must declare [${supported.join(', ')}] in that order`]
}

/**
 * LOC-10 for the Android host: its own copy of the supported identities (`SUPPORTED_LOCALES` in
 * `HostText.java`, which resolves the host's language) must equal `supportedLocales`, in order.
 * The `locales_config.xml` declaration itself is generated from `supportedLocales` at build time.
 */
export function androidHostLocaleProblems(javaSource, supported) {
  const list = javaSource.match(/SUPPORTED_LOCALES\s*=\s*[^;]*?asList\(([^)]*)\)/)?.[1] ?? ''
  const declared = [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1])
  if (declared.join(',') === supported.join(',')) return []
  return [`the Android host lists [${declared.join(', ')}]; it must list [${supported.join(', ')}] in that order`]
}

/** Zod checks whose LAST argument may be a message (`.min(1, 'msg')`, `.email('msg')`). */
const ZOD_MESSAGE_METHODS = new Set([
  'min', 'max', 'length', 'gt', 'gte', 'lt', 'lte', 'multipleOf', 'step', 'startsWith', 'endsWith', 'includes',
  'regex', 'email', 'url', 'uuid', 'cuid', 'cuid2', 'ulid', 'datetime', 'date', 'time', 'ip', 'emoji',
  'nonempty', 'positive', 'negative', 'nonnegative', 'nonpositive', 'int', 'finite', 'safe', 'refine', 'superRefine'
])

/** Splits a call's argument text at top-level commas (ignoring nested brackets, strings and regex). */
function splitArguments(argumentText) {
  const parts = []
  let depth = 0
  let current = ''
  let quote = null
  for (let index = 0; index < argumentText.length; index += 1) {
    const char = argumentText[index]
    if (quote) {
      current += char
      if (char === '\\') { current += argumentText[index + 1] ?? ''; index += 1; continue }
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'" || char === '`') { quote = char; current += char; continue }
    if (char === '/' && /[(,=:\s]$/.test(current.trimEnd().slice(-1) || '(') && argumentText[index + 1] !== '/' && argumentText[index + 1] !== '*') {
      // A regex literal: copy through its closing slash.
      let end = index + 1
      let inClass = false
      while (end < argumentText.length) {
        const c = argumentText[end]
        if (c === '\\') { end += 2; continue }
        if (c === '[') inClass = true
        else if (c === ']') inClass = false
        else if (c === '/' && !inClass) break
        end += 1
      }
      current += argumentText.slice(index, end + 1)
      index = end
      continue
    }
    if ('([{'.includes(char)) depth += 1
    if (')]}'.includes(char)) depth -= 1
    if (char === ',' && depth === 0) { parts.push(current); current = ''; continue }
    current += char
  }
  if (current.trim()) parts.push(current)
  return parts.map((part) => part.trim())
}

/** The text between a call's opening parenthesis at `open` and its matching close, or null. */
function callArguments(source, open) {
  let depth = 0
  let quote = null
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (quote) {
      if (char === '\\') { index += 1; continue }
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'" || char === '`') { quote = char; continue }
    if (char === '(') depth += 1
    if (char === ')') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, index)
    }
  }
  return null
}

const STRING_LITERAL = /^['"`]/
const MESSAGE_PROPERTY = /\bmessage\s*:\s*['"`]/

/**
 * Zod messages written as English literals instead of `validationMessage('validation....')`:
 * the last argument of a check (`.min(1, 'Name is required')`, `.refine(fn, 'msg')`), a `message:`
 * in a check's options object, and the `message` of `ctx.addIssue({...})`. Only files that import
 * Zod are scanned. Returns the offending snippets.
 */
export function literalZodMessages(source) {
  if (!/from ['"]zod['"]/.test(source)) return []
  const found = []
  const call = /\.([A-Za-z]+)\(/g
  for (const match of source.matchAll(call)) {
    const method = match[1]
    // A Zod check is chained onto a schema expression (`z.string().min(`, or a new line after one);
    // `config.int('key')` on a plain identifier is not Zod.
    const before = source.slice(0, match.index).trimEnd().at(-1)
    if (method !== 'addIssue' && before !== ')') continue
    const open = match.index + match[0].length - 1
    const args = callArguments(source, open)
    if (args === null) continue
    if (method === 'addIssue') {
      if (MESSAGE_PROPERTY.test(args)) found.push(`addIssue(${args.trim().slice(0, 80)})`)
      continue
    }
    if (!ZOD_MESSAGE_METHODS.has(method)) continue
    const parts = splitArguments(args)
    const last = parts.at(-1)
    if (!last) continue
    const onlyMessage = ['email', 'url', 'uuid', 'cuid', 'cuid2', 'ulid', 'nonempty', 'positive', 'negative', 'nonnegative', 'nonpositive', 'int', 'finite', 'safe', 'emoji'].includes(method)
    const messageSlot = onlyMessage ? parts.length >= 1 : parts.length >= 2
    if (!messageSlot) continue
    if (STRING_LITERAL.test(last) || (last.startsWith('{') && MESSAGE_PROPERTY.test(last))) {
      found.push(`.${method}(${args.trim().replace(/\s+/g, ' ').slice(0, 80)})`)
    }
  }
  for (const match of source.matchAll(/\b(?:required_error|invalid_type_error)\s*:\s*['"`]/g)) {
    found.push(source.slice(match.index, match.index + 80).replace(/\s+/g, ' '))
  }
  return found
}

/**
 * Files whose Zod messages validate internal data (a build-time catalog, operator configuration),
 * never a user's input, so they stay English (LOC-13).
 */
export const ZOD_MESSAGE_ALLOWLIST = new Set([
  'packages/shared/src/product-announcements.ts',
  'packages/shared/src/private/regional-pricing.ts',
  'apps/api/src/private/cloud/env.ts'
])
