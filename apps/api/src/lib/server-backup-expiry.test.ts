import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expireLooseBackups } from './server-backup-expiry.js'
import { pruneServerBackups } from './server-backup-store.js'

const DAY_MS = 24 * 60 * 60 * 1000

/** `YYYYMMDDTHHMMSSZ`, as the deploy stamps its dumps. */
function compactStamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

/** An ISO time with `:` and `.` replaced by `-`, as the app stamps snapshots and repair dumps. */
function dashedStamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[:.]/g, '-')
}

/** Creates a file or folder in the backups folder, with its modification time set to `modifiedMs`. */
function writeEntry(backupsDir: string, name: string, modifiedMs: number, options: { directory?: boolean, manifest?: string } = {}): string {
  const entryPath = path.join(backupsDir, name)
  if (options.directory) {
    mkdirSync(entryPath)
    if (options.manifest !== undefined) {
      writeFileSync(path.join(entryPath, 'manifest.json'), options.manifest)
    }
  } else {
    writeFileSync(entryPath, 'dump')
  }
  utimesSync(entryPath, new Date(modifiedMs), new Date(modifiedMs))
  return name
}

/** A readable snapshot manifest, as the snapshot retention expects it. */
function manifestJson(createdAtMs: number): string {
  return JSON.stringify({ version: 1, kind: 'server-backup', createdAt: new Date(createdAtMs).toISOString(), trigger: 'manual' })
}

/** Runs `body` against a fresh scratch backups folder and removes it afterwards. */
async function withBackupsDir(body: (backupsDir: string) => Promise<void>): Promise<void> {
  const backupsDir = mkdtempSync(path.join(tmpdir(), 'server-backup-expiry-'))
  try {
    await body(backupsDir)
  } finally {
    rmSync(backupsDir, { recursive: true, force: true })
  }
}

test('expireLooseBackups removes deploy and history-repair dumps past the limit and keeps newer ones', async () => {
  await withBackupsDir(async (backupsDir) => {
    const now = Date.now()
    const oldDeploy = writeEntry(backupsDir, `pre-deploy-${compactStamp(now - 31 * DAY_MS)}-sha-abc1234.sql.gz`, now - 31 * DAY_MS)
    const recentDeploy = writeEntry(backupsDir, `pre-deploy-${compactStamp(now - 29 * DAY_MS)}-sha-def5678.sql.gz`, now - 29 * DAY_MS)
    const oldRepair = writeEntry(backupsDir, `pre-history-repair-${dashedStamp(now - 40 * DAY_MS)}.dump`, now - 40 * DAY_MS)
    const recentRepair = writeEntry(backupsDir, `pre-history-repair-${dashedStamp(now - 2 * DAY_MS)}.dump`, now - 2 * DAY_MS)

    assert.equal(await expireLooseBackups(backupsDir, now, 30), 2)

    assert.equal(existsSync(path.join(backupsDir, oldDeploy)), false)
    assert.equal(existsSync(path.join(backupsDir, oldRepair)), false)
    assert.ok(existsSync(path.join(backupsDir, recentDeploy)))
    assert.ok(existsSync(path.join(backupsDir, recentRepair)))
  })
})

test('expireLooseBackups trusts an old name over a fresh modification time, and falls back to it without a name time', async () => {
  // Copying or restoring the folder resets modification times; the name still tells the truth.
  await withBackupsDir(async (backupsDir) => {
    const now = Date.now()
    const copied = writeEntry(backupsDir, `pre-deploy-${compactStamp(now - 45 * DAY_MS)}-sha-abc1234.sql.gz`, now)
    const unstampedOld = writeEntry(backupsDir, 'pre-deploy-manual.sql.gz', now - 35 * DAY_MS)
    const unstampedRecent = writeEntry(backupsDir, 'pre-history-repair-manual.dump', now - DAY_MS)

    assert.equal(await expireLooseBackups(backupsDir, now, 30), 2)

    assert.equal(existsSync(path.join(backupsDir, copied)), false)
    assert.equal(existsSync(path.join(backupsDir, unstampedOld)), false)
    assert.ok(existsSync(path.join(backupsDir, unstampedRecent)))
  })
})

test('expireLooseBackups ages unreadable snapshot folders by name and leaves readable ones to snapshot retention', async () => {
  await withBackupsDir(async (backupsDir) => {
    const now = Date.now()
    const oldMs = now - 31 * DAY_MS
    // Readable and old: the snapshot retention owns it, so it is left for that pass.
    const readable = writeEntry(backupsDir, `server-backup-${dashedStamp(oldMs)}`, oldMs, { directory: true, manifest: manifestJson(oldMs) })
    const corrupt = writeEntry(backupsDir, `server-backup-${dashedStamp(oldMs + 1000)}`, now, { directory: true, manifest: '{not json' })
    const otherVersion = writeEntry(backupsDir, `server-backup-${dashedStamp(oldMs + 2000)}`, now, {
      directory: true,
      manifest: JSON.stringify({ version: 2, kind: 'server-backup', createdAt: new Date(oldMs).toISOString() })
    })
    const crashedPartial = writeEntry(backupsDir, `server-backup-${dashedStamp(oldMs + 3000)}.partial`, now, { directory: true })
    // Recent and unreadable, such as a backup still being staged: kept.
    const activePartial = writeEntry(backupsDir, `server-backup-${dashedStamp(now)}.partial`, now, { directory: true })
    const recentCorrupt = writeEntry(backupsDir, `server-backup-${dashedStamp(now - DAY_MS)}`, now - DAY_MS, { directory: true })

    assert.equal(await expireLooseBackups(backupsDir, now, 30), 3)

    assert.ok(existsSync(path.join(backupsDir, readable)))
    assert.equal(existsSync(path.join(backupsDir, corrupt)), false)
    assert.equal(existsSync(path.join(backupsDir, otherVersion)), false)
    assert.equal(existsSync(path.join(backupsDir, crashedPartial)), false)
    assert.ok(existsSync(path.join(backupsDir, activePartial)))
    assert.ok(existsSync(path.join(backupsDir, recentCorrupt)))
  })
})

test('expireLooseBackups leaves unrelated files in the folder alone', async () => {
  // Restore markers and anything an operator put there are not backups this pass owns.
  await withBackupsDir(async (backupsDir) => {
    const now = Date.now()
    const longAgo = now - 90 * DAY_MS
    writeEntry(backupsDir, 'restore-pending.json', longAgo)
    writeEntry(backupsDir, 'notes.txt', longAgo)
    writeEntry(backupsDir, 'pre-deploy-notes.txt', longAgo)

    assert.equal(await expireLooseBackups(backupsDir, now, 30), 0)
    assert.equal(readdirSync(backupsDir).length, 3)
  })
})

test('expireLooseBackups treats a missing backups folder as empty', async () => {
  await withBackupsDir(async (backupsDir) => {
    assert.equal(await expireLooseBackups(path.join(backupsDir, 'missing'), Date.now(), 30), 0)
  })
})

test('a refused delete of an expired backup is logged as an error, for loose dumps and snapshots alike', async (context) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) {
    context.skip('folder permissions do not refuse this delete here')
    return
  }

  await withBackupsDir(async (backupsDir) => {
    const now = Date.now()
    const oldMs = now - 31 * DAY_MS
    const dump = writeEntry(backupsDir, `pre-deploy-${compactStamp(oldMs)}-sha-abc1234.sql.gz`, oldMs)
    const snapshot = writeEntry(backupsDir, `server-backup-${dashedStamp(oldMs)}`, oldMs, { directory: true, manifest: manifestJson(oldMs) })
    const errors: string[] = []
    const consoleError = mock.method(console, 'error', (message: string) => { errors.push(message) })
    chmodSync(backupsDir, 0o555)
    try {
      assert.equal(await expireLooseBackups(backupsDir, now, 30), 0)
      assert.equal(await pruneServerBackups(backupsDir, now, 30, false), 0)
    } finally {
      chmodSync(backupsDir, 0o755)
      consoleError.mock.restore()
    }

    assert.equal(errors.length, 2)
    assert.ok(errors[0]!.includes(dump))
    assert.ok(errors[1]!.includes(snapshot))
  })
})
