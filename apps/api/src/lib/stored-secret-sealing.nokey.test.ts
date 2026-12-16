/** Without a key, startup sealing must not touch the database at all. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

// Empty, not deleted: the env module may load a checkout's own .env, which never overrides.
process.env.SECRETS_KEY = ''
const { rootPrisma } = await import('./prisma.js')
const { usePrismaStubs } = await import('../test-utils/prisma-stubs.js')
const { sealStoredSettings } = await import('./stored-secret-sealing.js')

const stub = usePrismaStubs()

test('does nothing when no key is set', async () => {
  let reads = 0
  stub(rootPrisma.setting, 'findMany', async () => { reads += 1; return [] })
  await sealStoredSettings('test', {})
  assert.equal(reads, 0)
})
