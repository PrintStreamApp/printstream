/**
 * The native hosts' translated text, as this package receives it: the operating system's language
 * preferences, PowerShell quoting of translated wording (typographic quotes and non-ASCII), and
 * the tray, setup window and uninstall prompt using the host's text with English as the fallback.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { osLanguagePreferences, posixLocaleToTag, windowsDisplayLanguages } from './os-language.js'
import { psSingleQuote, POWERSHELL_SCRIPT_BOM } from './powershell-quote.js'
import { generateLinuxTrayScript } from './tray/linux-tray.js'
import { englishTrayText, TRAY_RELAUNCH_EXIT_CODE, type TrayText } from './tray/tray-text.js'
import { generateWindowsTrayScript } from './tray/windows-tray.js'
import { ENGLISH_SETUP_GUI_TEXT, generateSetupGuiScript } from './setup-gui.js'
import { englishUninstallPromptText } from './windows-elevation.js'

test('OS language preferences follow gettext order, then the runtime locale', () => {
  assert.deepEqual(
    osLanguagePreferences({ LANGUAGE: 'fr_CA:fr', LC_ALL: 'de_DE.UTF-8', LANG: 'ja_JP.UTF-8' }, 'en-US', []),
    // LC_ALL is the effective locale, so LANG behind it is not read (as gettext does).
    ['fr-CA', 'fr', 'de-DE', 'en-US']
  )
  // An effective C or POSIX locale makes gettext ignore LANGUAGE, and so does this.
  assert.deepEqual(osLanguagePreferences({ LANGUAGE: 'fr_FR', LANG: 'C' }, 'en-US', []), ['en-US'])
  // Windows display languages come before the regional-format locale the runtime reports.
  assert.deepEqual(osLanguagePreferences({}, 'en-CA', ['fr-CA', 'en-US']), ['fr-CA', 'en-US', 'en-CA'])
  // C and POSIX name no language; duplicates are dropped.
  assert.deepEqual(osLanguagePreferences({ LANG: 'C.UTF-8', LC_MESSAGES: 'POSIX' }, 'es-ES', []), ['es-ES'])
  assert.deepEqual(osLanguagePreferences({ LANG: 'pt_BR.UTF-8' }, 'pt-BR', []), ['pt-BR'])
  assert.equal(posixLocaleToTag('de_DE@euro'), 'de-DE')
  assert.equal(posixLocaleToTag('not a locale'), null)
})

test('Windows display languages are read from the user profile in order', () => {
  const output = '\r\nHKEY_CURRENT_USER\\Control Panel\\International\\User Profile\r\n    Languages    REG_MULTI_SZ    fr-CA\\0en-US\r\n\r\n'
  assert.deepEqual(windowsDisplayLanguages(() => output), ['fr-CA', 'en-US'])
  assert.deepEqual(windowsDisplayLanguages(() => { throw new Error('no reg.exe') }), [])
  assert.deepEqual(windowsDisplayLanguages(() => 'ERROR: not found'), [])
})

test('PowerShell quoting doubles every character PowerShell reads as a single quote', () => {
  assert.equal(psSingleQuote("l'appli"), "l''appli")
  // U+2019 (the typographic apostrophe French and other translations use) also ends a literal.
  assert.equal(psSingleQuote('l\u2019application'), 'l\u2019\u2019application')
  assert.equal(psSingleQuote('\u2018a\u201A\u201B'), '\u2018\u2018a\u201A\u201A\u201B\u201B')
  assert.equal(psSingleQuote('トレイを終了'), 'トレイを終了')
  assert.equal(POWERSHELL_SCRIPT_BOM, '\ufeff')
})

const translated: TrayText = {
  ...englishTrayText('PrintStream'),
  quit: 'Quitter l\u2019icône',
  status: 'État : {status}',
  starting: '起動しています…'
}

test('the Windows tray uses the host text, quoted so translations cannot break the script', () => {
  const script = generateWindowsTrayScript({
    iconPath: 'C:\\icon.ico', statusFile: 'C:\\status.json', logsDir: 'C:\\logs', appName: 'PrintStream', exePath: 'C:\\ps.exe', text: translated
  })
  assert.ok(script.includes("$menu.Items.Add('Quitter l\u2019\u2019icône')"))
  assert.ok(script.includes("$menu.Items.Add('起動しています…')"))
  assert.ok(script.includes("('État : {status}').Replace('{status}', $lifecycleText)"))
  assert.ok(!script.includes("'Quit tray'"))
})

test('the Windows tray falls back to English when the host passes no text', () => {
  const script = generateWindowsTrayScript({ iconPath: 'i', statusFile: 's', logsDir: 'l', appName: 'PrintStream Bridge', exePath: 'e' })
  assert.ok(script.includes("$menu.Items.Add('Uninstall PrintStream Bridge')"))
  assert.ok(script.includes("('Status: {status}').Replace('{status}', $lifecycleText)"))
})

const linuxOnly = { skip: process.platform === 'win32' ? 'Runs the generated script with the Linux Python' : false }

test('the Linux tray carries the host text as a Python table that keeps non-ASCII and quotes', linuxOnly, () => {
  const source = generateLinuxTrayScript({
    iconPath: '/i.png', appName: 'PrintStream', statusFile: '/s.json', serviceId: 'printstream', exePath: '/e',
    text: { ...translated, removeDetail: '"Tout supprimer" efface aussi {unit}' }
  })
  const extract = String.raw`
import ast, json, sys
tree = ast.parse(sys.stdin.read())
node = next(n for n in tree.body if isinstance(n, ast.Assign) and any(getattr(t, 'id', '') == 'TEXT' for t in n.targets))
namespace = {}
exec(compile(ast.Module(body=[node], type_ignores=[]), '<text>', 'exec'), namespace)
sys.stdout.write(json.dumps(namespace['TEXT'], ensure_ascii=True))
`
  const child = spawnSync('python3', ['-c', extract], { input: source, encoding: 'utf8', timeout: 5000 })
  assert.equal(child.status, 0, child.stderr)
  const table = JSON.parse(child.stdout) as TrayText
  assert.equal(table.quit, 'Quitter l\u2019icône')
  assert.equal(table.starting, '起動しています…')
  assert.equal(table.removeDetail, '"Tout supprimer" efface aussi {unit}')
})

test('the Linux tray falls back to English when the host passes no text', () => {
  const source = generateLinuxTrayScript({ iconPath: '/i.png', appName: 'PrintStream', statusFile: '/s.json', serviceId: 'printstream', exePath: '/e' })
  assert.ok(source.includes('"quit":"Quit tray"'))
  assert.ok(source.includes('# -*- coding: utf-8 -*-'))
})

test('the setup window uses the host text and keeps English as its fallback', () => {
  const base = {
    progressFile: 'p', logoPath: 'l', iconPath: 'i', readyFile: 'r', appUserModelId: 'a', appName: 'PrintStream',
    title: 'Configuration de PrintStream', showOpen: true, openLabel: 'Ouvrir', showCopy: true, copyLabel: 'Copier'
  }
  const french = generateSetupGuiScript({ ...base, text: { ...ENGLISH_SETUP_GUI_TEXT, close: 'Fermer', copied: 'C\u2019est copié' } })
  assert.ok(french.includes("$close.Text = 'Fermer'"))
  assert.ok(french.includes("$copy.Text = 'C\u2019\u2019est copié'"))
  const english = generateSetupGuiScript(base)
  assert.ok(english.includes("$close.Text = 'Close'"))
  assert.ok(english.includes("$logsBtn.Text = 'View logs'"))
})

test('the uninstall question has an English fallback with the app name', () => {
  assert.deepEqual(englishUninstallPromptText('PrintStream'), {
    title: 'Uninstall PrintStream',
    question: 'Remove PrintStream from this computer?',
    detail: 'Keep your data, or also delete everything (including your library files)? Deleting cannot be undone.',
    keepData: 'Keep data',
    deleteAll: 'Delete all data',
    cancel: 'Cancel'
  })
})

test('both trays read the status file as UTF-8, so a translated status line never garbles', () => {
  const windows = generateWindowsTrayScript({ iconPath: 'i', statusFile: 's', logsDir: 'l', appName: 'PrintStream', exePath: 'e' })
  assert.ok(windows.includes('Get-Content -LiteralPath $statusFile -Raw -Encoding UTF8'))
  const linux = generateLinuxTrayScript({ iconPath: '/i.png', appName: 'PrintStream', statusFile: '/s.json', serviceId: 'printstream', exePath: '/e' })
  assert.ok(linux.includes('open(STATUS_FILE, encoding="utf-8")'))
})

test('the trays show the lifecycle in their own language and restart when the recorded language changes', () => {
  const text = { ...englishTrayText('PrintStream Bridge'), lifecycle: { connected: 'Connecté à l’espace de travail' } }
  const windows = generateWindowsTrayScript({ iconPath: 'i', statusFile: 's', logsDir: 'l', appName: 'PrintStream Bridge', exePath: 'e', text, localeSource: 'fr-FR' })
  assert.ok(windows.includes("$lifecycleLabels = @{ 'connected' = 'Connecté à l’’espace de travail' }"))
  assert.ok(windows.includes("$trayLocaleSource = 'fr-FR'"))
  assert.ok(windows.includes(`if ($script:relaunch) { exit ${TRAY_RELAUNCH_EXIT_CODE} }`))
  // Without a locale source the tray never relaunches.
  assert.ok(generateWindowsTrayScript({ iconPath: 'i', statusFile: 's', logsDir: 'l', appName: 'A', exePath: 'e' }).includes('$trayLocaleSource = $null'))

  const linux = generateLinuxTrayScript({ iconPath: '/i.png', appName: 'PrintStream Bridge', statusFile: '/s.json', serviceId: 'bridge', exePath: '/e', text, localeSource: '' })
  assert.ok(linux.includes('LOCALE_SOURCE = ""'))
  assert.ok(linux.includes('TEXT.get("lifecycle", {}).get(status.get("lifecycle", ""))'))
  assert.ok(linux.includes(`sys.exit(${TRAY_RELAUNCH_EXIT_CODE})`))
})

test('launcher descriptions are escaped as .desktop values', async () => {
  const { desktopEntryValue } = await import('./tray/launcher.js')
  assert.equal(desktopEntryValue('Ouvrir PrintStream'), 'Ouvrir PrintStream')
  assert.equal(desktopEntryValue('Zeile\nzwei C:\\pfad\tx'), 'Zeile\\nzwei C:\\\\pfad\\tx')
})
