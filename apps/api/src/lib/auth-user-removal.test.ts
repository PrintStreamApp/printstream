/** What removing a managed user takes away, and when the account itself goes with it. */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { usePrismaStubs } from '../test-utils/prisma-stubs.js'
import { deleteManagedAuthUser } from './auth-user-memberships.js'
import { env } from './env.js'
import { prisma } from './prisma.js'
import { withWorkspaceRequestContext } from './workspace-context.js'

const stub = usePrismaStubs()
const originalSelfHosted = env.SELF_HOSTED
beforeEach(() => { env.SELF_HOSTED = false })
afterEach(() => { env.SELF_HOSTED = originalSelfHosted })

const WORKSPACE = { id: 'workspace-1', slug: 'alpha', name: 'Alpha' }
const ADDED_AT = new Date('2026-10-01T12:00:00.000Z')

/** An account created by being added to the workspace, and never used. */
const UNUSED = {
  createdAt: new Date(ADDED_AT.getTime() - 20),
  isPlatformUser: false,
  otherWorkspaces: 0,
  customers: 0,
  customerMemberships: 0,
  sessions: 0,
  passkeys: 0
}

type Account = typeof UNUSED

/** Remove `account` from the workspace (or the platform) and report every write that made. */
async function remove(account: Account, workspace: typeof WORKSPACE | null = WORKSPACE) {
  const writes: string[] = []
  const { createdAt, isPlatformUser, otherWorkspaces, ...counts } = account
  const tx = {
    authUserGroupMembership: {
      async deleteMany({ where }: { where: { group: { workspaceId: string | null } } }) {
        writes.push(`groups of ${where.group.workspaceId ?? 'platform'}`)
      }
    },
    authWorkspaceMembership: {
      async delete() { writes.push('membership'); return { createdAt: ADDED_AT } }
    },
    authUser: {
      async findUnique() { return { createdAt, isPlatformUser, _count: { workspaceMemberships: otherWorkspaces, ...counts } } },
      async update({ data }: { data: unknown }) { writes.push(`update ${JSON.stringify(data)}`) },
      async delete() { writes.push('account') }
    }
  }
  stub(prisma, '$transaction', async (run: (client: typeof tx) => Promise<unknown>) => await run(tx))
  const result = await withWorkspaceRequestContext(workspace, () => deleteManagedAuthUser('user-1'))
  assert.equal(result.accountDeleted, writes.includes('account'))
  return writes
}

const LEFT_WORKSPACE = ['groups of workspace-1', 'membership']

test('removing someone from a hosted workspace keeps an account anything else depends on', async () => {
  const kept: Record<string, Partial<Account>> = {
    'owns a customer': { customers: 1 },
    'belongs to a customer': { customerMemberships: 1 },
    'is in another workspace': { otherWorkspaces: 1 },
    'is a platform user': { isPlatformUser: true },
    'has signed in': { sessions: 1 },
    'has a passkey': { passkeys: 1 },
    'existed before it was added': { createdAt: new Date('2026-09-01T12:00:00.000Z') }
  }
  for (const [reason, change] of Object.entries(kept)) {
    assert.deepEqual(await remove({ ...UNUSED, ...change }), LEFT_WORKSPACE, reason)
  }
})

test('removing someone who never used the account made for them deletes it', async () => {
  assert.deepEqual(await remove(UNUSED), [...LEFT_WORKSPACE, 'account'])
})

test('a self-hosted install deletes an account with no workspace left', async () => {
  env.SELF_HOSTED = true
  assert.deepEqual(await remove({ ...UNUSED, sessions: 3 }), [...LEFT_WORKSPACE, 'account'])
  assert.deepEqual(await remove({ ...UNUSED, sessions: 3, otherWorkspaces: 1 }), LEFT_WORKSPACE)
})

test('removing a platform user keeps an account used elsewhere, without platform access', async () => {
  const operator = { ...UNUSED, isPlatformUser: true, sessions: 5 }
  const demoted = ['groups of platform', 'update {"isPlatformUser":false}']
  assert.deepEqual(await remove({ ...operator, customers: 1 }, null), demoted)
  assert.deepEqual(await remove({ ...operator, customerMemberships: 1 }, null), demoted)
  assert.deepEqual(await remove({ ...operator, otherWorkspaces: 1 }, null), demoted)
  assert.deepEqual(await remove(operator, null), ['account'])
})
