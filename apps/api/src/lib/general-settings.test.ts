import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_APP_LANDING_PAGE, workspaceMessageLocale } from '@printstream/shared'
import { clearPrintersDefaultViewIdIfMatches, getGeneralSettings, getWorkspaceCurrency, getWorkspaceLanguage, getWorkspaceMessageLocale, recordWorkspaceMessageLanguage, seedWorkspaceCurrency, updateGeneralSettings, welcomeWorkspaceLanguage } from './general-settings.js'
import { listAllWorkspaceSupportPermissions } from './support-access.js'
import { withWorkspaceRequestContext } from './workspace-context.js'
import { scopeSettingKeyForWorkspace } from './workspace-settings.js'

test('getGeneralSettings defaults unconstrained width off when unset', async () => {
  const settings = await getGeneralSettings({
    async findUnique() {
      return null
    },
    async upsert() {
      throw new Error('upsert should not be called')
    }
  })

  assert.deepEqual(settings, {
    appTheme: 'default',
    unconstrainedWidth: false,
    slicerDeveloperMode: false,
    landingPage: DEFAULT_APP_LANDING_PAGE,
    printersDefaultViewId: null,
    navTabOrder: [],
    quickStartDismissed: false,
    supportAccessEnabled: true,
    supportAccessPermissions: listAllWorkspaceSupportPermissions(),
    editorShowBedModel: true,
    editorSidebarSide: 'right',
    language: null,
    messageLanguage: null,
    currency: 'USD'
  })
})

test('getGeneralSettings reads a persisted unconstrained width flag', async () => {
  const settings = await getGeneralSettings({
    async findUnique(args) {
      if (args.where.key.endsWith('app:general:unconstrainedWidth')) {
        return { value: 'true' }
      }
      return null
    },
    async upsert() {
      throw new Error('upsert should not be called')
    }
  })

  assert.deepEqual(settings, {
    appTheme: 'default',
    unconstrainedWidth: true,
    slicerDeveloperMode: false,
    landingPage: DEFAULT_APP_LANDING_PAGE,
    printersDefaultViewId: null,
    navTabOrder: [],
    quickStartDismissed: false,
    supportAccessEnabled: true,
    supportAccessPermissions: listAllWorkspaceSupportPermissions(),
    editorShowBedModel: true,
    editorSidebarSide: 'right',
    language: null,
    messageLanguage: null,
    currency: 'USD'
  })
})

test('updateGeneralSettings upserts the shared unconstrained width flag', async () => {
  let receivedArgs: unknown = null
  const settings = await updateGeneralSettings({ unconstrainedWidth: true }, {
    async findUnique() {
      return null
    },
    async upsert(args) {
      receivedArgs = args
      return { key: 'app:general:unconstrainedWidth', value: 'true' }
    }
  })

  assert.deepEqual(settings, {
    appTheme: 'default',
    unconstrainedWidth: true,
    slicerDeveloperMode: false,
    landingPage: DEFAULT_APP_LANDING_PAGE,
    printersDefaultViewId: null,
    navTabOrder: [],
    quickStartDismissed: false,
    supportAccessEnabled: true,
    supportAccessPermissions: listAllWorkspaceSupportPermissions(),
    editorShowBedModel: true,
    editorSidebarSide: 'right',
    language: null,
    messageLanguage: null,
    currency: 'USD'
  })
  assert.deepEqual(receivedArgs, {
    where: { key: 'platform:app:general:unconstrainedWidth' },
    create: { key: 'platform:app:general:unconstrainedWidth', value: 'true' },
    update: { value: 'true' }
  })
})

test('updateGeneralSettings writes support access policy in workspace scope without resetting other values', async () => {
  const upserts: unknown[] = []

  const settings = await withWorkspaceRequestContext({ id: 'workspace-1', slug: 'alpha', name: 'Alpha' }, async () => {
    return await updateGeneralSettings({
      supportAccessEnabled: false,
      supportAccessPermissions: ['printers.view', 'jobs.view'],
      editorShowBedModel: true,
      editorSidebarSide: 'right'
    }, {
      async findUnique(args) {
        if (args.where.key === 'workspace:workspace-1:app:general:unconstrainedWidth') {
          return { value: 'true' }
        }
        return null
      },
      async upsert(args) {
        upserts.push(args)
        return { key: args.where.key, value: args.update.value }
      }
    })
  })

  assert.deepEqual(settings, {
    appTheme: 'default',
    unconstrainedWidth: true,
    slicerDeveloperMode: false,
    landingPage: DEFAULT_APP_LANDING_PAGE,
    printersDefaultViewId: null,
    navTabOrder: [],
    quickStartDismissed: false,
    supportAccessEnabled: false,
    supportAccessPermissions: ['printers.view', 'jobs.view'],
    editorShowBedModel: true,
    editorSidebarSide: 'right',
    language: null,
    messageLanguage: null,
    currency: 'USD'
  })
  assert.deepEqual(upserts, [
    {
      where: { key: 'workspace:workspace-1:auth:supportAccessEnabled' },
      create: { key: 'workspace:workspace-1:auth:supportAccessEnabled', value: 'false' },
      update: { value: 'false' }
    },
    {
      where: { key: 'workspace:workspace-1:auth:supportAccessPermissions' },
      create: { key: 'workspace:workspace-1:auth:supportAccessPermissions', value: '["printers.view","jobs.view"]' },
      update: { value: '["printers.view","jobs.view"]' }
    }
  ])
})
test('updateGeneralSettings persists the quick start dismissal', async () => {
  const upserts: Array<{ key: string; value: string }> = []
  const settings = await updateGeneralSettings({ quickStartDismissed: true }, {
    async findUnique() {
      return null
    },
    async upsert(args) {
      upserts.push({ key: args.where.key, value: args.update.value })
      return {}
    }
  })

  assert.equal(settings.quickStartDismissed, true)
  assert.equal(upserts.length, 1)
  const upsert = upserts[0]
  assert.ok(upsert != null && upsert.key.endsWith('app:general:quickStartDismissed'))
  assert.equal(upsert?.value, 'true')
})

test('updateGeneralSettings upserts the shared slicer developer mode flag', async () => {
  const upserts: Array<{ key: string; value: string }> = []
  const settings = await updateGeneralSettings({ slicerDeveloperMode: true }, {
    async findUnique() {
      return null
    },
    async upsert(args) {
      upserts.push({ key: args.where.key, value: args.update.value })
      return {}
    }
  })

  assert.equal(settings.slicerDeveloperMode, true)
  assert.equal(upserts.length, 1)
  const upsert = upserts[0]
  assert.ok(upsert != null && upsert.key.endsWith('app:general:slicerDeveloperMode'))
  assert.equal(upsert?.value, 'true')
})

test('getGeneralSettings reads a persisted slicer developer mode flag', async () => {
  const settings = await getGeneralSettings({
    async findUnique(args) {
      if (args.where.key.endsWith('app:general:slicerDeveloperMode')) {
        return { value: 'true' }
      }
      return null
    },
    async upsert() {
      throw new Error('upsert should not be called')
    }
  })

  assert.equal(settings.slicerDeveloperMode, true)
})

test('getGeneralSettings reads a persisted default printer view, treating the empty clear-marker as none', async () => {
  const readValue = async (stored: string | null) => (await getGeneralSettings({
    async findUnique(args) {
      if (args.where.key.endsWith('app:general:printersDefaultViewId') && stored !== null) {
        return { value: stored }
      }
      return null
    },
    async upsert() {
      throw new Error('upsert should not be called')
    }
  })).printersDefaultViewId

  assert.equal(await readValue('clviewid1234'), 'clviewid1234')
  // '' is how a cleared default is stored (the store interface cannot delete).
  assert.equal(await readValue(''), null)
  assert.equal(await readValue(null), null)
})

test('updateGeneralSettings upserts the default printer view and clears it as the empty marker', async () => {
  const upserts: Array<{ key: string; value: string }> = []
  const store = {
    async findUnique() {
      return null
    },
    async upsert(args: { where: { key: string }; update: { value: string } }) {
      upserts.push({ key: args.where.key, value: args.update.value })
      return {}
    }
  }

  const set = await updateGeneralSettings({ printersDefaultViewId: 'clviewid1234' }, store)
  assert.equal(set.printersDefaultViewId, 'clviewid1234')
  const cleared = await updateGeneralSettings({ printersDefaultViewId: null }, store)
  assert.equal(cleared.printersDefaultViewId, null)

  assert.equal(upserts.length, 2)
  assert.ok(upserts[0]?.key.endsWith('app:general:printersDefaultViewId'))
  assert.equal(upserts[0]?.value, 'clviewid1234')
  assert.equal(upserts[1]?.value, '')
})

test('clearPrintersDefaultViewIdIfMatches clears only a matching stored default', async () => {
  const run = async (stored: string | null, deletedViewId: string) => {
    const upserts: Array<{ value: string }> = []
    await clearPrintersDefaultViewIdIfMatches(deletedViewId, {
      async findUnique() {
        return stored === null ? null : { value: stored }
      },
      async upsert(args) {
        upserts.push({ value: args.update.value })
        return {}
      }
    })
    return upserts
  }

  assert.deepEqual(await run('clviewid1234', 'clviewid1234'), [{ value: '' }])
  assert.deepEqual(await run('clotherview', 'clviewid1234'), [])
  assert.deepEqual(await run(null, 'clviewid1234'), [])
})

test('getGeneralSettings reads a persisted quick start dismissal', async () => {
  const settings = await getGeneralSettings({
    async findUnique(args) {
      if (args.where.key.endsWith('app:general:quickStartDismissed')) {
        return { value: 'true' }
      }
      return null
    },
    async upsert() {
      throw new Error('upsert should not be called')
    }
  })

  assert.equal(settings.quickStartDismissed, true)
})


/** A Setting store in memory, keyed like the real one. */
function memoryStore() {
  const rows = new Map<string, string>()
  return {
    rows,
    async findUnique(args: { where: { key: string } }) {
      const value = rows.get(args.where.key)
      return value === undefined ? null : { value }
    },
    async upsert(args: { where: { key: string }; create: { key: string; value: string }; update: { value: string } }) {
      rows.set(args.where.key, rows.has(args.where.key) ? args.update.value : args.create.value)
      return {}
    }
  }
}

test('the workspace language is stored, cleared back to system, and unknown values read as system', async () => {
  const store = memoryStore()
  assert.equal((await updateGeneralSettings({ language: 'de-DE' }, store)).language, 'de-DE')
  assert.equal((await getGeneralSettings(store)).language, 'de-DE')
  assert.equal((await updateGeneralSettings({ language: null }, store)).language, null)
  for (const [key] of store.rows) if (key.endsWith('app:general:language')) store.rows.set(key, 'xx-YY')
  assert.equal((await getGeneralSettings(store)).language, null)
})

test('the workspace currency reads as USD until chosen, and an unknown stored value reads as USD', async () => {
  const store = memoryStore()
  assert.equal((await getGeneralSettings(store)).currency, 'USD')
  assert.equal((await updateGeneralSettings({ currency: 'CAD' }, store)).currency, 'CAD')
  assert.equal((await getGeneralSettings(store)).currency, 'CAD')
  for (const [key] of store.rows) if (key.endsWith('app:general:currency')) store.rows.set(key, 'not-a-code')
  assert.equal((await getGeneralSettings(store)).currency, 'USD')
})

test('a workspace currency is read by id, and a seed never overwrites a chosen currency', async () => {
  const store = memoryStore()
  assert.equal(await getWorkspaceCurrency('workspace-1', store), 'USD')
  await seedWorkspaceCurrency('workspace-1', 'EUR', store)
  assert.equal(await getWorkspaceCurrency('workspace-1', store), 'EUR')
  await seedWorkspaceCurrency('workspace-1', 'JPY', store)
  assert.equal(await getWorkspaceCurrency('workspace-1', store), 'EUR')
  // Seeded by id, so another workspace is untouched.
  assert.equal(await getWorkspaceCurrency('workspace-2', store), 'USD')
})

test('messages use the workspace language, else the sign-up language, else English', async () => {
  const store = memoryStore()
  assert.equal(await getWorkspaceMessageLocale('workspace-1', store), 'en-US')

  // Recorded by id, read back by id: the write key is the key the message reader uses.
  await recordWorkspaceMessageLanguage('workspace-1', 'fr-CA', store)
  await recordWorkspaceMessageLanguage('workspace-1', 'ja-JP', store)
  assert.equal(await getWorkspaceMessageLocale('workspace-1', store), 'fr-CA', 'the first sign-up language is kept')
  assert.equal(await getWorkspaceMessageLocale('workspace-2', store), 'en-US', 'another workspace is untouched')

  // A chosen workspace language still wins over the recorded one.
  store.rows.set(scopeSettingKeyForWorkspace('workspace-1', 'app:general:language'), 'es-ES')
  assert.equal(await getWorkspaceMessageLocale('workspace-1', store), 'es-ES')
})

test('the recorded sign-up language shows as the workspace\'s message language in its settings', async () => {
  const store = memoryStore()
  await recordWorkspaceMessageLanguage('workspace-1', 'de-DE', store)
  const settings = await withWorkspaceRequestContext({ id: 'workspace-1', slug: 'alpha', name: 'Alpha' }, async () => await getGeneralSettings(store))
  assert.equal(settings.messageLanguage, 'de-DE')
  assert.equal(workspaceMessageLocale(settings), 'de-DE')
})

test('a paired bridge is told the workspace\'s chosen language, or null when it follows each device', async () => {
  const values = new Map<string, string>()
  const store = { async findUnique(args: { where: { key: string } }) { return values.has(args.where.key) ? { value: values.get(args.where.key) as string } : null } }
  assert.equal(await getWorkspaceLanguage('workspace-1', store as never), null)
  values.set(scopeSettingKeyForWorkspace('workspace-1', 'app:general:language'), 'fr-FR')
  assert.equal(await getWorkspaceLanguage('workspace-1', store as never), 'fr-FR')
  // No workspace (an unpaired bridge) is null without reading anything.
  assert.equal(await welcomeWorkspaceLanguage(null), null)
})

test('a failed language read leaves the field out of the welcome, so the bridge keeps its language', async () => {
  const failing = { async findUnique() { throw new Error('database unavailable') } }
  const original = (await import('./prisma.js')).rootPrisma.setting.findUnique
  const prismaModule = await import('./prisma.js')
  prismaModule.rootPrisma.setting.findUnique = failing.findUnique as never
  try {
    assert.equal(await welcomeWorkspaceLanguage('workspace-1'), undefined)
  } finally {
    prismaModule.rootPrisma.setting.findUnique = original
  }
})
