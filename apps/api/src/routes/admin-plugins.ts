/**
 * Plugin admin routes. Lists installed plugins, installs/uninstalls
 * them, toggles them on/off, and exposes their persisted settings for
 * the management UI.
 *
 * Mounted at `/api/admin/plugins`. Kept off `/api/plugins/...` so it
 * can never collide with a plugin's own sub-router namespace.
 *
 * Two install flows coexist:
 * - Built-in plugins live in code; `POST /:name/install` flips their
 *   enabled flag back on after a previous uninstall.
 * - External plugins arrive as zip uploads via `POST /upload` and are
 *   tracked in the `Plugin` table.
 */
import { Router } from 'express'
import type { NextFunction, Request, Response } from 'express'
import { PLUGINS_MANAGE_PERMISSION, updateWorkspacePluginAvailabilitySchema, text } from '@printstream/shared'
import multer from 'multer'
import os from 'node:os'
import path from 'node:path'
import { rm } from 'node:fs/promises'
import { z } from 'zod'
import { isSelfHostedDeployment } from '../lib/deployment-mode.js'
import { pluginRegistry } from '../plugin/registry.js'
import {
  PluginInstallError,
  installPluginFromArchive,
  uninstallExternalPlugin
} from '../plugin/installer.js'
import { annotateRequestAuditLog } from '../lib/audit-logs.js'
import { createMultipartUpload } from '../lib/multipart-upload.js'
import { requireRouteParam, singleUploadWithLimit } from '../lib/request-helpers.js'
import { assertRequestPermission } from '../lib/authorization.js'
import { assertFileUploadsAllowed } from '../lib/demo-mode.js'
import { badRequest, forbidden, HttpError, notFound } from '../lib/http-error.js'
import { broadcastPluginsChanged } from '../lib/ws-resource-events.js'
import { invalidRequest } from '../lib/validation-error.js'

export const adminPluginsRouter = Router()
adminPluginsRouter.use((request, _response, next) => {
  try {
    assertRequestPermission(request, PLUGINS_MANAGE_PERMISSION)
    if (request.workspace) {
      throw forbidden(text('error.plugins.switch-platform-workspace-manage-plugin'))
    }
    next()
  } catch (error) {
    next(error)
  }
})

/** Cap upload size so a malicious archive cannot fill the disk. */
const MAX_PLUGIN_ARCHIVE_BYTES = 16 * 1024 * 1024

const upload = createMultipartUpload({
  storage: multer.diskStorage({
    destination: os.tmpdir(),
    filename: (_request, file, callback) => {
      const safe = file.originalname.replace(/[^a-z0-9._-]/gi, '_')
      callback(null, `bambu-plugin-${Date.now()}-${safe}`)
    }
  }),
  maxFileBytes: MAX_PLUGIN_ARCHIVE_BYTES
})

const uploadArchive = singleUploadWithLimit({
  upload,
  field: 'package',
  maxBytes: MAX_PLUGIN_ARCHIVE_BYTES,
  onLimitExceeded: (maxBytes) =>
    new HttpError(413, text('error.uploads.file-too-large', { limit: Math.round(maxBytes / (1024 * 1024)) })),
  onMulterError: (error) => new HttpError(400, error.message)
})

function requireFileUploadsAllowed(_request: Request, _response: Response, next: NextFunction): void {
  try {
    assertFileUploadsAllowed(_request)
    next()
  } catch (error) {
    next(error)
  }
}

adminPluginsRouter.get('/', (_request, response) => {
  response.json({ plugins: pluginRegistry.list() })
})

const enabledSchema = z.object({ enabled: z.boolean() })

adminPluginsRouter.post('/:name/enabled', async (request, response) => {
  const parsed = enabledSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest(text('error.plugins.expected-enabled-boolean'))
  const existing = pluginRegistry.get(request.params.name)
  if (!existing) throw notFound(text('error.plugins.plugin-not-found'))
  if (!existing.installed) throw badRequest(text('error.plugins.plugin-not-installed'))
  const info = await pluginRegistry.setEnabled(request.params.name, parsed.data.enabled)
  annotateRequestAuditLog(request, {
    action: parsed.data.enabled ? 'enable-plugin' : 'disable-plugin',
    resource: 'plugin',
    summary: `${parsed.data.enabled ? 'Enabled' : 'Disabled'} plugin ${existing.name}.`,
    metadata: {
      pluginName: existing.name,
      enabled: parsed.data.enabled
    }
  })
  response.json({ plugin: info })
})

adminPluginsRouter.post('/:name/platform-enabled', async (request, response) => {
  if (typeof request.body?.enabled !== 'boolean') {
    throw badRequest(text('error.plugins.expected-enabled-boolean'))
  }
  const existing = pluginRegistry.get(request.params.name)
  if (!existing) throw notFound(text('error.plugins.plugin-not-found'))
  try {
    const info = await pluginRegistry.setPlatformEnabled(request.params.name, request.body.enabled)
    annotateRequestAuditLog(request, {
      action: request.body.enabled ? 'enable-plugin-platform' : 'disable-plugin-platform',
      resource: 'plugin',
      summary: `${request.body.enabled ? 'Enabled' : 'Disabled'} plugin ${existing.name} for the platform workspace.`,
      metadata: {
        pluginName: existing.name,
        enabled: request.body.enabled
      }
    })
    response.json({ plugin: info })
  } catch (error) {
    throw badRequest(error instanceof Error ? error.message : text('error.plugins.could-not-update'))
  }
})

adminPluginsRouter.post('/:name/install', requireSelfHostedPluginAdministration, async (request, response) => {
  const name = requireRouteParam(request.params.name, 'name')
  const existing = pluginRegistry.get(name)
  if (!existing) throw notFound(text('error.plugins.plugin-not-found'))
  if (existing.source !== 'builtin') {
    throw badRequest(text('error.plugins.external-plugins-installed-via-upload'))
  }
  const info = await pluginRegistry.install(name)
  annotateRequestAuditLog(request, {
    action: 'install-plugin',
    resource: 'plugin',
    summary: `Installed plugin ${existing.name}.`,
    metadata: {
      pluginName: existing.name
    }
  })
  response.json({ plugin: info })
})

adminPluginsRouter.post('/:name/uninstall', requireSelfHostedPluginAdministration, async (request, response) => {
  const name = requireRouteParam(request.params.name, 'name')
  const existing = pluginRegistry.get(name)
  if (!existing) throw notFound(text('error.plugins.plugin-not-found'))
  // Destructive: the HTTP verb is POST, but this removes the plugin.
  annotateRequestAuditLog(request, {
    action: 'uninstall-plugin',
    resource: 'plugin',
    summary: `Uninstalled plugin ${existing.name}.`,
    metadata: {
      pluginName: existing.name,
      source: existing.source
    }
  })
  if (existing.source === 'builtin') {
    const info = await pluginRegistry.uninstall(name)
    response.json({ plugin: info })
    return
  }
  await uninstallExternalPlugin(name)
  response.json({ plugin: null })
})

adminPluginsRouter.put('/:name/workspace-availability', async (request, response) => {
  const parsed = updateWorkspacePluginAvailabilitySchema.safeParse(request.body)
  if (!parsed.success) throw invalidRequest(parsed.error)

  const info = await pluginRegistry.setWorkspaceAvailability(request.params.name, parsed.data)
  annotateRequestAuditLog(request, {
    action: 'update-plugin-workspace-availability',
    resource: 'plugin',
    summary: `Updated workspace availability for plugin ${info.name} (allowed=${parsed.data.allowed}, enabled by default=${parsed.data.enabledByDefault}).`,
    metadata: {
      pluginName: info.name,
      allowed: parsed.data.allowed,
      enabledByDefault: parsed.data.enabledByDefault
    }
  })
  response.json({ plugin: info })
})

/**
 * External plugin installs are a self-hosted capability only: on the hosted
 * cloud every plugin ships with the codebase, and operator-uploaded code must
 * not run in the multi-workspace deployment. Exported with an injectable check
 * so both branches stay testable regardless of the test run's SELF_HOSTED.
 */
/**
 * Install/uninstall (like uploads below) are self-hosted operations: hosted
 * deployments manage plugins purely with the enable toggles, so the plugin
 * set always matches the shipped codebase.
 */
function requireSelfHostedPluginAdministration(_request: Request, _response: Response, next: NextFunction): void {
  if (!isSelfHostedDeployment()) {
    next(forbidden(text('error.plugins.plugin-install-uninstall-only-available')))
    return
  }
  next()
}

export function createSelfHostedPluginUploadGuard(isSelfHosted: () => boolean) {
  return function requireSelfHostedPluginUploads(_request: Request, _response: Response, next: NextFunction): void {
    if (!isSelfHosted()) {
      next(forbidden(text('error.plugins.plugin-uploads-only-available-self')))
      return
    }
    next()
  }
}

// Demo gate first so demo visitors get the demo-specific message.
adminPluginsRouter.post('/upload', requireFileUploadsAllowed, createSelfHostedPluginUploadGuard(isSelfHostedDeployment), uploadArchive, async (request, response) => {
  if (!request.file) throw badRequest(text('validation.request-invalid'))
  const tmpPath = path.resolve(request.file.path)
  try {
    const manifest = await installPluginFromArchive(tmpPath)
    const info = pluginRegistry.get(manifest.name)
    annotateRequestAuditLog(request, {
      action: 'upload-plugin',
      resource: 'plugin',
      summary: `Installed uploaded plugin ${manifest.name}.`,
      metadata: {
        pluginName: manifest.name,
        ...(manifest.version ? { pluginVersion: manifest.version } : {})
      }
    })
    broadcastPluginsChanged()
    response.status(201).json({ plugin: info })
  } catch (error) {
    if (error instanceof PluginInstallError) {
      response.status(error.statusCode).json({ error: error.message })
      return
    }
    throw error
  } finally {
    await rm(tmpPath, { force: true })
  }
})

adminPluginsRouter.get('/:name/settings', async (request, response) => {
  if (!pluginRegistry.get(request.params.name)) throw notFound(text('error.plugins.plugin-not-found'))
  const settings = await pluginRegistry.listSettings(request.params.name)
  response.json({ settings })
})
