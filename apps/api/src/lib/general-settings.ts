/**
 * Core application settings persisted in the shared `Setting` table.
 *
 * These settings are global to the installation, unlike web-only
 * device preferences that stay in browser localStorage.
 */
import type { AppLandingPageSetting, AppThemeSetting, GeneralSettings, UpdateGeneralSettingsInput } from '@printstream/shared'
import { DEFAULT_APP_LANDING_PAGE, appLandingPageSettingSchema, appThemeSettingSchema, generalSettingsSchema, localeSchema, parseCurrencySetting, workspaceMessageLocale, type Locale } from '@printstream/shared'
import { prisma, rootPrisma } from './prisma.js'
import { scopeSettingKey, scopeSettingKeyForWorkspace } from './workspace-settings.js'
import { listAllWorkspaceSupportPermissions, serializeSupportAccessPermissions, SUPPORT_ACCESS_ENABLED_SETTING_KEY, SUPPORT_ACCESS_PERMISSIONS_SETTING_KEY } from './support-access.js'

const APP_THEME_KEY = 'app:general:theme'
const UNCONSTRAINED_WIDTH_KEY = 'app:general:unconstrainedWidth'
const SLICER_DEVELOPER_MODE_KEY = 'app:general:slicerDeveloperMode'
const LANDING_PAGE_KEY = 'app:general:landingPage'
// Value is a PrinterView id; an empty string encodes "no default" (Overview):
// the store interface has no delete, so clearing writes ''.
const PRINTERS_DEFAULT_VIEW_KEY = 'app:general:printersDefaultViewId'
const NAV_TAB_ORDER_KEY = 'app:general:navTabOrder'
const QUICK_START_DISMISSED_KEY = 'app:general:quickStartDismissed'
// A locale id; an empty string encodes "Use system language" (the store has no delete).
const LANGUAGE_KEY = 'app:general:language'
// A locale id recorded when a hosted workspace is created; empty or absent means English.
const MESSAGE_LANGUAGE_KEY = 'app:general:messageLanguage'
// An ISO 4217 code; absent, empty or unknown reads as the default (USD).
const CURRENCY_KEY = 'app:general:currency'

interface GeneralSettingsStore {
  findUnique(args: { where: { key: string } }): Promise<{ value: string } | null>
  upsert(args: {
    where: { key: string }
    create: { key: string; value: string }
    update: { value: string }
  }): Promise<unknown>
}

export async function getGeneralSettings(store: GeneralSettingsStore = prisma.setting): Promise<GeneralSettings> {
  const [appThemeRow, unconstrainedWidthRow, slicerDeveloperModeRow, landingPageRow, printersDefaultViewRow, navTabOrderRow, quickStartDismissedRow, supportAccessEnabledRow, supportAccessPermissionsRow, languageRow, messageLanguageRow, currencyRow] = await Promise.all([
    store.findUnique({ where: { key: scopeSettingKey(APP_THEME_KEY) } }),
    store.findUnique({ where: { key: scopeSettingKey(UNCONSTRAINED_WIDTH_KEY) } }),
    store.findUnique({ where: { key: scopeSettingKey(SLICER_DEVELOPER_MODE_KEY) } }),
    store.findUnique({ where: { key: scopeSettingKey(LANDING_PAGE_KEY) } }),
    store.findUnique({ where: { key: scopeSettingKey(PRINTERS_DEFAULT_VIEW_KEY) } }),
    store.findUnique({ where: { key: scopeSettingKey(NAV_TAB_ORDER_KEY) } }),
    store.findUnique({ where: { key: scopeSettingKey(QUICK_START_DISMISSED_KEY) } }),
    store.findUnique({ where: { key: scopeSettingKey(SUPPORT_ACCESS_ENABLED_SETTING_KEY) } }),
    store.findUnique({ where: { key: scopeSettingKey(SUPPORT_ACCESS_PERMISSIONS_SETTING_KEY) } }),
    store.findUnique({ where: { key: scopeSettingKey(LANGUAGE_KEY) } }),
    store.findUnique({ where: { key: scopeSettingKey(MESSAGE_LANGUAGE_KEY) } }),
    store.findUnique({ where: { key: scopeSettingKey(CURRENCY_KEY) } })
  ])

  return generalSettingsSchema.parse({
    appTheme: parseAppThemeSetting(appThemeRow?.value),
    unconstrainedWidth: unconstrainedWidthRow?.value === 'true',
    slicerDeveloperMode: slicerDeveloperModeRow?.value === 'true',
    landingPage: parseLandingPageSetting(landingPageRow?.value),
    printersDefaultViewId: printersDefaultViewRow?.value ? printersDefaultViewRow.value : null,
    navTabOrder: parseNavTabOrder(navTabOrderRow?.value),
    quickStartDismissed: quickStartDismissedRow?.value === 'true',
    supportAccessEnabled: supportAccessEnabledRow?.value !== 'false',
    supportAccessPermissions: parseSupportAccessPermissions(supportAccessPermissionsRow?.value),
    language: parseLocaleSetting(languageRow?.value),
    messageLanguage: parseLocaleSetting(messageLanguageRow?.value),
    currency: parseCurrencySetting(currencyRow?.value)
  })
}

export async function updateGeneralSettings(
  input: UpdateGeneralSettingsInput,
  store: GeneralSettingsStore = prisma.setting
): Promise<GeneralSettings> {
  const current = await getGeneralSettings(store)

  if (input.appTheme !== undefined) {
    const key = scopeSettingKey(APP_THEME_KEY)
    await store.upsert({
      where: { key },
      create: { key, value: input.appTheme },
      update: { value: input.appTheme }
    })
  }

  if (input.unconstrainedWidth !== undefined) {
    const key = scopeSettingKey(UNCONSTRAINED_WIDTH_KEY)
    await store.upsert({
      where: { key },
      create: { key, value: String(input.unconstrainedWidth) },
      update: { value: String(input.unconstrainedWidth) }
    })
  }

  if (input.slicerDeveloperMode !== undefined) {
    const key = scopeSettingKey(SLICER_DEVELOPER_MODE_KEY)
    await store.upsert({
      where: { key },
      create: { key, value: String(input.slicerDeveloperMode) },
      update: { value: String(input.slicerDeveloperMode) }
    })
  }

  if (input.landingPage !== undefined) {
    const key = scopeSettingKey(LANDING_PAGE_KEY)
    await store.upsert({
      where: { key },
      create: { key, value: input.landingPage },
      update: { value: input.landingPage }
    })
  }

  if (input.printersDefaultViewId !== undefined) {
    const key = scopeSettingKey(PRINTERS_DEFAULT_VIEW_KEY)
    const value = input.printersDefaultViewId ?? ''
    await store.upsert({
      where: { key },
      create: { key, value },
      update: { value }
    })
  }

  if (input.navTabOrder !== undefined) {
    const key = scopeSettingKey(NAV_TAB_ORDER_KEY)
    const value = JSON.stringify(input.navTabOrder)
    await store.upsert({
      where: { key },
      create: { key, value },
      update: { value }
    })
  }

  if (input.language !== undefined) {
    const key = scopeSettingKey(LANGUAGE_KEY)
    const value = input.language ?? ''
    await store.upsert({
      where: { key },
      create: { key, value },
      update: { value }
    })
  }

  if (input.currency !== undefined) {
    const key = scopeSettingKey(CURRENCY_KEY)
    await store.upsert({
      where: { key },
      create: { key, value: input.currency },
      update: { value: input.currency }
    })
  }

  if (input.quickStartDismissed !== undefined) {
    const key = scopeSettingKey(QUICK_START_DISMISSED_KEY)
    await store.upsert({
      where: { key },
      create: { key, value: String(input.quickStartDismissed) },
      update: { value: String(input.quickStartDismissed) }
    })
  }

  if (input.supportAccessEnabled !== undefined) {
    const key = scopeSettingKey(SUPPORT_ACCESS_ENABLED_SETTING_KEY)
    await store.upsert({
      where: { key },
      create: { key, value: String(input.supportAccessEnabled) },
      update: { value: String(input.supportAccessEnabled) }
    })
  }

  if (input.supportAccessPermissions !== undefined) {
    const key = scopeSettingKey(SUPPORT_ACCESS_PERMISSIONS_SETTING_KEY)
    await store.upsert({
      where: { key },
      create: { key, value: serializeSupportAccessPermissions(input.supportAccessPermissions) },
      update: { value: serializeSupportAccessPermissions(input.supportAccessPermissions) }
    })
  }

  return generalSettingsSchema.parse({
    ...current,
    ...input
  })
}

/**
 * Clear the workspace's default printer view when the view it names is deleted,
 * so the setting never advertises a dangling id. Readers tolerate a stale id
 * anyway (they fall back to the Overview), so a raced delete is harmless,
 * this just keeps the stored state honest. Runs in the caller's workspace scope.
 */
export async function clearPrintersDefaultViewIdIfMatches(
  viewId: string,
  store: GeneralSettingsStore = prisma.setting
): Promise<void> {
  const key = scopeSettingKey(PRINTERS_DEFAULT_VIEW_KEY)
  const row = await store.findUnique({ where: { key } })
  if (row?.value !== viewId) return
  await store.upsert({
    where: { key },
    create: { key, value: '' },
    update: { value: '' }
  })
}

function parseSupportAccessPermissions(value: string | undefined): string[] {
  if (!value) return listAllWorkspaceSupportPermissions()
  try {
    const parsed = JSON.parse(value) as unknown
    return generalSettingsSchema.shape.supportAccessPermissions.parse(parsed)
  } catch {
    return listAllWorkspaceSupportPermissions()
  }
}

function parseNavTabOrder(value: string | undefined): string[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value) as unknown
    return generalSettingsSchema.shape.navTabOrder.parse(parsed)
  } catch {
    return []
  }
}

function parseAppThemeSetting(value: string | undefined): AppThemeSetting {
  const parsed = appThemeSettingSchema.safeParse(value)
  return parsed.success ? parsed.data : 'default'
}

function parseLandingPageSetting(value: string | undefined): AppLandingPageSetting {
  const parsed = appLandingPageSettingSchema.safeParse(value)
  return parsed.success ? parsed.data : DEFAULT_APP_LANDING_PAGE
}
/** A stored locale id, or null for unset, empty ("Use system language") or unknown values. */
function parseLocaleSetting(value: string | undefined): Locale | null {
  const parsed = localeSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/**
 * Records the language a new hosted workspace's creator signed up in (their browser language, as
 * the app resolved it), for its messages while no workspace language is chosen. Written by id
 * because the creating request is scoped to another workspace or none. Never overwrites a
 * language already recorded. `store` is the creating transaction's setting client, so the record
 * commits with the workspace.
 */
export async function recordWorkspaceMessageLanguage(
  workspaceId: string,
  locale: Locale,
  store: GeneralSettingsStore
): Promise<void> {
  const key = scopeSettingKeyForWorkspace(workspaceId, MESSAGE_LANGUAGE_KEY)
  const existing = await store.findUnique({ where: { key } })
  if (existing?.value) return
  await store.upsert({ where: { key }, create: { key, value: locale }, update: { value: locale } })
}

/**
 * The language a workspace chose (Settings, General, Language), read by id outside a request, or
 * null when it follows each device ("Use system language"). Sent to its paired bridges, which show
 * their own text in it.
 */
export async function getWorkspaceLanguage(
  workspaceId: string,
  store: Pick<GeneralSettingsStore, 'findUnique'> = rootPrisma.setting
): Promise<Locale | null> {
  const language = await store.findUnique({ where: { key: scopeSettingKeyForWorkspace(workspaceId, LANGUAGE_KEY) } })
  return parseLocaleSetting(language?.value)
}

/**
 * The paired workspace's chosen language for a bridge's welcome, or null with no workspace.
 * Undefined when the read fails, so the welcome omits the field and the bridge keeps what it had;
 * the connection never waits on, or fails over, a setting.
 */
export async function welcomeWorkspaceLanguage(workspaceId: string | null): Promise<Locale | null | undefined> {
  if (!workspaceId) return null
  try {
    return await getWorkspaceLanguage(workspaceId)
  } catch {
    return undefined
  }
}

/**
 * The language a workspace's outgoing messages use (`workspaceMessageLocale`), read by id for
 * code that runs outside a request, such as notifications raised by printer events. A missing
 * workspace (platform messages) is English.
 */
export async function getWorkspaceMessageLocale(
  workspaceId: string | null | undefined,
  store: Pick<GeneralSettingsStore, 'findUnique'> = rootPrisma.setting
): Promise<Locale> {
  if (!workspaceId) return workspaceMessageLocale({ language: null, messageLanguage: null })
  const [language, messageLanguage] = await Promise.all([
    store.findUnique({ where: { key: scopeSettingKeyForWorkspace(workspaceId, LANGUAGE_KEY) } }),
    store.findUnique({ where: { key: scopeSettingKeyForWorkspace(workspaceId, MESSAGE_LANGUAGE_KEY) } })
  ])
  return workspaceMessageLocale({ language: parseLocaleSetting(language?.value), messageLanguage: parseLocaleSetting(messageLanguage?.value) })
}

/**
 * The currency a workspace's prices are recorded and shown in (Settings, General, Currency), read
 * by id so code outside a request scope (and the spool store, which takes an explicit workspace)
 * reads the right workspace. Absent or unknown reads as USD.
 */
export async function getWorkspaceCurrency(
  workspaceId: string,
  store: Pick<GeneralSettingsStore, 'findUnique'> = rootPrisma.setting
): Promise<string> {
  const row = await store.findUnique({ where: { key: scopeSettingKeyForWorkspace(workspaceId, CURRENCY_KEY) } })
  return parseCurrencySetting(row?.value)
}

/**
 * Records the first currency of a newly created hosted workspace (guessed from its creator's
 * sign-up language), by id because the creating request is scoped to another workspace or none.
 * Never overwrites a currency already chosen. `store` is the creating transaction's setting
 * client, so the seed commits with the workspace.
 */
export async function seedWorkspaceCurrency(
  workspaceId: string,
  currency: string,
  store: GeneralSettingsStore
): Promise<void> {
  const key = scopeSettingKeyForWorkspace(workspaceId, CURRENCY_KEY)
  const existing = await store.findUnique({ where: { key } })
  if (existing?.value) return
  await store.upsert({ where: { key }, create: { key, value: currency }, update: { value: currency } })
}
