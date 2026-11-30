/**
 * Generic in-place self-update mechanics for a standalone SEA executable,
 * shared by the cloud bridge's standalone build and the self-hosted server app.
 *
 * Owns the packaging-level machinery only: download-and-verify (sha256 + size +
 * Ed25519 detached signature over the sha256 hex), the rename-based executable
 * swap (`exe` -> `exe.old`, `exe.new` -> `exe`; Windows allows renaming a
 * running image), the pending-update state file that counts boot attempts, and
 * crash-loop rollback with a per-fingerprint hold-back. What to download, when,
 * and what "healthy" means stay with the consuming app's driver: the bridge
 * confirms health on successful registration, the server once its stack serves.
 *
 * Contract callers rely on: after `swapExecutableInPlace` + `writeSelfUpdateState`,
 * the app exits with `SERVICE_RESTART_EXIT_CODE` and the service manager restarts
 * it; every boot calls `noteBootAttemptAndMaybeRollback` BEFORE any risky work,
 * and calls `confirmSelfUpdateHealthy` once the app is demonstrably serving.
 * Missing either call breaks rollback in opposite directions (never rolls back /
 * rolls back a healthy build).
 *
 * Counterparts: `apps/bridge/src/private/sea/self-update.ts` (the bridge driver)
 * and `apps/api/src/lib/native-update-apply.ts` (the server driver).
 */
import { WindowsInstallOperationRefusedError, withWindowsInstallOperation } from './windows-install-operation.js'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { createGunzip } from 'node:zlib'

const MAX_BOOT_ATTEMPTS = 3

/** Pending-update bookkeeping written next to the data dir, never the exe. */
export interface SelfUpdateStateFile {
  fromFingerprint: string
  toFingerprint: string
  updatedAt: string
  bootAttempts: number
  backupPath: string
  /**
   * When this build was confirmed healthy without the Windows installation
   * lock (ISO time). A confirmed build is never rolled back: the next start
   * that gets the lock finalizes the update instead, and starts are no longer
   * counted. Absent until then.
   */
  confirmedHealthyAt?: string
}

export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Verifies the release signing scheme shared by app bundles and standalone
 * binaries: an Ed25519 signature over the artifact's sha256 hex string.
 */
export function verifyDetachedSha256Signature(input: {
  sha256: string
  signature: string
  publicKeyPem: string | undefined
  artifactName: string
}): void {
  if (!input.publicKeyPem) {
    throw new Error('Update signing public key is not configured.')
  }
  const publicKey = createPublicKey(input.publicKeyPem)
  const ok = verify(
    null,
    Buffer.from(input.sha256, 'utf8'),
    publicKey,
    Buffer.from(input.signature, 'base64')
  )
  if (!ok) {
    throw new Error(`${input.artifactName} signature is invalid.`)
  }
}

/**
 * Downloads a release binary to `targetPath` and verifies size, sha256, and the
 * detached signature. Failed downloads are discarded after the stream pipeline
 * settles; cleanup is best-effort and never replaces the original failure. The caller
 * supplies the response so app-specific concerns (licensed redirects, origin
 * pinning) stay out of the shared path. The manifest's sha256/sizeBytes always
 * describe the DECOMPRESSED executable, so gzip-published assets are
 * decompressed inline before hashing.
 */
export async function downloadVerifiedExecutable(input: {
  fetchResponse: () => Promise<Response>
  targetPath: string
  sha256: string
  sizeBytes: number
  signature: string
  publicKeyPem: string | undefined
  compression?: 'gzip' | undefined
  artifactName: string
}): Promise<void> {
  await rm(input.targetPath, { force: true })

  const response = await input.fetchResponse()
  if (!response.ok || !response.body) {
    throw new Error(`${input.artifactName} download failed with HTTP ${response.status}.`)
  }
  const hash = createHash('sha256')
  const hashTap = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk)
      callback(null, chunk)
    }
  })
  try {
    const downloadStream = Readable.fromWeb(response.body as WebReadableStream<Uint8Array>)
    const fileStream = createWriteStream(input.targetPath, { mode: 0o755 })
    // Await stream retirement before cleanup, including body and decompression failures.
    if (input.compression === 'gzip') {
      await pipeline(downloadStream, createGunzip(), hashTap, fileStream)
    } else {
      await pipeline(downloadStream, hashTap, fileStream)
    }

    const downloaded = await stat(input.targetPath)
    if (downloaded.size !== input.sizeBytes) {
      throw new Error(`${input.artifactName} size does not match the manifest.`)
    }
    if (hash.digest('hex') !== input.sha256) {
      throw new Error(`${input.artifactName} checksum does not match the manifest.`)
    }
    verifyDetachedSha256Signature({
      sha256: input.sha256,
      signature: input.signature,
      publicKeyPem: input.publicKeyPem,
      artifactName: input.artifactName
    })
    await chmod(input.targetPath, 0o755).catch(() => undefined)
  } catch (error) {
    await rm(input.targetPath, { force: true }).catch(() => undefined)
    throw error
  }
}

/**
 * Replaces the executable via renames and returns the backup path holding the
 * previous binary. On failure the original executable is restored.
 */
export async function swapExecutableInPlace(input: {
  exePath: string
  newFilePath: string
}): Promise<string> {
  return withWindowsInstallOperation(input.exePath, async () => {
    const backupPath = await clearOrDisplace(`${input.exePath}.old`)
    await rename(input.exePath, backupPath)
    try {
      await rename(input.newFilePath, input.exePath)
    } catch (error) {
      await rename(backupPath, input.exePath).catch(() => undefined)
      throw error
    }
    return backupPath
  })
}

/**
 * Removes the previous backup if possible. A locked leftover (Windows) is
 * shoved aside instead so the swap can proceed with a unique backup name.
 */
async function clearOrDisplace(backupPath: string): Promise<string> {
  try {
    await rm(backupPath, { force: true })
    return backupPath
  } catch {
    return `${backupPath}-${Date.now()}`
  }
}

export type BootAttemptOutcome = 'no-pending-update' | 'counted' | 'rolled-back' | 'rollback-blocked'

/**
 * How long the boot may wait for the Windows installation lock. Longer than the default because a
 * cold boot can take well over 15 seconds to start PowerShell and compile its helper.
 */
const BOOT_LOCK_TIMEOUT_MS = 60_000

/**
 * Startup hook: while a self-update is pending health confirmation, count this
 * boot. After too many unconfirmed attempts, restore the backed-up binary and
 * hold the failed build back so an automatic updater does not loop on it.
 *
 * On Windows the work runs under the installation lock. When the lock cannot be
 * taken (a crash left it, or PowerShell cannot run), the boot is still counted,
 * from the update state alone, so the boot neither fails before counting nor
 * loops uncounted. The rollback itself swaps installed files and is never done
 * without the lock: past the limit this returns `rollback-blocked` and logs what
 * an administrator should do.
 */
export async function noteBootAttemptAndMaybeRollback(input: {
  updateStateFile: string
  heldBackFile: string
  exePath: string
  maxAttempts?: number
}): Promise<BootAttemptOutcome> {
  if (!await readSelfUpdateState(input.updateStateFile)) return 'no-pending-update'
  try {
    return await countBootAndMaybeRollBackUnderLock(input)
  } catch (error) {
    if (!(error instanceof WindowsInstallOperationRefusedError)) throw error
    if (error.action === 'acquire') return await countBootWithoutLock(input)
    // The work under the lock finished, but releasing the lock failed. The claim
    // may stay behind (clear-lock removes it); this boot must not crash after
    // being counted, so report what the files say happened.
    console.warn(`The Windows installation lock could not be released after this start was counted; this process retries the next time it needs the lock. If updates keep reporting the lock as held, stop the PrintStream service, then run '"${input.exePath}" update clear-lock' from an administrator prompt.`)
    if (await readSelfUpdateState(input.updateStateFile)) return 'counted'
    return await pathExists(`${input.exePath}.failed`) ? 'rolled-back' : 'no-pending-update'
  }
}

/** The boot count without the installation lock: update state only, never installed files. */
async function countBootWithoutLock(input: { updateStateFile: string; exePath: string; maxAttempts?: number }): Promise<BootAttemptOutcome> {
  const state = await readSelfUpdateState(input.updateStateFile)
  if (!state) return 'no-pending-update'
  // Already confirmed healthy: nothing to count; finalizing waits for the lock.
  if (state.confirmedHealthyAt) return 'counted'
  const attempts = state.bootAttempts + 1
  const maxAttempts = input.maxAttempts ?? MAX_BOOT_ATTEMPTS
  await writeSelfUpdateState(input.updateStateFile, { ...state, bootAttempts: attempts })
  if (attempts > maxAttempts) {
    console.error(
      `Build ${state.toFingerprint.slice(0, 12)} has not been confirmed healthy after ${attempts - 1} starts since its self-update, but rolling back`
      + ' needs the Windows installation lock, which another operation or an earlier crash still holds.'
      + ` If no PrintStream update or installer is running, run '"${input.exePath}" update clear-lock'`
      + ' from an administrator prompt, then restart the service.'
    )
    return 'rollback-blocked'
  }
  console.warn(`Counted boot ${attempts} of ${maxAttempts} for the pending self-update without the Windows installation lock, which could not be taken.`)
  return 'counted'
}

/** The boot count and, past the limit, the rollback, under the installation lock. */
async function countBootAndMaybeRollBackUnderLock(input: {
  updateStateFile: string
  heldBackFile: string
  exePath: string
  maxAttempts?: number
}): Promise<BootAttemptOutcome> {
  return withWindowsInstallOperation(input.exePath, async () => {
    const state = await readSelfUpdateState(input.updateStateFile)
    if (!state) return 'no-pending-update'

    assertOwnedBackupPath(input.exePath, state.backupPath)
    // Confirmed healthy while the lock was held elsewhere: finish the update now
    // that the lock is ours, and never roll this build back.
    if (state.confirmedHealthyAt) {
      await finalizeSelfUpdateFiles(input.exePath, state, input.updateStateFile)
      console.log(`Finalized the self-update to ${state.toFingerprint.slice(0, 12)}, confirmed healthy at ${state.confirmedHealthyAt}.`)
      return 'no-pending-update'
    }
    const attempts = state.bootAttempts + 1
    const maxAttempts = input.maxAttempts ?? MAX_BOOT_ATTEMPTS
    if (attempts > maxAttempts && await pathExists(state.backupPath)) {
      const failedPath = `${input.exePath}.failed`
      await rm(failedPath, { force: true }).catch(() => undefined)
      await rename(input.exePath, failedPath)
      try {
        await rename(state.backupPath, input.exePath)
      } catch (error) {
        await rename(failedPath, input.exePath).catch(() => undefined)
        throw error
      }
      await writeHeldBackFingerprint(input.heldBackFile, state.toFingerprint)
      await rm(input.updateStateFile, { force: true }).catch(() => undefined)
      console.error(`Build ${state.toFingerprint.slice(0, 12)} failed to start ${maxAttempts} times after self-update; rolled back and held the build back.`)
      return 'rolled-back'
    }

    await writeSelfUpdateState(input.updateStateFile, { ...state, bootAttempts: attempts })
    return 'counted'
  }, path.dirname(input.updateStateFile), { timeoutMs: BOOT_LOCK_TIMEOUT_MS })
}

/**
 * Manual rollback (`update rollback`): restores the preserved previous binary
 * over the current one and holds the abandoned build back from auto-retry.
 */
export async function rollbackSelfUpdate(input: {
  exePath: string
  updateStateFile: string
  heldBackFile: string
}): Promise<void> {
  return withWindowsInstallOperation(input.exePath, async () => {
    const state = await readSelfUpdateState(input.updateStateFile)
    const backupPath = state?.backupPath ?? `${input.exePath}.old`
    assertOwnedBackupPath(input.exePath, backupPath)
    if (!await pathExists(backupPath)) {
      throw new Error('No previous binary is available to roll back to.')
    }
    const discardedPath = `${input.exePath}.rollback-tmp`
    await rm(discardedPath, { force: true }).catch(() => undefined)
    await rename(input.exePath, discardedPath)
    try {
      await rename(backupPath, input.exePath)
    } catch (error) {
      await rename(discardedPath, input.exePath).catch(() => undefined)
      throw error
    }
    await rm(discardedPath, { force: true }).catch(() => undefined)
    if (state) {
      await writeHeldBackFingerprint(input.heldBackFile, state.toFingerprint)
    }
    await rm(input.updateStateFile, { force: true }).catch(() => undefined)
  }, path.dirname(input.updateStateFile))
}

/**
 * Finalizes a pending self-update: drops the rollback backup and bookkeeping.
 *
 * Returns false, leaving the update pending, when the Windows installation lock
 * cannot be taken: a healthy build must keep running, so this logs what an
 * administrator should do instead of failing its caller (the bridge confirms
 * inside registration). The next start tries again.
 */
export async function confirmSelfUpdateHealthy(input: {
  updateStateFile: string
  exePath: string
  /**
   * The running build's release fingerprint. A pending update for a DIFFERENT build (an old
   * process still serving in the moment before it restarts into a new one) is left alone, so it
   * cannot vouch for a build that has not run yet. Omitted or null: not checked.
   */
  runningFingerprint?: string | null
}): Promise<boolean> {
  const pending = await readSelfUpdateState(input.updateStateFile)
  if (!pending || !isForRunningBuild(pending, input.runningFingerprint)) return false
  try {
    return await finalizeSelfUpdateUnderLock(input)
  } catch (error) {
    if (!(error instanceof WindowsInstallOperationRefusedError)) throw error
    if (error.action !== 'acquire') {
      // Finalized under the lock, but releasing it failed: the update is done.
      console.warn(`The Windows installation lock could not be released after finalizing this update; this process retries the next time it needs the lock. If updates keep reporting the lock as held, stop the PrintStream service, then run '"${input.exePath}" update clear-lock' from an administrator prompt.`)
      return !await readSelfUpdateState(input.updateStateFile)
    }
    // Record the confirmation in the update state (DATA, never installed files),
    // as the lockless boot count does, so no later start can roll this build back.
    const state = await readSelfUpdateState(input.updateStateFile)
    if (state && !state.confirmedHealthyAt && isForRunningBuild(state, input.runningFingerprint)) {
      await writeSelfUpdateState(input.updateStateFile, { ...state, bootAttempts: 0, confirmedHealthyAt: new Date().toISOString() })
    }
    console.warn(
      'This build is running and is confirmed healthy, but its update cannot be finalized yet: the Windows installation lock is held by another operation or an earlier crash.'
      + ' It will be finalized at the first start that gets the lock, and will not be rolled back.'
      + ` If no PrintStream update or installer is running, run '"${input.exePath}" update clear-lock' from an administrator prompt.`
    )
    return false
  }
}

/**
 * Whether a pending update is for the running build. Fingerprints are compared by prefix, since
 * some records hold the 12-character short form.
 */
function isForRunningBuild(state: SelfUpdateStateFile, runningFingerprint: string | null | undefined): boolean {
  if (!runningFingerprint) return true
  return state.toFingerprint.startsWith(runningFingerprint) || runningFingerprint.startsWith(state.toFingerprint)
}

/** The confirmation itself, under the installation lock. */
async function finalizeSelfUpdateUnderLock(input: { updateStateFile: string; exePath: string; runningFingerprint?: string | null }): Promise<boolean> {
  return withWindowsInstallOperation(input.exePath, async () => {
    const state = await readSelfUpdateState(input.updateStateFile)
    if (!state || !isForRunningBuild(state, input.runningFingerprint)) return false
    assertOwnedBackupPath(input.exePath, state.backupPath)
    await finalizeSelfUpdateFiles(input.exePath, state, input.updateStateFile)
    return true
  }, path.dirname(input.updateStateFile))
}

/** Drops the rollback backup, leftovers and the update state. Caller holds the lock. */
async function finalizeSelfUpdateFiles(exePath: string, state: SelfUpdateStateFile, updateStateFile: string): Promise<void> {
  await rm(state.backupPath, { force: true }).catch(() => undefined)
  await rm(`${exePath}.failed`, { force: true }).catch(() => undefined)
  await rm(`${exePath}.new`, { force: true }).catch(() => undefined)
  await rm(updateStateFile, { force: true })
}

export async function readHeldBackFingerprint(heldBackFile: string): Promise<string | null> {
  try {
    const parsed = JSON.parse(await readFile(heldBackFile, 'utf8')) as { sourceFingerprint?: unknown }
    return typeof parsed.sourceFingerprint === 'string' ? parsed.sourceFingerprint : null
  } catch {
    return null
  }
}

/** Drops a hold-back that no longer matches the channel's current build. */
export async function clearStaleHoldBack(heldBackFile: string, currentFingerprint: string): Promise<void> {
  const heldBack = await readHeldBackFingerprint(heldBackFile)
  if (heldBack && heldBack !== currentFingerprint) {
    await rm(heldBackFile, { force: true }).catch(() => undefined)
  }
}

async function writeHeldBackFingerprint(heldBackFile: string, fingerprint: string): Promise<void> {
  await writeFile(heldBackFile, JSON.stringify({
    sourceFingerprint: fingerprint,
    failedAt: new Date().toISOString()
  }, null, 2) + '\n', 'utf8').catch(() => undefined)
}

export async function readSelfUpdateState(filePath: string): Promise<SelfUpdateStateFile | null> {
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8')) as Partial<SelfUpdateStateFile>
    if (
      typeof parsed.fromFingerprint !== 'string' ||
      typeof parsed.toFingerprint !== 'string' ||
      typeof parsed.backupPath !== 'string' ||
      typeof parsed.bootAttempts !== 'number'
    ) {
      return null
    }
    return {
      fromFingerprint: parsed.fromFingerprint,
      toFingerprint: parsed.toFingerprint,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(0).toISOString(),
      bootAttempts: parsed.bootAttempts,
      backupPath: parsed.backupPath,
      ...(typeof parsed.confirmedHealthyAt === 'string' ? { confirmedHealthyAt: parsed.confirmedHealthyAt } : {})
    }
  } catch {
    return null
  }
}

export async function writeSelfUpdateState(filePath: string, state: SelfUpdateStateFile): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, JSON.stringify(state, null, 2) + '\n', 'utf8')
}

async function pathExists(filePath: string): Promise<boolean> {
  return stat(filePath).then(() => true, () => false)
}

/** DATA is bookkeeping, never authority to rename/delete another installation. */
function assertOwnedBackupPath(exePath: string, backupPath: string): void {
  const normalize = (value: string): string => process.platform === 'win32'
    ? path.win32.resolve(value).toLowerCase()
    : path.resolve(value)
  const expected = `${normalize(exePath)}.old`
  const observed = normalize(backupPath)
  if (observed !== expected && !(observed.startsWith(`${expected}-`) && /^\d+$/.test(observed.slice(expected.length + 1)))) {
    throw new Error('Update backup belongs to a different executable; installed files were retained')
  }
}
