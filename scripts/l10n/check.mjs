/**
 * `npm run check:l10n` (app-standards LOC-9): fails when the wording catalogs or the keys the code
 * uses are out of step. Part of `validate`.
 *
 * Checks, for the public catalogs in `packages/shared/src/messages/` and, when present, the private
 * cloud catalogs in `packages/shared/src/private/messages/` (absent from the public snapshot):
 * - the catalog files are exactly the seven wording catalogs named in `locales.ts`;
 * - every translated key exists in `en-US`, keeps its placeholders, and is not empty;
 * - keys are dotted kebab ids and values contain no em dash;
 * - every key the code passes to a translation call exists, and every `en-US` key is used;
 * - public and private catalogs never define the same key;
 * - code the public snapshot ships uses only public keys, and every public key is used by code it
 *   ships, so the check passes there too (`isPublicFile` from the export guards decides; in the
 *   snapshot, which has no export scripts, every file is public);
 * - English-literal API errors, and English written straight into JSX (`ui-text.mjs`), do not grow
 *   past the recorded ratchets. Staff-only screens (`isStaffOnlyFile`) stay English and are not
 *   counted.
 * - Zod messages in the shared package, the API and the web are `validationMessage(...)` keys,
 *   never English literals (`literalZodMessages`), except the internal data checks in
 *   `ZOD_MESSAGE_ALLOWLIST`.
 *
 * `npm run check:l10n -- --report` also lists the JSX literals left per area, largest first, to
 * plan and track the extraction.
 *
 * Every translated catalog must be complete (`REQUIRE_COMPLETE_CATALOGS` below).
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ZOD_MESSAGE_ALLOWLIST, androidHostLocaleProblems, catalogProblems, isStaffOnlyFile, keysUsedIn, literalErrorCount, literalZodMessages, nameableKeys, pluralBase, windowsPackageDeclarationProblems, wordingProblems } from './rules.mjs'
import { uiTextLiterals } from './ui-text.mjs'

/**
 * On since step 4 of the localization plan drafted the seven catalogs: every translated catalog
 * must have every key and every plural form its language uses.
 */
const REQUIRE_COMPLETE_CATALOGS = true

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const PUBLIC_DIR = path.join(repoRoot, 'packages/shared/src/messages')
const PRIVATE_DIR = path.join(repoRoot, 'packages/shared/src/private/messages')
const BASELINE_FILE = path.join(repoRoot, 'scripts/l10n/literal-text-baseline.json')
/**
 * The export's deny lists, which decide what the public snapshot ships. They stay private (the
 * snapshot leaves out `scripts/export/`), so in the snapshot itself every file present is public:
 * whatever the export leaves out is already gone.
 */
const EXPORT_GUARDS = path.join(repoRoot, 'scripts/export/export-public-guards.mjs')
// The private tree without its guards would make every key check below pass trivially.
if (!existsSync(EXPORT_GUARDS) && existsSync(PRIVATE_DIR)) {
  throw new Error(`${path.relative(repoRoot, EXPORT_GUARDS)} is missing; check:l10n needs it to tell what the public snapshot ships.`)
}
const isPublicFile = existsSync(EXPORT_GUARDS)
  ? (await import(pathToFileURL(EXPORT_GUARDS).href)).isPublicFile
  : () => true
const SOURCE_ROOTS = ['apps', 'packages']
/**
 * Source folders outside an `src` child of a workspace: the desktop host (its Electron project
 * keeps code in `electron/src` and the packaging scripts that read catalog keys in `electron/scripts`).
 */
const EXTRA_SOURCE_DIRS = ['apps/desktop/electron/src', 'apps/desktop/electron/scripts']
/**
 * Android host sources that name catalog keys outside an `src` folder: the Java plugin
 * (`NativeText.text("host.android...", ...)`) and the shell's offline recovery page
 * (`data-host-text`). Both are closed, so they are simply absent from the public snapshot.
 */
const ANDROID_HOST_SOURCES = ['apps/mobile/android-plugin/java', 'apps/mobile/recovery.html']
/** The Android host's locale resolver, whose copy of the supported identities LOC-10 checks. */
const ANDROID_HOST_TEXT = 'apps/mobile/android-plugin/java/app/printstream/HostText.java'

/** Adds the Java and Kotlin files under an Android host folder. */
function walkAndroidHost(directory, files) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) walkAndroidHost(full, files)
    else if (/\.(?:java|kt)$/.test(entry.name)) files.push(full)
  }
}

/** The script that writes the Windows package manifest and its language declaration. */
const WINDOWS_PACKAGE_SCRIPT = 'apps/desktop/electron/scripts/package-msix.ps1'
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'android', '.artifacts', 'release', 'artifacts'])

/** The `wordingCatalogs` list declared in `locales.ts`, the single statement of the set. */
function declaredWordingCatalogs() {
  const source = readFileSync(path.join(repoRoot, 'packages/shared/src/locales.ts'), 'utf8')
  const list = source.match(/export const wordingCatalogs = \[([^\]]*)\]/)?.[1] ?? ''
  return [...list.matchAll(/'([^']+)'/g)].map((match) => match[1])
}

/** The `supportedLocales` list declared in `locales.ts`, in its standard order. */
function declaredSupportedLocales() {
  const source = readFileSync(path.join(repoRoot, 'packages/shared/src/locales.ts'), 'utf8')
  const list = source.match(/export const supportedLocales = \[([^\]]*)\]/)?.[1] ?? ''
  return [...list.matchAll(/'([^']+)'/g)].map((match) => match[1])
}

/** Reads every `<identity>.json` in a catalog folder. */
function readCatalogs(directory) {
  const catalogs = new Map()
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.json')) continue
    catalogs.set(name.slice(0, -'.json'.length), JSON.parse(readFileSync(path.join(directory, name), 'utf8')))
  }
  return catalogs
}

/** Source files in every app's and package's `src` folder, tests excluded. */
function sourceFiles() {
  const files = []
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(?:ts|tsx|mts|js|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) files.push(full)
    }
  }
  for (const root of SOURCE_ROOTS) {
    for (const workspace of readdirSync(path.join(repoRoot, root))) {
      const src = path.join(repoRoot, root, workspace, 'src')
      if (existsSync(src) && statSync(src).isDirectory()) walk(src)
    }
  }
  for (const directory of EXTRA_SOURCE_DIRS) {
    const full = path.join(repoRoot, directory)
    if (existsSync(full) && statSync(full).isDirectory()) walk(full)
  }
  for (const entry of ANDROID_HOST_SOURCES) {
    const full = path.join(repoRoot, entry)
    if (!existsSync(full)) continue
    if (statSync(full).isDirectory()) walkAndroidHost(full, files)
    else files.push(full)
  }
  return files
}

/**
 * The area a JSX literal is reported under: the workspace's `src` child, one level deeper for the
 * folders that group many areas (`components/printers`, `plugins/orders`, `private/cloud`).
 */
function reportArea(file) {
  const parts = path.relative(repoRoot, file).split(path.sep)
  const grouped = new Set(['components', 'pages', 'plugins', 'private'])
  const depth = grouped.has(parts[3]) && parts.length > 5 ? 5 : 4
  return parts.slice(0, depth).join('/')
}

/** Checks one catalog folder against the declared set. Returns its `en-US` catalog and problems. */
function checkFolder(label, directory, wordings) {
  const problems = []
  const catalogs = readCatalogs(directory)
  const onDisk = [...catalogs.keys()].sort()
  if (onDisk.join() !== [...wordings].sort().join()) {
    problems.push(`${label}: catalog files are [${onDisk.join(', ')}], expected the seven wording catalogs [${wordings.join(', ')}]`)
  }
  const english = catalogs.get('en-US') ?? {}
  for (const [wording, catalog] of catalogs) {
    problems.push(...wordingProblems(`${label} ${wording}`, catalog))
    if (wording !== 'en-US') {
      problems.push(...catalogProblems(`${label} ${wording}`, english, catalog, { requireComplete: REQUIRE_COMPLETE_CATALOGS, locale: wording }))
    }
  }
  return { english, problems }
}

function main() {
  const wordings = declaredWordingCatalogs()
  const problems = []

  const publicResult = checkFolder('public', PUBLIC_DIR, wordings)
  problems.push(...publicResult.problems)

  // LOC-10: the Windows package declares exactly the supported identities (absent from the public snapshot).
  const windowsPackageScript = path.join(repoRoot, WINDOWS_PACKAGE_SCRIPT)
  if (existsSync(windowsPackageScript)) {
    problems.push(...windowsPackageDeclarationProblems(readFileSync(windowsPackageScript, 'utf8'), declaredSupportedLocales()))
  }
  const androidHostText = path.join(repoRoot, ANDROID_HOST_TEXT)
  if (existsSync(androidHostText)) {
    problems.push(...androidHostLocaleProblems(readFileSync(androidHostText, 'utf8'), declaredSupportedLocales()))
  }
  let english = { ...publicResult.english }
  if (existsSync(PRIVATE_DIR)) {
    const privateResult = checkFolder('private', PRIVATE_DIR, wordings)
    problems.push(...privateResult.problems)
    for (const key of Object.keys(privateResult.english)) {
      if (Object.hasOwn(english, key)) problems.push(`"${key}" is defined in both the public and the private catalog`)
    }
    english = { ...english, ...privateResult.english }
  }

  // Code names a plural group by its base key (`tr('printer.count', { count })`).
  const publicNames = nameableKeys(publicResult.english)
  const allNames = nameableKeys(english)
  for (const key of Object.keys(english)) {
    const base = pluralBase(key)
    if (base && !Object.hasOwn(english, `${base}.other`)) problems.push(`plural "${base}" has no en-US "${base}.other" form`)
  }

  // Keys the code uses, and the literal ratchets, from one pass over the sources.
  const used = new Map()
  const usedByPublicCode = new Set()
  let literalErrors = 0
  let literalUiText = 0
  const uiTextByArea = new Map()
  for (const file of sourceFiles()) {
    const source = readFileSync(file, 'utf8')
    const relative = path.relative(repoRoot, file).split(path.sep).join('/')
    const shipsPublicly = isPublicFile(relative)
    for (const key of keysUsedIn(source)) {
      if (!used.has(key)) used.set(key, relative)
      if (!shipsPublicly) continue
      usedByPublicCode.add(key)
      if (!publicNames.has(key) && allNames.has(key)) {
        problems.push(`${relative} uses "${key}", which only the private catalog defines; code the public snapshot ships needs a public key`)
      }
    }
    if (file.includes(`${path.sep}apps${path.sep}api${path.sep}`)) literalErrors += literalErrorCount(source)
    // Zod messages reach users as validation errors, so they are catalog keys, never English.
    if (/^(?:packages\/shared|apps\/api|apps\/web)\/src\//.test(relative) && !ZOD_MESSAGE_ALLOWLIST.has(relative)) {
      for (const snippet of literalZodMessages(source)) {
        problems.push(`${relative} has an English Zod message (${snippet}); write it as validationMessage('validation....')`)
      }
    }
    if (file.endsWith('.tsx') && !isStaffOnlyFile(relative)) {
      const count = uiTextLiterals(source, file).length
      literalUiText += count
      if (count > 0) uiTextByArea.set(reportArea(file), (uiTextByArea.get(reportArea(file)) ?? 0) + count)
    }
  }
  for (const [key, file] of used) {
    if (!allNames.has(key)) problems.push(`${file} uses "${key}", which no en-US catalog defines`)
  }
  for (const key of allNames) {
    if (!used.has(key)) problems.push(`"${key}" is in the en-US catalog but no code uses it`)
  }
  for (const key of publicNames) {
    if (used.has(key) && !usedByPublicCode.has(key)) {
      problems.push(`"${key}" is in the public catalog but only code the public snapshot leaves out uses it; move it to the private catalog`)
    }
  }

  if (process.argv.includes('--report')) {
    console.log(`[l10n] JSX literals left: ${literalUiText}`)
    for (const [area, count] of [...uiTextByArea].sort((a, b) => b[1] - a[1])) console.log(`  ${String(count).padStart(5)}  ${area}`)
  }

  const baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8'))
  const ratchets = [
    { name: 'literalApiErrors', count: literalErrors, what: 'API errors thrown as English literals', fix: "new user-facing errors take a catalog key (text('error....'))" },
    { name: 'literalUiText', count: literalUiText, what: 'English literals in JSX', fix: 'new text takes a catalog key (tr(...)); run with --report to see where' }
  ]
  for (const ratchet of ratchets) {
    const recorded = baseline[ratchet.name]
    if (ratchet.count > recorded) {
      problems.push(`${ratchet.what} rose from ${recorded} to ${ratchet.count}: ${ratchet.fix}`)
    } else if (ratchet.count < recorded) {
      console.log(`[l10n] ${ratchet.what} fell to ${ratchet.count}; lower ${ratchet.name} in scripts/l10n/literal-text-baseline.json to keep the ratchet tight.`)
    }
  }

  if (problems.length > 0) {
    console.error(`[l10n] ${problems.length} problem(s):\n  ${problems.join('\n  ')}`)
    process.exitCode = 1
    return
  }
  console.log(`[l10n] ${Object.keys(english).length} keys, ${wordings.length} wording catalogs: OK${REQUIRE_COMPLETE_CATALOGS ? '' : ' (translations still being drafted)'}`)
}

main()
