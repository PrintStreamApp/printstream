/** Encrypting secrets that were stored before a key was set. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

// The env module captures process.env at first import (this file runs in its own process).
process.env.SECRETS_KEY = 'test-master-key'
const { decryptSecret, isEncryptedSecret } = await import('./secret-encryption.js')
const { rootPrisma } = await import('./prisma.js')
const { usePrismaStubs } = await import('../test-utils/prisma-stubs.js')
const { sealStoredSettings } = await import('./stored-secret-sealing.js')

const stub = usePrismaStubs()

/** An in-memory `Setting` table that honours the compare-and-set the sealing relies on. */
function fakeSettings(rows: Map<string, string>) {
  stub(rootPrisma.setting, 'findMany', async () => [...rows].map(([key, value]) => ({ key, value })))
  stub(rootPrisma.setting, 'updateMany', async (args: { where: { key: string; value: string }; data: { value: string } }) => {
    if (rows.get(args.where.key) !== args.where.value) return { count: 0 }
    rows.set(args.where.key, args.data.value)
    return { count: 1 }
  })
}

test('encrypts what was stored in the clear, once, and leaves empty values alone', async () => {
  const rows = new Map([['a', 'made-up-secret'], ['b', '']])
  fakeSettings(rows)

  await sealStoredSettings('test', {})
  const sealed = rows.get('a')!
  assert.ok(isEncryptedSecret(sealed))
  assert.equal(decryptSecret(sealed), 'made-up-secret')
  assert.equal(rows.get('b'), '')

  await sealStoredSettings('test', {})
  assert.equal(rows.get('a'), sealed, 'a second start changes nothing')
})

test('does not overwrite a secret that was saved while it ran', async () => {
  const rows = new Map([['a', 'old']])
  fakeSettings(rows)
  await sealStoredSettings('test', {}, () => {
    rows.set('a', 'saved meanwhile')
    return 'enc:1:stale'
  })
  assert.equal(rows.get('a'), 'saved meanwhile')
})

test('one unreadable row does not stop the others, and no value reaches the log', async (t) => {
  const rows = new Map([['bad', 'made-up-bad'], ['good', 'made-up-good']])
  fakeSettings(rows)
  const logged: unknown[] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => { logged.push(...args) })
  t.mock.method(console, 'log', (...args: unknown[]) => { logged.push(...args) })

  await sealStoredSettings('test', {}, (value) => {
    if (value === 'made-up-bad') throw new Error(`cannot read ${value}`)
    return 'sealed'
  })
  assert.deepEqual([...rows.values()], ['made-up-bad', 'sealed'])
  assert.equal(logged.length, 2)
  assert.ok(!logged.join(' ').includes('made-up'))
})
