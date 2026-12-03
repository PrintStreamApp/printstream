/**
 * Cloud age limit for everything in the backups folder that the snapshot retention in
 * `server-backup-store.ts` does not manage.
 *
 * Cloud backups have a 30-day maximum age, to honor account deletion. Snapshot retention only
 * sees completed `server-backup-*` snapshots with a readable manifest, but the same folder also
 * holds whole-database dumps written by other code:
 * - `pre-deploy-<YYYYMMDDTHHMMSSZ>-sha-<short>.sql.gz`, taken by the cloud's deployment before it
 *   migrates. The deployment prunes them too, but only when it runs, so a month without one
 *   would leave them past the limit.
 * - `pre-history-repair-<iso>.dump`, written by `scripts/bootstrap-prisma-migrations.mjs` before
 *   it repairs a migration history; nothing else ever deletes these.
 * - `server-backup-*` folders the snapshot retention skips because their manifest is missing,
 *   unreadable, or from another manifest version, including crashed `.partial` staging folders.
 *
 * Self-hosted installs are left alone: their manual and safety backups are keep-until-deleted
 * by design, and the owner decides what to keep. Callers pass the cloud limit only.
 */
import path from 'node:path'
import { readdir, stat } from 'node:fs/promises'
import { readSnapshotManifests, removeExpiredBackup, SNAPSHOT_DIR_PREFIX } from './server-backup-store.js'

const DAY_MS = 86_400_000

/** A kind of loose backup entry: how to recognise its name and read the time it carries. */
interface LooseBackupKind {
  matches: (name: string) => boolean
  /** The UTC creation time in the name, in epoch ms, or null when the name carries none. */
  nameTimeMs: (name: string) => number | null
}

/** `YYYYMMDDTHHMMSSZ`, the deploy's `date -u +%Y%m%dT%H%M%SZ`. */
function compactStampMs(stamp: string): number | null {
  const parts = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/u.exec(stamp)
  if (!parts) {
    return null
  }

  const [, year, month, day, hour, minute, second] = parts
  const ms = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`)
  return Number.isNaN(ms) ? null : ms
}

/** `YYYY-MM-DDTHH-MM-SS-mmmZ`, an ISO time with `:` and `.` replaced by `-`, as the app names files. */
function dashedIsoStampMs(stamp: string): number | null {
  const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/u.exec(stamp)
  if (!parts) {
    return null
  }

  const [, date, hour, minute, second, millis] = parts
  const ms = Date.parse(`${date}T${hour}:${minute}:${second}.${millis}Z`)
  return Number.isNaN(ms) ? null : ms
}

const PRE_DEPLOY_DUMP: LooseBackupKind = {
  matches: (name) => name.startsWith('pre-deploy-') && name.endsWith('.sql.gz'),
  nameTimeMs: (name) => {
    const stamp = /^pre-deploy-(\d{8}T\d{6}Z)/u.exec(name)?.[1]
    return stamp ? compactStampMs(stamp) : null
  }
}

const PRE_HISTORY_REPAIR_DUMP: LooseBackupKind = {
  matches: (name) => name.startsWith('pre-history-repair-') && name.endsWith('.dump'),
  nameTimeMs: (name) => dashedIsoStampMs(name.slice('pre-history-repair-'.length, -'.dump'.length))
}

const SNAPSHOT_FOLDER: LooseBackupKind = {
  matches: (name) => name.startsWith(SNAPSHOT_DIR_PREFIX),
  nameTimeMs: (name) => dashedIsoStampMs(name.slice(SNAPSHOT_DIR_PREFIX.length).replace(/\.partial$/u, ''))
}

/**
 * Decides whether a loose entry is past the age limit.
 *
 * Expired when EITHER the time in its name or its modification time is at or before the cutoff.
 * The name is the reliable signal (copying or restoring the folder resets modification times,
 * making old backups look new); the modification time covers names that carry no readable time.
 */
function isExpired(nameTimeMs: number | null, modifiedMs: number, cutoffMs: number): boolean {
  if (nameTimeMs !== null && nameTimeMs <= cutoffMs) {
    return true
  }

  return modifiedMs <= cutoffMs
}

/**
 * Deletes loose backups older than `maxAgeDays` from the backups folder (see the module header
 * for what counts as loose). Completed snapshots with a readable manifest are skipped: the
 * snapshot retention owns those.
 *
 * Each entry is best-effort: one that cannot be read (a warning) or deleted (an error, see
 * {@link removeExpiredBackup}) is logged and skipped, so a single stuck file never stops the rest
 * from being expired.
 *
 * @param backupsDir The `BACKUPS_DIR` folder.
 * @param nowMs The current time, in epoch ms.
 * @param maxAgeDays The cloud age limit in days.
 * @returns How many entries were removed.
 */
export async function expireLooseBackups(backupsDir: string, nowMs: number, maxAgeDays: number): Promise<number> {
  let entries: string[]
  try {
    entries = await readdir(backupsDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 0
    }
    throw error
  }

  // Snapshots the snapshot retention can read and date are its business, not ours. One whose
  // manifest time does not parse would never expire there, so it is aged here by name instead.
  const managedSnapshots = new Set(
    (await readSnapshotManifests(backupsDir))
      .filter((entry) => !Number.isNaN(Date.parse(entry.manifest.createdAt)))
      .map((entry) => entry.name)
  )
  const cutoffMs = nowMs - maxAgeDays * DAY_MS
  const kinds = [PRE_DEPLOY_DUMP, PRE_HISTORY_REPAIR_DUMP, SNAPSHOT_FOLDER]

  let removed = 0
  for (const name of entries) {
    const kind = kinds.find((candidate) => candidate.matches(name))
    if (!kind || managedSnapshots.has(name)) {
      continue
    }

    const entryPath = path.join(backupsDir, name)
    try {
      const { mtimeMs } = await stat(entryPath)
      if (!isExpired(kind.nameTimeMs(name), mtimeMs, cutoffMs)) {
        continue
      }
    } catch (error) {
      console.warn(`[server-backup] could not check the age of ${name}: ${(error as Error).message}`)
      continue
    }

    if (await removeExpiredBackup(entryPath)) removed += 1
  }

  return removed
}
