/**
 * Server backup coordinator: schedule, status, and single-flight runs.
 *
 * Owns the live `ServerBackupStatus` the routes and settings UI read. The
 * snapshot mechanics live in `server-backup-store.ts`; the staged restore in
 * `server-backup-restore.ts`; the web counterpart is the Backups settings
 * section (self-hosted Settings and, on cloud, Platform settings). Registered
 * from `index.ts` alongside the other interval sweeps (library cleanup et al.)
 * on every deployment: cloud installs schedule backups too, managed from the
 * platform workspace.
 *
 * Contract for callers:
 *   - `startServerBackup` only STARTS a run and returns the status snapshot
 *     (a full dump can take minutes); the UI polls the list endpoint while
 *     `running` is true.
 *   - A failed backup never wedges the app: it lands in `lastError`, logs, and,
 *     for SCHEDULED runs: emits the `server-backup-failed` platform
 *     notification so an install is not silently unprotected. Manual runs
 *     surface their failure to the user who clicked, so they do not notify.
 *   - The scheduler is a due-check (every 15 min against `lastBackupAt`), not
 *     a naive interval, so a restart never re-runs a backup taken an hour ago.
 */
import type { ServerBackupStatus } from '@printstream/shared'
import { env } from './env.js'
import { deploymentKind, isSelfHostedDeployment, type DeploymentKind } from './deployment-mode.js'
import { emitPlatformNotification } from './platform-notification-events.js'
import { rootPrisma } from './prisma.js'
import {
  BACKUPS_DIR_UNSET_REASON,
  createServerBackup,
  pruneServerBackups,
  readSnapshotManifests,
  serverBackupsDir,
  serverBackupMaxAgeDays,
  serverBackupUsage
} from './server-backup-store.js'
import { expireLooseBackups } from './server-backup-expiry.js'
import { readPendingRestoreMarker } from './server-backup-restore.js'
import { resolvePgTools } from './server-backup-tools.js'

const SCHEDULE_CHECK_INTERVAL_MS = 15 * 60_000
/** Delay before the first due-check, letting boot-time work settle. */
const INITIAL_SCHEDULE_DELAY_MS = 5 * 60_000

interface ManagerState {
  running: boolean
  lastBackupAt: string | null
  lastError: string | null
}

const state: ManagerState = { running: false, lastBackupAt: null, lastError: null }

let scheduleTimer: ReturnType<typeof setInterval> | null = null
let initialTimer: ReturnType<typeof setTimeout> | null = null
let activeRun: Promise<void> | null = null
let warnedUnavailable = false

/**
 * Why a hosted server cannot enforce the cloud's 30-day backup limit, or null when it can.
 *
 * With `BACKUPS_DIR` unset every retention pass returns before it looks at anything, so old dumps
 * would be kept forever without a word. Self-hosted installs may leave it unset (backups are then
 * off, and no limit applies), and so may a development server running the full private tree.
 *
 * A pure function of its inputs so every deployment can be exercised in one process, like
 * `resolveDeploymentKind`.
 */
export function missingCloudRetentionReason(input: {
  kind: DeploymentKind
  nodeEnv: string
  backupsDir: string | null
}): string | null {
  if (input.kind !== 'cloud' || input.nodeEnv !== 'production') return null
  if (input.backupsDir) return null
  return 'BACKUPS_DIR is not set, so cloud retention cannot run: backups and database dumps older than 30 days are NOT being deleted. Set it to the mounted backups folder and restart.'
}

/**
 * Seeds `lastBackupAt` from snapshots already on disk and starts the
 * due-check timers. Cloud retention runs even when scheduled backups are disabled; a hosted
 * server where it cannot run says so here, once per start rather than on every due-check.
 */
export function startServerBackups(): void {
  if (scheduleTimer || initialTimer) return
  const retentionProblem = missingCloudRetentionReason({
    kind: deploymentKind(),
    nodeEnv: env.NODE_ENV,
    backupsDir: serverBackupsDir()
  })
  if (retentionProblem) console.error(`[server-backup] ${retentionProblem}`)
  void seedLastBackupAt()
  if (env.BACKUP_INTERVAL_HOURS <= 0 && isSelfHostedDeployment()) return
  initialTimer = setTimeout(() => { void runIfDue() }, INITIAL_SCHEDULE_DELAY_MS)
  initialTimer.unref?.()
  scheduleTimer = setInterval(() => { void runIfDue() }, SCHEDULE_CHECK_INTERVAL_MS)
  scheduleTimer.unref?.()
}

export function stopServerBackups(): void {
  if (scheduleTimer) {
    clearInterval(scheduleTimer)
    scheduleTimer = null
  }
  if (initialTimer) {
    clearTimeout(initialTimer)
    initialTimer = null
  }
}

export async function getServerBackupStatus(): Promise<ServerBackupStatus> {
  const tools = await resolvePgTools()
  const usage = await serverBackupUsage()
  const restorePending = (await readPendingRestoreMarker()) !== null
  const directory = serverBackupsDir()
  return {
    available: tools.available && directory !== null,
    unavailableReason: directory === null
      ? BACKUPS_DIR_UNSET_REASON
      : tools.available
        ? null
        : tools.unavailableReason,
    directory,
    intervalHours: env.BACKUP_INTERVAL_HOURS,
    maxAgeDays: serverBackupMaxAgeDays(),
    running: state.running,
    snapshotCount: usage.snapshotCount,
    totalBytes: usage.totalBytes,
    freeBytes: usage.freeBytes,
    lastBackupAt: state.lastBackupAt,
    nextDueAt: nextDueAt(),
    lastError: state.lastError,
    restorePending
  }
}

/** Starts a backup unless one is running; returns the live status either way. */
export async function startServerBackup(trigger: 'scheduled' | 'manual'): Promise<ServerBackupStatus> {
  if (state.running) return await getServerBackupStatus()
  const backupsDir = serverBackupsDir()
  if (!backupsDir) throw new Error(BACKUPS_DIR_UNSET_REASON)
  const tools = await resolvePgTools()
  if (!tools.available) throw new Error(tools.unavailableReason)
  state.running = true
  state.lastError = null
  console.log(`[server-backup] ${trigger} backup started into ${backupsDir}`)
  activeRun = (async () => {
    try {
      const { snapshot, prunedCount } = await createServerBackup(trigger)
      state.lastBackupAt = snapshot.createdAt
      console.log(
        `[server-backup] backup complete: ${snapshot.dataFileCount} files + ${snapshot.dbDumpBytes} byte dump` +
        `${prunedCount > 0 ? `, ${prunedCount} old snapshot(s) pruned` : ''}`
      )
    } catch (error) {
      state.lastError = (error as Error).message || 'Backup failed.'
      console.error(`[server-backup] backup failed: ${state.lastError}`)
      if (trigger === 'scheduled') {
        const destination = await resolveBackupFailureNotificationDestination()
        await emitPlatformNotification(
          'server-backup-failed',
          { reason: state.lastError },
          { level: 'error', ...destination }
        )
      }
    } finally {
      state.running = false
      activeRun = null
    }
  })()
  return await getServerBackupStatus()
}

/**
 * Route install-wide backup failures through a scope native apps actually
 * enroll in. Cloud has a platform scope; self-hosted installs deliberately do
 * not, so their notification belongs to the first live workspace and opens
 * that workspace's Backups section.
 */
async function resolveBackupFailureNotificationDestination(): Promise<{
  workspaceId?: string
  url: string
}> {
  if (!isSelfHostedDeployment()) {
    return { url: '/platform/settings/backups' }
  }

  let workspace: { id: string; slug: string } | null = null
  try {
    workspace = await rootPrisma.workspace.findFirst({
      where: { deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true, slug: true }
    })
  } catch (error) {
    // A database outage may be the reason the backup failed. Notification routing is
    // best-effort and must not replace the original backup error or leave the run stuck.
    console.warn(
      `[server-backup] could not resolve a workspace for the failure notification: ${(error as Error).message}`
    )
  }
  if (!workspace) {
    return { url: '/workspaces' }
  }

  return {
    workspaceId: workspace.id,
    url: `/workspaces/${encodeURIComponent(workspace.slug)}/settings/backups`
  }
}

/** Test hook: resolves once the in-flight run (if any) has finished. */
export async function waitForServerBackupIdle(): Promise<void> {
  while (activeRun) {
    await activeRun
  }
}

async function seedLastBackupAt(): Promise<void> {
  const backupsDir = serverBackupsDir()
  if (!backupsDir) return
  try {
    const manifests = await readSnapshotManifests(backupsDir)
    state.lastBackupAt = manifests[0]?.manifest.createdAt ?? null
  } catch (error) {
    console.warn(`[server-backup] could not read existing backups: ${(error as Error).message}`)
  }
}

function nextDueAt(): string | null {
  if (env.BACKUP_INTERVAL_HOURS <= 0) return null
  const nowMs = Date.now()
  if (!state.lastBackupAt) return new Date(nowMs).toISOString()
  const dueMs = Date.parse(state.lastBackupAt) + env.BACKUP_INTERVAL_HOURS * 3_600_000
  return new Date(Math.max(dueMs, nowMs)).toISOString()
}

async function runIfDue(): Promise<void> {
  if (state.running || !serverBackupsDir()) return
  if (!isSelfHostedDeployment()) {
    try {
      // A pending restore owns its source snapshot until restart applies it.
      if (await readPendingRestoreMarker()) {
        console.warn('[server-backup] Pending restore is blocking cloud retention; complete the restore promptly.')
        return
      }
      const maxAgeDays = serverBackupMaxAgeDays()
      const count = await pruneServerBackups(serverBackupsDir()!, Date.now(), maxAgeDays, false)
      if (count > 0) console.log(`[server-backup] cloud retention removed ${count} expired snapshots`)
      // Deploy and migration-repair dumps share the folder and the 30-day promise, and would
      // otherwise wait for the next deploy (or forever) to be deleted.
      if (maxAgeDays !== null) {
        const looseCount = await expireLooseBackups(serverBackupsDir()!, Date.now(), maxAgeDays)
        if (looseCount > 0) console.log(`[server-backup] cloud retention removed ${looseCount} expired dumps or unreadable snapshots`)
      }
    } catch (error) {
      console.error(`[server-backup] cloud retention failed: ${(error as Error).message}`)
    }
  }
  if (env.BACKUP_INTERVAL_HOURS <= 0) return
  const dueMs = state.lastBackupAt
    ? Date.parse(state.lastBackupAt) + env.BACKUP_INTERVAL_HOURS * 3_600_000
    : 0
  if (Date.now() < dueMs) return
  const tools = await resolvePgTools()
  if (!tools.available) {
    // Say it once per process, not every 15 minutes.
    if (!warnedUnavailable) {
      warnedUnavailable = true
      console.warn(`[server-backup] scheduled backups skipped: ${tools.unavailableReason}`)
    }
    return
  }
  await startServerBackup('scheduled').catch((error) => {
    console.error(`[server-backup] scheduled run failed to start: ${(error as Error).message}`)
  })
}
