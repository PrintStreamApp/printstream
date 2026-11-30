/**
 * Public plugin catalog for the current workspace context.
 *
 * Returns every known plugin annotated with whether it is available in the
 * current platform or workspace. The UI uses this to gate plugin routes
 * and workspace-scoped plugin settings without depending on the privileged admin
 * plugin management API.
 */
import { Router } from 'express'
import { SETTINGS_MANAGE_PERMISSION, text } from '@printstream/shared'
import { annotateRequestAuditLog } from '../lib/audit-logs.js'
import { AUTHENTICATION_REQUIRED_TEXT } from '../lib/authorization.js'
import { assertRequestPermission } from '../lib/authorization.js'
import { blockedPluginsForWorkspace } from '../lib/plugin-plan-gate.js'
import { pluginRegistry } from '../plugin/registry.js'
import { badRequest, forbidden, unauthorized } from '../lib/http-error.js'

export const pluginCatalogRouter = Router()

pluginCatalogRouter.get('/', async (request, response) => {
  if (request.auth.authEnabled && request.auth.actor.type === 'anonymous') {
    throw unauthorized(AUTHENTICATION_REQUIRED_TEXT)
  }

  // Plan-gated plugins (e.g. Pro plugins on a Free workspace) surface as
  // enabled: false so tabs/routes hide, plus planBlocked so the plugin manager
  // can explain why instead of showing a dead toggle.
  const blocked = request.workspace ? await blockedPluginsForWorkspace(request.workspace.id) : null
  const plugins = pluginRegistry.listCatalog(request).map((plugin) =>
    blocked?.has(plugin.name)
      ? { ...plugin, enabled: false, planBlocked: true }
      : plugin
  )
  response.json({ plugins })
})

pluginCatalogRouter.post('/:name/enabled', async (request, response) => {
  if (!request.workspace) {
    throw forbidden(text('error.plugins.switch-workspace-manage-plugins-workspace'))
  }

  assertRequestPermission(request, SETTINGS_MANAGE_PERMISSION)

  if (typeof request.body?.enabled !== 'boolean') {
    throw badRequest(text('error.plugins.expected-enabled-boolean'))
  }

  if (request.body.enabled) {
    const blocked = await blockedPluginsForWorkspace(request.workspace.id)
    if (blocked.has(request.params.name)) {
      throw forbidden(text('error.plugins.plugin-requires-pro-plan'))
    }
  }

  const plugin = await pluginRegistry.setWorkspaceEnabled(
    request.params.name,
    request.workspace.id,
    request.body.enabled,
    request
  )

  annotateRequestAuditLog(request, {
    action: request.body.enabled ? 'enable-plugin' : 'disable-plugin',
    resource: 'plugin',
    summary: `${request.body.enabled ? 'Enabled' : 'Disabled'} plugin ${plugin.name} for this workspace.`,
    metadata: {
      pluginName: plugin.name,
      enabled: request.body.enabled
    }
  })

  response.json({ plugin })
})