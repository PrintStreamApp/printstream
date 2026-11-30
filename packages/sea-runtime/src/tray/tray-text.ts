/**
 * The tray's wording, passed in by the host already in the language it shows. This package holds
 * no catalogs (the hosts render their own text with `@printstream/shared`), so the providers take
 * plain strings and the English below is only the fallback for a caller that passes none.
 *
 * Fields that contain a value are templates: the provider substitutes the placeholder in braces at
 * run time, because the value (the lifecycle label, the build, the connect code, the service unit)
 * only exists inside the running tray script. A translation keeps the placeholder and may move it.
 */
export interface TrayText {
  /** "Open PrintStream": the item that opens the app's URL. */
  open: string
  /** The status line before the first status read. */
  starting: string
  openConnectPage: string
  openWorkspace: string
  copyConnectCode: string
  startService: string
  stopService: string
  restartService: string
  /** "Update PrintStream". */
  update: string
  /** The balloon shown when an update starts and needs administrator approval (Windows). */
  updating: string
  viewLogs: string
  /** "Uninstall PrintStream". */
  uninstall: string
  quit: string
  /** The status line while the service is not running. */
  notRunning: string
  /** The icon's tooltip while the service is not running. */
  notRunningTooltip: string
  /** The status line; `{status}` is the lifecycle label. */
  status: string
  /** The build line; `{version}` is the short build id. */
  version: string
  /** The connect code line; `{code}` is the code. */
  connectCode: string
  /** The icon's tooltip; `{status}` is the lifecycle label. */
  tooltip: string
  /** Linux remove dialog: its title. */
  removeTitle: string
  /** Linux remove dialog: what "Delete everything" does. */
  removeDetail: string
  cancel: string
  keepData: string
  deleteEverything: string
  /** Linux logs window title. */
  logsTitle: string
  close: string
  /** Linux logs window while it loads; `{unit}` is the systemd unit. */
  journalReading: string
  /** Linux logs guidance appended to failures; `{unit}` is the systemd unit. */
  journalGuidance: string
  journalMissing: string
  journalTimeout: string
  /** `{error}` is the operating system's error text. */
  journalError: string
  journalFailed: string
  /** `{unit}` is the systemd unit. */
  journalEmpty: string
  journalWarning: string
  /**
   * The wording of each lifecycle token the status file can report (`starting`, `connected`, …),
   * in the tray's own language, so the status line matches the menu. Optional: a token without an
   * entry falls back to the status file's `lifecycleLabel`, then to the raw token.
   */
  lifecycle?: Record<string, string>
}

/**
 * The exit code a tray provider uses to ask the runner to start it again, because the language the
 * service records changed since its menu was built.
 */
export const TRAY_RELAUNCH_EXIT_CODE = 4

/** The tray's English wording, for a host that passes no translated text. */
export function englishTrayText(appName: string): TrayText {
  return {
    open: `Open ${appName}`,
    starting: 'Starting…',
    openConnectPage: 'Open connect page',
    openWorkspace: 'Open workspace',
    copyConnectCode: 'Copy connect code',
    startService: 'Start service',
    stopService: 'Stop service',
    restartService: 'Restart service',
    update: `Update ${appName}`,
    updating: `Updating ${appName}: approve the administrator prompt.`,
    viewLogs: 'View logs',
    uninstall: `Uninstall ${appName}`,
    quit: 'Quit tray',
    notRunning: `${appName} not running`,
    notRunningTooltip: `${appName} - not running`,
    status: 'Status: {status}',
    version: 'Version: {version}',
    connectCode: 'Connect code: {code}',
    tooltip: `${appName} - {status}`,
    removeTitle: `Remove ${appName}?`,
    removeDetail: '"Delete everything" also deletes all data, including your library files (cannot be undone).',
    cancel: 'Cancel',
    keepData: 'Keep data',
    deleteEverything: 'Delete everything',
    logsTitle: `${appName} logs (latest 500 entries)`,
    close: 'Close',
    journalReading: 'Reading system journal for {unit}…',
    journalGuidance: 'System journal access may require an administrator. Ask an administrator to read the journal for {unit}.',
    journalMissing: 'Cannot view logs: journalctl is not installed or is not on PATH.',
    journalTimeout: 'Reading the system journal timed out. Try View logs again.',
    journalError: 'Cannot read the system journal: {error}',
    journalFailed: 'Cannot read the system journal.',
    journalEmpty: 'No journal entries are available for {unit}.',
    journalWarning: 'Journal warning (entries may be incomplete):'
  }
}
