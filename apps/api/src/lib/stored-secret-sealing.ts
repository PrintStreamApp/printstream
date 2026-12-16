/**
 * Encrypts secrets that were stored before `SECRETS_KEY` was set.
 *
 * `secret-encryption.ts` encrypts a value only when it is written, so setting the key on an
 * existing install would otherwise leave every secret already in the `Setting` table readable
 * until someone happened to save it again. Each owner of a stored secret runs this once at
 * startup for its own keys. It does nothing without a key, and nothing on later starts.
 */
import type { Prisma } from '@prisma/client'
import { decryptSecret, encryptSecret, isEncryptedSecret, isSecretEncryptionConfigured } from './secret-encryption.js'
import { rootPrisma } from './prisma.js'

/** Encrypts one secret unless it is empty or already encrypted. Throws if it would not read back. */
export function sealSecret(value: string): string {
  if (!value || isEncryptedSecret(value)) return value
  const sealed = encryptSecret(value)
  if (decryptSecret(sealed) !== value) throw new Error('The encrypted secret did not read back.')
  return sealed
}

/**
 * Rewrites the matching settings in encrypted form.
 *
 * A row that changed since it was read is left alone, because whatever wrote it has already
 * encrypted it. Never throws: a row that cannot be sealed stays usable as it was, and is tried
 * again at the next start.
 *
 * @param label What the settings hold, for the log. Never a value.
 * @param where Which settings hold the secret.
 * @param seal Returns the setting's value with its secrets encrypted. Defaults to the whole value.
 */
export async function sealStoredSettings(
  label: string,
  where: Prisma.SettingWhereInput,
  seal: (value: string) => string = sealSecret
): Promise<void> {
  if (!isSecretEncryptionConfigured()) return

  try {
    let sealedCount = 0
    let failedCount = 0

    for (const row of await rootPrisma.setting.findMany({ where })) {
      try {
        const sealed = seal(row.value)
        if (sealed === row.value) continue
        const { count } = await rootPrisma.setting.updateMany({
          where: { key: row.key, value: row.value },
          data: { value: sealed }
        })
        sealedCount += count
      } catch {
        // The error could quote the stored value, so only the count is logged.
        failedCount += 1
      }
    }

    if (sealedCount > 0) console.log(`[secrets] Encrypted ${sealedCount} stored ${label} setting(s).`)
    if (failedCount > 0) console.warn(`[secrets] Could not encrypt ${failedCount} stored ${label} setting(s); they stay as they were.`)
  } catch (error) {
    // Name and code only: a database error's message can quote the query's values.
    const { name, code } = error as { name?: string; code?: string }
    const reason = [name, code].filter(Boolean).join(' ') || 'unknown error'
    console.warn(`[secrets] Could not read the stored ${label} settings to encrypt them (${reason}); trying again at the next start.`)
  }
}
