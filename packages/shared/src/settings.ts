/**
 * Shared general-settings contract for API writes and web preferences.
 *
 * Defaults describe stored workspace or platform settings. Readers may layer device preferences on top, and
 * the legacy landing-page values remain accepted so older saved settings still load.
 */
import { z } from 'zod'
import { permissionSchema } from './permissions.js'
import { DEFAULT_LOCALE, localeSchema, type Locale } from './locales.js'
import { validationMessage } from './messages/validation.js'
import { DEFAULT_CURRENCY, currencyCodeSchema } from './currency.js'

const uniquePermissionArraySchema = z.array(permissionSchema).refine(
  (permissions) => new Set(permissions).size === permissions.length,
  validationMessage('validation.auth.permissions-unique')
)

export const appThemeSettingSchema = z.enum([
  'default',
  'aurora',
  'graphite-green',
  'graphite-sky',
  'graphite-violet',
  'graphite-rose',
  'slate',
  'code-dark'
])
const appLandingPagePathSchema = z.string().regex(/^\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/, validationMessage('validation.settings.landing-page-path'))
const legacyAppLandingPageSettingSchema = z.enum(['printers', 'library', 'jobs', 'stats', 'settings']).transform((value) => `/${value}`)
export const DEFAULT_APP_LANDING_PAGE = '/printers'
export const appLandingPageSettingSchema = z.union([appLandingPagePathSchema, legacyAppLandingPageSettingSchema])

export type AppThemeSetting = z.infer<typeof appThemeSettingSchema>
export type AppLandingPageSetting = z.infer<typeof appLandingPageSettingSchema>

/**
 * Ordered list of primary nav-tab values (app-relative paths like `/printers`).
 * Empty means "use the built-in default order". Unknown/unavailable values are
 * ignored, and available tabs missing from the list fall back to the default
 * position, so the order survives plugins being enabled/disabled.
 */
const navTabOrderSchema = z.array(z.string()).default([])

/** Which side of the 3D viewport the model studio's settings/objects panel sits on. */
export const editorSidebarSideSchema = z.enum(['left', 'right'])
export type EditorSidebarSideSetting = z.infer<typeof editorSidebarSideSchema>

/**
 * Shared application-level settings exposed by the core API.
 *
 * `unconstrainedWidth` removes the shell's desktop max-width cap so the
 * app can expand to the full viewport width.
 * `slicerDeveloperMode` reveals BambuStudio's developer-mode (`develop`-tier)
 * options in the process-settings editor; it is the workspace-wide default that
 * a per-device override (browser localStorage) can shadow.
 * `landingPage` controls which workspace page opens first when the app enters a
 * workspace, a core page, an enabled plugin page, or a saved printer view's
 * `/printers/views/<id>` address (see the web's `lib/printerViewRoutes.ts`).
 * `printersDefaultViewId` is the saved printer view the bare `/printers` address
 * opens with (`null` = the built-in Overview). Like the editor viewport
 * preferences it is a workspace-wide default that a per-device override (browser
 * localStorage) can shadow: see the web's `lib/printerViewDefaults.ts`. A
 * stored id whose view was since deleted is treated as Overview by readers; the
 * API clears it when the referenced view is deleted.
 * `quickStartDismissed` hides the Get started page once a workspace is set up;
 * until then that page is the workspace's default landing page.
 * `supportAccessEnabled` allows support users to enter the current workspace.
 * `supportAccessPermissions` controls what non-bypass support users can do.
 * `editorShowBedModel` and `editorSidebarSide` are the model studio's viewport
 * preferences. Like `slicerDeveloperMode` these are workspace-wide DEFAULTS that a
 * per-device override (browser localStorage) can shadow, a workspace can set the
 * house style while a given machine still differs (e.g. a left-handed layout, or a
 * weak GPU skipping the modelled plate).
 * `language` is the workspace's language for everyone in it: the interface, email and
 * notifications (audit entries stay in English, as recorded). `null` is "Use system language": each viewer's
 * browser picks the interface language, and outgoing messages use `messageLanguage`.
 * `messageLanguage` is the language those messages use while `language` is null: the
 * creator's browser language, recorded when a hosted workspace is created from the account
 * page, else null (English). It is never set by the settings form.
 * `currency` is the workspace's ISO 4217 currency for spool prices and cost estimates
 * (`currency.ts`); absent reads as USD. Changing it relabels every priced spool, amounts unchanged.
 */
export const generalSettingsSchema = z.object({
  appTheme: appThemeSettingSchema.default('default'),
  unconstrainedWidth: z.boolean().default(false),
  slicerDeveloperMode: z.boolean().default(false),
  landingPage: appLandingPageSettingSchema.default(DEFAULT_APP_LANDING_PAGE),
  printersDefaultViewId: z.string().min(1).nullable().default(null),
  navTabOrder: navTabOrderSchema,
  quickStartDismissed: z.boolean().default(false),
  supportAccessEnabled: z.boolean().default(true),
  supportAccessPermissions: uniquePermissionArraySchema.default([]),
  editorShowBedModel: z.boolean().default(true),
  editorSidebarSide: editorSidebarSideSchema.default('right'),
  language: localeSchema.nullable().default(null),
  messageLanguage: localeSchema.nullable().default(null),
  // Validated where it is stored (`parseCurrencySetting`); not re-checked here, because the
  // browser's currency list can lack a code the server accepted.
  currency: z.string().default(DEFAULT_CURRENCY)
})

export type GeneralSettings = z.infer<typeof generalSettingsSchema>

export const updateGeneralSettingsSchema = z.object({
  appTheme: appThemeSettingSchema.optional(),
  unconstrainedWidth: z.boolean().optional(),
  slicerDeveloperMode: z.boolean().optional(),
  landingPage: appLandingPageSettingSchema.optional(),
  printersDefaultViewId: z.string().min(1).nullable().optional(),
  navTabOrder: z.array(z.string()).optional(),
  quickStartDismissed: z.boolean().optional(),
  supportAccessEnabled: z.boolean().optional(),
  supportAccessPermissions: uniquePermissionArraySchema.optional(),
  editorShowBedModel: z.boolean().optional(),
  editorSidebarSide: editorSidebarSideSchema.optional(),
  language: localeSchema.nullable().optional(),
  currency: currencyCodeSchema.optional()
}).refine(
  (value) => value.language !== undefined || value.currency !== undefined || value.appTheme !== undefined || value.unconstrainedWidth !== undefined || value.slicerDeveloperMode !== undefined || value.landingPage !== undefined || value.printersDefaultViewId !== undefined || value.navTabOrder !== undefined || value.quickStartDismissed !== undefined || value.supportAccessEnabled !== undefined || value.supportAccessPermissions !== undefined || value.editorShowBedModel !== undefined || value.editorSidebarSide !== undefined,
  validationMessage('validation.settings.general-update-empty')
)

export type UpdateGeneralSettingsInput = z.infer<typeof updateGeneralSettingsSchema>

/**
 * The language a workspace's outgoing messages (email, notifications) use: its chosen language,
 * else the language captured at sign-up, else English.
 */
export function workspaceMessageLocale(settings: Pick<GeneralSettings, 'language' | 'messageLanguage'>): Locale {
  return settings.language ?? settings.messageLanguage ?? DEFAULT_LOCALE
}
