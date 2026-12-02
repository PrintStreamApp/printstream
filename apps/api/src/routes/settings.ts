/**
 * Core application settings routes.
 *
 * Mounted at `/api/settings` for shared, installation-wide preferences
 * that the web app can combine with device-local overrides.
 */
import { Router } from 'express'
import { AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION, SETTINGS_MANAGE_PERMISSION, currencyUsageSchema, filterPermissionsForWorkspaceContext, updateGeneralSettingsSchema, text, type GeneralSettings, type UpdateGeneralSettingsInput } from '@printstream/shared'
import { annotateRequestAuditLog } from '../lib/audit-logs.js'
import { authProviderRegistry } from '../lib/auth-registry.js'
import { broadcastAuthChangedForWorkspace } from '../lib/auth-change-events.js'
import { broadcastGeneralSettingsChanged } from '../lib/ws-resource-events.js'
import { requestHasPermission } from '../lib/auth-context.js'
import { assertSettingsMutationsAllowed } from '../lib/demo-mode.js'
import { requireRecentUserSession } from '../lib/auth-session.js'
import { assertRequestPermission, AUTHENTICATION_REQUIRED_TEXT, PERMISSION_REQUIRED_TEXT } from '../lib/authorization.js'
import { badRequest, conflict, unauthorized } from '../lib/http-error.js'
import { getGeneralSettings, updateGeneralSettings } from '../lib/general-settings.js'
import { bridgeSessionManager } from '../lib/bridge-session-manager.js'
import { prisma } from '../lib/prisma.js'
import { pricedRecordSources } from '../lib/priced-record-registry.js'
import { invalidRequest } from '../lib/validation-error.js'

export const settingsRouter = Router()

settingsRouter.get('/', async (_request, response) => {
  response.json(await getGeneralSettings())
})

/**
 * How many recorded prices a currency change would relabel, so the Currency card asks before
 * saving a change that affects any (and does not ask when none would change). Read-only, but
 * gated like the change itself: only someone who can make it needs the answer.
 */
settingsRouter.get('/currency-usage', async (request, response) => {
  assertRequestPermission(request, SETTINGS_MANAGE_PERMISSION)
  const workspaceId = request.workspace?.id ?? null
  const pricedRecordCount = workspaceId
    ? await pricedRecordSources.countPriced(prisma, workspaceId)
    : 0
  response.json(currencyUsageSchema.parse({ pricedRecordCount }))
})

/**
 * Write a settings update. A currency change also relabels every recorded price in the workspace
 * as the new currency (amounts unchanged), in the same transaction, so the setting and the prices
 * can never disagree. Returns how many prices were relabelled, or null when currency was not part
 * of the update (or there is no workspace, which has no prices).
 */
async function saveGeneralSettings(
  input: UpdateGeneralSettingsInput,
  workspaceId: string | null
): Promise<{ settings: GeneralSettings; relabelledPriceCount: number | null }> {
  if (input.currency === undefined || !workspaceId) {
    return { settings: await updateGeneralSettings(input), relabelledPriceCount: null }
  }
  return await prisma.$transaction(async (tx) => {
    const settings = await updateGeneralSettings(input, tx.setting)
    const relabelledPriceCount = await pricedRecordSources.relabel(tx, workspaceId, settings.currency)
    return { settings, relabelledPriceCount }
  })
}

settingsRouter.put('/', async (request, response) => {
  assertSettingsMutationsAllowed(request)

  const parsed = updateGeneralSettingsSchema.safeParse(request.body)
  if (!parsed.success) throw invalidRequest(parsed.error)

  if (parsed.data.appTheme !== undefined || parsed.data.unconstrainedWidth !== undefined || parsed.data.landingPage !== undefined || parsed.data.printersDefaultViewId !== undefined || parsed.data.navTabOrder !== undefined || parsed.data.quickStartDismissed !== undefined || parsed.data.language !== undefined || parsed.data.currency !== undefined) {
    assertRequestPermission(request, SETTINGS_MANAGE_PERMISSION)
  }

  // A workspace default view must reference a view that actually exists (the
  // prisma client is workspace-scoped, so a foreign workspace's id is unknown
  // here too). `null` clears back to the Overview.
  if (typeof parsed.data.printersDefaultViewId === 'string') {
    const view = await prisma.printerView.findUnique({ where: { id: parsed.data.printersDefaultViewId } })
    if (!view) throw badRequest(text('error.settings.unknown-printer-view-id'))
  }

  if (parsed.data.supportAccessEnabled !== undefined || parsed.data.supportAccessPermissions !== undefined) {
    if (!request.workspace) {
      throw badRequest(text('error.settings.workspace-context-required'))
    }

    assertRequestPermission(request, AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION)

    if (parsed.data.supportAccessPermissions) {
      const visiblePermissions = new Set(filterPermissionsForWorkspaceContext(parsed.data.supportAccessPermissions))
      if (visiblePermissions.size !== parsed.data.supportAccessPermissions.length) {
        throw badRequest(text('error.settings.one-more-support-permissions-not'))
      }
    }

    const workspaceHasAnyEnabledAuthProvider = (await authProviderRegistry.list()).some((provider) => provider.enabled)

    if (workspaceHasAnyEnabledAuthProvider) {
      if (request.auth.actor.type !== 'user') {
        throw unauthorized(AUTHENTICATION_REQUIRED_TEXT)
      }

      await requireRecentUserSession(prisma, request, request.auth.actor.userId)

      if (parsed.data.supportAccessEnabled === false) {
        const enabledWorkspaceAdminCount = await prisma.authUser.count({
          where: {
            workspaceMemberships: {
              some: {
                workspaceId: request.workspace.id,
                loginDisabled: false
              }
            },
            memberships: {
              some: {
                group: {
                  workspaceId: request.workspace.id,
                  key: 'admin'
                }
              }
            }
          }
        })

        if (enabledWorkspaceAdminCount === 0) {
          throw conflict(text('error.settings.at-least-one-enabled-admin'))
        }
      }
    }
  }

  if (parsed.data.appTheme === undefined && parsed.data.unconstrainedWidth === undefined && parsed.data.landingPage === undefined && parsed.data.printersDefaultViewId === undefined && parsed.data.navTabOrder === undefined && parsed.data.quickStartDismissed === undefined && parsed.data.supportAccessEnabled === undefined && parsed.data.supportAccessPermissions === undefined && parsed.data.language === undefined && parsed.data.currency === undefined) {
    if (!request.auth.authEnabled) {
      throw badRequest(text('error.settings.at-least-one-general-setting'))
    }

    if (!requestHasPermission(request, SETTINGS_MANAGE_PERMISSION) && !requestHasPermission(request, AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION)) {
      throw unauthorized(PERMISSION_REQUIRED_TEXT)
    }
  }

  const { settings: updated, relabelledPriceCount } = await saveGeneralSettings(parsed.data, request.workspace?.id ?? null)
  // Other tabs and members hold these settings in a long-lived cache; a stale currency would
  // label prices they save with the old one. The save has committed by now. A workspaceless
  // (platform) save is not broadcast: a null workspace would reach every workspace's sockets.
  if (request.workspace) {
    broadcastGeneralSettingsChanged(request.workspace.id)
  }
  if (parsed.data.language !== undefined && request.workspace) {
    // Connected bridges show their own text (tray, `status`) in the workspace's language.
    bridgeSessionManager.sendToWorkspace(request.workspace.id, {
      type: 'bridge.workspace.language',
      workspaceLanguage: parsed.data.language
    })
  }
  if (parsed.data.supportAccessEnabled !== undefined || parsed.data.supportAccessPermissions !== undefined) {
    broadcastAuthChangedForWorkspace(request.workspace?.id)
  }

  // Record exactly which settings changed. All of these keys are
  // non-secret preferences; booleans are surfaced verbatim and the
  // support-permission list is reduced to a count.
  const changedKeys = Object.keys(parsed.data)
  annotateRequestAuditLog(request, {
    action: 'update-settings',
    resource: 'settings',
    summary: `Updated application settings (${changedKeys.join(', ')}).`,
    metadata: {
      changedKeys,
      ...(parsed.data.appTheme !== undefined ? { appTheme: parsed.data.appTheme } : {}),
      ...(parsed.data.unconstrainedWidth !== undefined ? { unconstrainedWidth: parsed.data.unconstrainedWidth } : {}),
      ...(parsed.data.slicerDeveloperMode !== undefined ? { slicerDeveloperMode: parsed.data.slicerDeveloperMode } : {}),
      ...(parsed.data.landingPage !== undefined ? { landingPage: parsed.data.landingPage } : {}),
      ...(parsed.data.printersDefaultViewId !== undefined ? { printersDefaultViewId: parsed.data.printersDefaultViewId } : {}),
      ...(parsed.data.navTabOrder !== undefined ? { navTabOrderCount: parsed.data.navTabOrder.length } : {}),
      ...(parsed.data.quickStartDismissed !== undefined ? { quickStartDismissed: parsed.data.quickStartDismissed } : {}),
      ...(parsed.data.supportAccessEnabled !== undefined ? { supportAccessEnabled: parsed.data.supportAccessEnabled } : {}),
      ...(parsed.data.supportAccessPermissions !== undefined
        ? { supportAccessPermissionCount: parsed.data.supportAccessPermissions.length }
        : {}),
      ...(parsed.data.editorShowBedModel !== undefined ? { editorShowBedModel: parsed.data.editorShowBedModel } : {}),
      ...(parsed.data.editorSidebarSide !== undefined ? { editorSidebarSide: parsed.data.editorSidebarSide } : {}),
      ...(parsed.data.language !== undefined ? { language: parsed.data.language } : {}),
      ...(parsed.data.currency !== undefined ? { currency: parsed.data.currency } : {}),
      ...(relabelledPriceCount !== null ? { relabelledPriceCount } : {})
    }
  })
  response.json(updated)
})