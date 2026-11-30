/**
 * Core application settings routes.
 *
 * Mounted at `/api/settings` for shared, installation-wide preferences
 * that the web app can combine with device-local overrides.
 */
import { Router } from 'express'
import { AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION, SETTINGS_MANAGE_PERMISSION, filterPermissionsForWorkspaceContext, updateGeneralSettingsSchema, text } from '@printstream/shared'
import { annotateRequestAuditLog } from '../lib/audit-logs.js'
import { authProviderRegistry } from '../lib/auth-registry.js'
import { broadcastAuthChangedForWorkspace } from '../lib/auth-change-events.js'
import { requestHasPermission } from '../lib/auth-context.js'
import { assertSettingsMutationsAllowed } from '../lib/demo-mode.js'
import { requireRecentUserSession } from '../lib/auth-session.js'
import { assertRequestPermission, AUTHENTICATION_REQUIRED_TEXT, PERMISSION_REQUIRED_TEXT } from '../lib/authorization.js'
import { badRequest, conflict, unauthorized } from '../lib/http-error.js'
import { getGeneralSettings, updateGeneralSettings } from '../lib/general-settings.js'
import { bridgeSessionManager } from '../lib/bridge-session-manager.js'
import { prisma } from '../lib/prisma.js'
import { invalidRequest } from '../lib/validation-error.js'

export const settingsRouter = Router()

settingsRouter.get('/', async (_request, response) => {
  response.json(await getGeneralSettings())
})

settingsRouter.put('/', async (request, response) => {
  assertSettingsMutationsAllowed(request)

  const parsed = updateGeneralSettingsSchema.safeParse(request.body)
  if (!parsed.success) throw invalidRequest(parsed.error)

  if (parsed.data.appTheme !== undefined || parsed.data.unconstrainedWidth !== undefined || parsed.data.landingPage !== undefined || parsed.data.printersDefaultViewId !== undefined || parsed.data.navTabOrder !== undefined || parsed.data.quickStartDismissed !== undefined || parsed.data.language !== undefined) {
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

  if (parsed.data.appTheme === undefined && parsed.data.unconstrainedWidth === undefined && parsed.data.landingPage === undefined && parsed.data.printersDefaultViewId === undefined && parsed.data.navTabOrder === undefined && parsed.data.quickStartDismissed === undefined && parsed.data.supportAccessEnabled === undefined && parsed.data.supportAccessPermissions === undefined && parsed.data.language === undefined) {
    if (!request.auth.authEnabled) {
      throw badRequest(text('error.settings.at-least-one-general-setting'))
    }

    if (!requestHasPermission(request, SETTINGS_MANAGE_PERMISSION) && !requestHasPermission(request, AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION)) {
      throw unauthorized(PERMISSION_REQUIRED_TEXT)
    }
  }

  const updated = await updateGeneralSettings(parsed.data)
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
      ...(parsed.data.language !== undefined ? { language: parsed.data.language } : {})
    }
  })
  response.json(updated)
})