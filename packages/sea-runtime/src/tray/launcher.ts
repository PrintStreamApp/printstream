/**
 * OS launcher entries, a Start Menu shortcut (Windows) or an application-menu
 * `.desktop` entry (Linux), each running one `<exe> <verb>` in the user's
 * session. Installed by `installTrayLauncher` and removed by
 * `uninstallTrayLauncher`. Parameterized by the app identity.
 *
 * An app may register SEVERAL entries, and the reason is what users expect from
 * an application menu: clicking the app's own name must open the app. The
 * self-hosted server installs a "PrintStream" entry that opens the web UI plus a
 * "PrintStream Tray" entry that brings the tray icon back: before that, the
 * only entry showed a tray icon, and a user who clicked "PrintStream" got what
 * looked like nothing happening.
 *
 * The bridge has no UI of its own and keeps the single tray entry, which is why
 * `entries` is optional rather than required.
 */
import { withWindowsInstallOperation } from '../windows-install-operation.js'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { StandaloneAppIdentity } from '../paths.js'
import { runCommand } from '../service/exec.js'
import { trayIconIcoBuffer, trayIconPngBuffer } from './icons.js'
import { windowsVbsCommandLiteral, windowsWscriptPath } from '../windows-hidden-launch.js'
import { psSingleQuote } from '../powershell-quote.js'

export { windowsWscriptPath } from '../windows-hidden-launch.js'

/** One application-menu entry. */
export interface TrayLauncherEntry {
  /**
   * Menu label, and the shortcut/desktop file's name. Defaults to the app's
   * display name, so the app's plain name is whichever entry omits this.
   */
  label?: string
  /** Menu tooltip / `Comment=`. */
  description: string
  /** Argv appended to the executable, e.g. `['tray', 'run']`. */
  args: string[]
  /**
   * Basename of the hidden-launch VBScript for this entry (Windows). Distinct
   * per argv, since each entry needs its own script.
   */
  vbsName: string
}

function defaultEntries(identity: StandaloneAppIdentity): TrayLauncherEntry[] {
  return [{
    description: `Show the ${identity.displayName} tray icon`,
    args: ['tray', 'run'],
    vbsName: TRAY_VBS_NAME
  }]
}

/** Creates the per-OS launcher entries. Best-effort. */
export function installTrayLauncher(
  identity: StandaloneAppIdentity,
  exePath: string,
  entries: TrayLauncherEntry[] = defaultEntries(identity)
): void {
  try {
    if (process.platform === 'win32') installWindowsLauncher(identity, exePath, entries)
    else if (process.platform === 'linux') installLinuxLauncher(identity, exePath, entries)
  } catch {
    // Launcher discoverability is polish; never fail an install over it.
  }
}

/** Removes the launcher entries created by installTrayLauncher. Best-effort. */
export function uninstallTrayLauncher(
  identity: StandaloneAppIdentity,
  entries: TrayLauncherEntry[] = defaultEntries(identity)
): void {
  for (const entry of entries) {
    try {
      if (process.platform === 'win32') {
        rmSync(windowsShortcutPath(identity, entry), { force: true })
      } else if (process.platform === 'linux') {
        rmSync(linuxDesktopPath(identity, entry), { force: true })
      }
    } catch {
      // Best-effort, and per entry: one failure must not strand the others.
    }
  }
}

function entryLabel(identity: StandaloneAppIdentity, entry: TrayLauncherEntry): string {
  return entry.label ?? identity.displayName
}

function windowsShortcutPath(identity: StandaloneAppIdentity, entry: TrayLauncherEntry): string {
  const programData = process.env.ProgramData ?? 'C:\\ProgramData'
  return path.win32.join(
    programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${entryLabel(identity, entry)}.lnk`
  )
}

/** The tray entry's script name; the login autostart points at this same file. */
const TRAY_VBS_NAME = 'tray-launch.vbs'

/**
 * Writes the hidden-launch VBScript for `<exe> tray run` and returns its path.
 * Shared by the tray's Start Menu shortcut and the login autostart.
 */
export function ensureWindowsTrayVbs(exePath: string): string {
  return ensureWindowsLaunchVbs(exePath, ['tray', 'run'], TRAY_VBS_NAME)
}

/**
 * Writes a hidden-launch VBScript (in the install dir) and returns its path.
 * `wscript` has no console of its own, and `Run(.., 0, False)` starts the
 * console-subsystem app hidden, so launching from the Start Menu never flashes
 * a blank window that, if the user closed it, would take the launched process
 * down with it.
 *
 * One script per argv: `vbsName` must differ between entries, or the last
 * install wins and both shortcuts run the same verb.
 */
export function ensureWindowsLaunchVbs(exePath: string, args: string[], vbsName: string): string {
  const vbsPath = path.win32.join(path.win32.dirname(exePath), vbsName)
  const commandLine = windowsVbsCommandLiteral(exePath, args)
  const contents = `CreateObject("WScript.Shell").Run ${commandLine}, 0, False\r\n`

  // Idempotent, and that is the point rather than an optimisation. Setup reaches
  // here from three places (Start Menu shortcut, login autostart, and the tray
  // launch itself), and one of them runs `wscript` against this very file. A
  // rewrite landing while wscript opens the script fails it with
  // ERROR_SHARING_VIOLATION (0x80070020), which the user sees as a Windows
  // Script Host dialog thrown over the installer. Not writing when nothing
  // changed removes the race for every call after the first.
  try {
    if (readFileSync(vbsPath, 'utf8') === contents) return vbsPath
  } catch {
    // Missing or unreadable: fall through and write it.
  }

  // Write to a temp name and rename into place, so the path wscript opens is
  // never the path being written. `renameSync` is MoveFileEx with
  // replace-existing: a reader sees the old file or the new one, never a
  // half-written one.
  return withWindowsInstallOperation(exePath, () => {
    const tempPath = `${vbsPath}.${process.pid}.tmp`
    writeFileSync(tempPath, contents)
    try {
      renameSync(tempPath, vbsPath)
    } catch (error) {
      rmSync(tempPath, { force: true })
      throw error
    }
    return vbsPath
  })
}

function installWindowsLauncher(
  identity: StandaloneAppIdentity, exePath: string, entries: TrayLauncherEntry[]
): void {
  return withWindowsInstallOperation(exePath, () => {
    const iconPath = path.win32.join(path.win32.dirname(exePath), 'app.ico')
    writeFileSync(iconPath, trayIconIcoBuffer())
    for (const entry of entries) {
      const vbsPath = ensureWindowsLaunchVbs(exePath, entry.args, entry.vbsName)
      const linkPath = windowsShortcutPath(identity, entry)
      ensureWindowsShortcut({
        linkPath,
        script: buildShortcutScript(linkPath, windowsWscriptPath(), vbsPath, iconPath, entry.description),
        stampPath: `${vbsPath}.shortcut`
      })
    }
  })
}

/**
 * Creates or updates one Start Menu shortcut, only when it would change. The bridge service calls
 * the installer on every start, and the shortcut's description is in the host's language, so
 * without this every start would rewrite the shortcut (a PowerShell run and a Start Menu change)
 * even though nothing about it changed.
 *
 * The generated script is the whole of what the shortcut says (link, target, arguments, icon and
 * description), so a stamp holding the last script that ran is compared, and the shortcut is
 * rewritten when the script differs (a new language, an upgrade that moved a path) or the link is
 * gone (the user deleted it).
 *
 * @param options.linkPath the `.lnk` file the script saves
 * @param options.script the PowerShell from {@link buildShortcutScript}
 * @param options.stampPath where the last successful script is kept, in the install directory
 * @param options.runScript runs the script and says whether it succeeded; PowerShell by default,
 *   injectable for tests
 * @returns whether the shortcut was (re)written
 */
export function ensureWindowsShortcut(options: {
  linkPath: string
  script: string
  stampPath: string
  runScript?: (script: string) => boolean
}): boolean {
  const runScript = options.runScript
    ?? ((script: string) => runCommand('powershell', ['-NoProfile', '-Command', script], { allowFailure: true }) !== null)
  if (existsSync(options.linkPath) && readTextOrNull(options.stampPath) === options.script) return false

  // Recorded only after a successful save, so a failed run is retried on the next start.
  if (runScript(options.script)) {
    try {
      writeFileSync(options.stampPath, options.script)
    } catch {
      // Without the stamp the next start rewrites the shortcut once more; nothing breaks.
    }
  }
  return true
}

/** A file's text, or null when it is missing or unreadable. */
function readTextOrNull(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** Exported so CI can parse it: this is PowerShell that nothing else checks. */
export function buildShortcutScript(
  link: string, wscript: string, vbsPath: string, iconPath: string, description: string
): string {
  return [
    '$ws = New-Object -ComObject WScript.Shell',
    `$sc = $ws.CreateShortcut('${psQuote(link)}')`,
    `$sc.TargetPath = '${psQuote(wscript)}'`,
    `$sc.Arguments = '//nologo //B "${psQuote(vbsPath)}"'`,
    `$sc.IconLocation = '${psQuote(iconPath)},0'`,
    `$sc.Description = '${psQuote(description)}'`,
    '$sc.Save()'
  ].join('; ')
}

function linuxDesktopPath(identity: StandaloneAppIdentity, entry: TrayLauncherEntry): string {
  // The app's own name keeps the bare appId, so an upgrade replaces the file
  // that is already there rather than leaving a stale duplicate beside it.
  const suffix = entry.label ? `-${entry.args.join('-')}` : ''
  return `/usr/share/applications/${identity.appId}${suffix}.desktop`
}

/**
 * A `.desktop` file string value with the escapes the Desktop Entry spec defines (`\\`, `\n`,
 * `\t`, `\r`), so translated text with a line break or a backslash cannot end the line or
 * change the meaning of what follows.
 */
export function desktopEntryValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
    .replace(/\r/g, '\\r')
}

function installLinuxLauncher(
  identity: StandaloneAppIdentity, exePath: string, entries: TrayLauncherEntry[]
): void {
  const iconPath = path.posix.join(path.posix.dirname(exePath), 'app.png')
  writeFileSync(iconPath, trayIconPngBuffer(), { mode: 0o644 })
  mkdirSync('/usr/share/applications', { recursive: true })
  for (const entry of entries) {
    const desktopEntry = [
      '[Desktop Entry]',
      'Type=Application',
      `Name=${desktopEntryValue(entryLabel(identity, entry))}`,
      `Comment=${desktopEntryValue(entry.description)}`,
      `Exec=${exePath} ${entry.args.join(' ')}`,
      `Icon=${iconPath}`,
      'Terminal=false',
      'Categories=Utility;',
      ''
    ].join('\n')
    writeFileSync(linuxDesktopPath(identity, entry), desktopEntry, { mode: 0o644 })
  }
}

/** Shortcut descriptions are host text in the shown language; see {@link psSingleQuote}. */
const psQuote = psSingleQuote
