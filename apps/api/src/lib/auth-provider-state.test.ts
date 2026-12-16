import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import {
  currentWorkspaceChoseSingleSignOn,
  filterWorkspacesWithLocalSignIn,
  isSingleSignOnManaged,
  readLocalSignInEnabled
} from './auth-provider-state.js'
import { env } from './env.js'
import type { AnyPrismaClient } from './prisma.js'
import { withWorkspaceRequestContext } from './workspace-context.js'
import type { PluginSettingStore } from '../plugin/types.js'

const originalSelfHosted = env.SELF_HOSTED
beforeEach(() => { env.SELF_HOSTED = false })
afterEach(() => { env.SELF_HOSTED = originalSelfHosted })

/** Stored choices per workspace: `local` is email codes and passkeys, `sso` is single sign-on. */
const STORED: Record<string, { local?: boolean; sso?: boolean }> = {
  'both': { local: true, sso: true },
  'local-only': { local: true, sso: false },
  'sso-only': { local: false, sso: true },
  'sso-unset-local': { sso: true },
  'neither': { local: false, sso: false },
  'unset': {}
}

const rows = Object.entries(STORED).flatMap(([id, choice]) => [
  ...(choice.local === undefined ? [] : [{ key: `plugin:auth-local:workspace:${id}:enabled`, value: String(choice.local) }]),
  ...(choice.sso === undefined ? [] : [{ key: `plugin:auth-oauth:workspace:${id}:enabled`, value: String(choice.sso) }])
])

const prisma = {
  setting: {
    async findMany({ where }: { where: { key: { in: string[] } } }) { return rows.filter((row) => where.key.in.includes(row.key)) },
    async findUnique() { return null }
  }
} as unknown as AnyPrismaClient

const localSettings = {
  async get(key: string) { return rows.find((row) => row.key === `plugin:auth-local:${key}`)?.value ?? null }
} as PluginSettingStore

async function localSignInEnabled(id: string): Promise<boolean> {
  return await withWorkspaceRequestContext({ id, slug: id, name: id }, async () => await readLocalSignInEnabled(localSettings, prisma))
}

test('single sign-on is managed for hosted workspaces only', async () => {
  const inWorkspace = () => withWorkspaceRequestContext({ id: 'w', slug: 'w', name: 'W' }, async () => isSingleSignOnManaged())
  const onPlatform = () => withWorkspaceRequestContext(null, async () => isSingleSignOnManaged())
  assert.equal(await inWorkspace(), true)
  assert.equal(await onPlatform(), false)
  env.SELF_HOSTED = true
  assert.equal(await inWorkspace(), false)
})

test('a hosted workspace that chose single sign-on uses email codes and passkeys', async () => {
  const expected = { 'both': true, 'local-only': true, 'sso-only': true, 'sso-unset-local': true, 'neither': false, 'unset': false }
  for (const [id, enabled] of Object.entries(expected)) assert.equal(await localSignInEnabled(id), enabled, id)

  // The many-workspace read, which the plain sign-in page uses, must agree with it.
  const ids = Object.keys(STORED)
  assert.deepEqual([...await filterWorkspacesWithLocalSignIn(prisma, ids)].sort(), ids.filter((id) => expected[id as keyof typeof expected]).sort())
})

test('self-hosted reads only the choice for email codes and passkeys', async () => {
  env.SELF_HOSTED = true
  assert.equal(await localSignInEnabled('sso-only'), false)
  assert.equal(await localSignInEnabled('local-only'), true)
  assert.deepEqual([...await filterWorkspacesWithLocalSignIn(prisma, ['sso-only', 'local-only'])], ['local-only'])
})

test('the platform scope never counts as having chosen single sign-on', async () => {
  assert.equal(await withWorkspaceRequestContext(null, async () => await currentWorkspaceChoseSingleSignOn(prisma)), false)
})
