/**
 * Spawns and supervises the per-desktop tray provider. The providers are
 * self-contained scripts that read the app's world-readable status file (which
 * works without elevation, unlike the SYSTEM-owned control socket). This runner
 * only materializes the script + icon and waits for the child; the caller passes
 * the app identity and the resolved (privileged) status-file path.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { StandaloneAppIdentity } from '../paths.js'
import { acquireSingleInstanceLock } from '../single-instance.js'
import { writeTrayIconFiles } from './icons.js'
import { generateWindowsTrayScript } from './windows-tray.js'
import { generateLinuxTrayScript } from './linux-tray.js'
import { TRAY_RELAUNCH_EXIT_CODE, type TrayText } from './tray-text.js'
import { POWERSHELL_SCRIPT_BOM } from '../powershell-quote.js'

const TRAY_UNSUPPORTED_EXIT_CODE = 3

export interface TrayRunResult {
  /** True when the platform/desktop cannot show a tray icon. */
  unsupported: boolean
  exitCode: number
}

export interface RunTrayInput {
  identity: StandaloneAppIdentity
  /**
   * World-readable status file the provider polls. The tray runs as the desktop
   * user while the service that writes the file runs privileged, so the caller
   * resolves it at the service's (privileged) location.
   *
   * Keys the providers read, all optional: `pid`, `lifecycle`, `lifecycleLabel`
   * (human wording for `lifecycle`, since an embedded PowerShell/Python script
   * cannot import the app's own copy of that mapping; falls back to the raw
   * token), `build.buildRevision` / `build.releaseFingerprint`, `connectCode`,
   * `connectUrl`, `workspaceUrl`, `appUrl`, `updateAvailable`.
   */
  statusFile: string
  /**
   * Windows service file logs, opened by the tray's "View logs" item. Linux
   * reads the system journal using identity.appId as the installed service id.
   * Both targets are fixed at launch so logs remain reachable after a stop.
   */
  logsDir: string
  /**
   * The menu's wording, already rendered in the language the host shows. Optional so a caller
   * without catalogs gets English (`englishTrayText`).
   */
  text?: TrayText
  /**
   * Builds the menu's wording at each start, in place of `text`: the host reads the language the
   * status file now records and returns the text with that `locale` value ('' for none). The
   * provider restarts itself (exit {@link TRAY_RELAUNCH_EXIT_CODE}) when the file later records a
   * different one, and the runner calls this again, so a language change reaches the open tray.
   */
  prepareText?: () => Promise<{ text: TrayText; localeSource: string }>
}

/**
 * A relaunch storm (a status file flipping between languages) stops the tray: more than this many
 * language relaunches within {@link LANGUAGE_RELAUNCH_WINDOW_MS}. A tray left open for months can
 * still follow any number of ordinary language changes, which are minutes or days apart. Each
 * service restart can cost two (the status file records no workspace language until the welcome
 * brings it back), so the limit leaves room for a few restarts in a row; a real storm, a flip at
 * every 5-second poll, reaches it within a minute.
 */
const MAX_LANGUAGE_RELAUNCHES = 10
const LANGUAGE_RELAUNCH_WINDOW_MS = 10 * 60_000

/**
 * A sliding-window limit on relaunches.
 *
 * @param limit how many relaunches the window allows
 * @param windowMs the window's length, in milliseconds
 * @param now the clock, in epoch milliseconds; injectable for tests
 * @returns a function to call at each relaunch: true (and the relaunch is counted) while fewer than
 *   `limit` relaunches happened in the last `windowMs`, false once the storm limit is reached
 */
export function createRelaunchLimiter(limit: number, windowMs: number, now: () => number = Date.now): () => boolean {
  const recent: number[] = []
  return () => {
    const at = now()
    // Forget relaunches that have left the window.
    while (recent.length > 0 && at - (recent[0] as number) >= windowMs) recent.shift()
    if (recent.length >= limit) return false
    recent.push(at)
    return true
  }
}

export async function runTray(input: RunTrayInput): Promise<TrayRunResult> {
  // Single-instance guard: the tray can be launched several ways (guided setup,
  // login autostart, the Start Menu shortcut, or a reinstall while a prior one
  // is still running). Without this each spawns its own notification-area icon.
  // The lock lives in the per-user temp dir, so there is one tray per desktop
  // session; it is released when this process exits (i.e. when the tray quits).
  const lockPath = path.join(tmpdir(), `${input.identity.appId}-tray.lock`)
  if (!acquireSingleInstanceLock(lockPath)) {
    return { unsupported: false, exitCode: 0 }
  }

  const workDir = await mkdtemp(path.join(tmpdir(), `${input.identity.appId}-tray-`))
  const allowLanguageRelaunch = createRelaunchLimiter(MAX_LANGUAGE_RELAUNCHES, LANGUAGE_RELAUNCH_WINDOW_MS)
  try {
    for (;;) {
      const prepared = input.prepareText ? await input.prepareText() : null
      const command = await prepareTrayCommand(workDir, input, prepared)
      if (!command) {
        return { unsupported: true, exitCode: TRAY_UNSUPPORTED_EXIT_CODE }
      }

      const exitCode = await new Promise<number>((resolve, reject) => {
        // windowsHide keeps the provider's console (PowerShell/wscript) from
        // allocating a visible window when the tray is launched from a session
        // with no console of its own, otherwise an empty window lingers.
        const child = spawn(command.executable, command.args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true })
        child.on('error', reject)
        child.on('exit', (code) => resolve(code ?? 0))
      })
      // The provider exited to pick up a new language: build the menu again in it.
      if (exitCode === TRAY_RELAUNCH_EXIT_CODE && prepared && allowLanguageRelaunch()) continue
      return { unsupported: exitCode === TRAY_UNSUPPORTED_EXIT_CODE, exitCode }
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function prepareTrayCommand(
  workDir: string,
  input: RunTrayInput,
  prepared: { text: TrayText; localeSource: string } | null
): Promise<{ executable: string; args: string[] } | null> {
  const text = prepared?.text ?? input.text
  const localeOptions = prepared ? { localeSource: prepared.localeSource } : {}
  const appName = input.identity.displayName
  const statusFile = input.statusFile
  const logsDir = input.logsDir
  // The trays launch the installed exe for the elevated "Update" item (and, on
  // Windows, Uninstall + self-exit once the install dir is gone).
  const exePath = process.execPath

  if (process.platform === 'win32') {
    const icons = await writeTrayIconFiles(workDir)
    const scriptPath = path.join(workDir, 'tray.ps1')
    // The BOM makes Windows PowerShell 5.1 read the script as UTF-8, so translated menu text (and
    // any non-ASCII path) is not decoded in the ANSI code page.
    const script = generateWindowsTrayScript({ iconPath: icons.icoPath, statusFile, logsDir, appName, exePath, ...(text ? { text } : {}), ...localeOptions })
    await writeFile(scriptPath, `${POWERSHELL_SCRIPT_BOM}${script}`, 'utf8')
    return {
      executable: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath]
    }
  }

  if (process.platform === 'linux') {
    if (spawnSync('python3', ['--version'], { stdio: 'ignore' }).status !== 0) {
      return null
    }
    const icons = await writeTrayIconFiles(workDir)
    const scriptPath = path.join(workDir, 'tray.py')
    await writeFile(scriptPath, generateLinuxTrayScript({ iconPath: icons.pngPath, appName, statusFile, serviceId: input.identity.appId, exePath, ...(text ? { text } : {}), ...localeOptions }), 'utf8')
    return { executable: 'python3', args: [scriptPath] }
  }

  return null
}
