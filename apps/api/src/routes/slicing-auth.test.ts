process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { afterEach, test } from 'node:test'
import express from 'express'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import yazl from 'yazl'
import {
  JOBS_VIEW_PERMISSION,
  LIBRARY_VIEW_PERMISSION,
  setPortableMachineBedAsset
} from '@printstream/shared'
import type { RequestAuthContext } from '../lib/auth-context.js'
import { HttpError } from '../lib/http-error.js'
import { savePrintJobThumbnail } from '../lib/print-job-thumbnails.js'
import { prisma, rootPrisma } from '../lib/prisma.js'
import { type RequestWorkspaceSummary } from '../lib/workspace-context.js'
import { slicingJobs } from '../lib/slicing-jobs.js'
import { slicingRouter } from './slicing.js'

const TEST_WORKSPACE = { id: 'workspace-1', slug: 'workspace-1', name: 'Workspace 1' } as const

const originalGetThumbnailInfo = slicingJobs.getThumbnailInfo
const originalSetThumbnailPath = slicingJobs.setThumbnailPath
const originalSettingFindUnique = rootPrisma.setting.findUnique

afterEach(() => {
  slicingJobs.getThumbnailInfo = originalGetThumbnailInfo
  slicingJobs.setThumbnailPath = originalSetThumbnailPath
  rootPrisma.setting.findUnique = originalSettingFindUnique
})

test('custom bed assets cannot be read through another workspace', async () => {
  const profileId = 'custom:workspace-one-printer'
  const profileContent = setPortableMachineBedAsset({}, 'texture', {
    name: 'private-bed.svg',
    bytes: new TextEncoder().encode('<svg/>')
  })
  const storedProfiles = JSON.stringify([{
    id: profileId,
    kind: 'machine',
    name: 'Workspace One Printer',
    content: JSON.stringify(profileContent),
    updatedAt: '2026-09-13T00:00:00.000Z'
  }])

  rootPrisma.setting.findUnique = (async (args) => args.where.key === 'workspace.slicing.profiles.workspace-1'
    ? { key: args.where.key, value: storedProfiles }
    : null) as typeof rootPrisma.setting.findUnique

  const auth: RequestAuthContext = {
    authEnabled: true,
    actor: { type: 'user', userId: 'user-1' },
    permissions: [LIBRARY_VIEW_PERMISSION],
    runtimePolicy: { demoMode: false }
  }
  await withSlicingApp({ auth, workspace: TEST_WORKSPACE }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/slicing/bed-texture?machineProfileId=${encodeURIComponent(profileId)}`)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), '<svg/>')
  })
  await withSlicingApp({
    auth,
    workspace: { id: 'workspace-2', slug: 'workspace-2', name: 'Workspace 2' }
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/slicing/bed-texture?machineProfileId=${encodeURIComponent(profileId)}`)
    assert.equal(response.status, 404)
  })
})

test('slicing job thumbnail route serves persisted thumbnails for authorized workspaces', async () => {
  const thumbnailPath = await savePrintJobThumbnail('slicing-job-1', Buffer.from('png'))
  slicingJobs.getThumbnailInfo = (() => ({
    thumbnailPath,
    sourceFileId: 'source-1',
    outputFileId: 'output-1',
    plate: 1
  })) as typeof slicingJobs.getThumbnailInfo
  slicingJobs.setThumbnailPath = (() => undefined) as typeof slicingJobs.setThumbnailPath

  await withSlicingApp({
    auth: {
      authEnabled: true,
      actor: { type: 'user', userId: 'user-1' },
      permissions: [JOBS_VIEW_PERMISSION],
      runtimePolicy: { demoMode: false }
    },
    workspace: TEST_WORKSPACE
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/slicing/jobs/slicing-job-1/thumbnail`)

    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'image/png')
    assert.equal(Buffer.from(await response.arrayBuffer()).toString(), 'png')
  })
})

/** Write a 3MF holding only the project settings the resolve routes read. */
async function writeProject(dir: string, name: string, settings: Record<string, unknown>): Promise<string> {
  const filePath = path.join(dir, name)
  const zip = new yazl.ZipFile()
  zip.addBuffer(Buffer.from(JSON.stringify(settings)), 'Metadata/project_settings.config')
  zip.end()
  await pipeline(zip.outputStream, createWriteStream(filePath))
  return filePath
}

test('a project preset is resolved from the version asked for, never from another one', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'printstream-preset-version-'))
  const originalFileFindUnique = prisma.libraryFile.findUnique
  const originalVersionFindFirst = prisma.libraryFileVersion.findFirst
  try {
    const current = await writeProject(dir, 'current.3mf', { wall_loops: '6', filament_type: ['PLA'], nozzle_temperature: ['220'] })
    const archived = await writeProject(dir, 'archived.3mf', { wall_loops: '2', filament_type: ['PLA'], nozzle_temperature: ['190'] })
    const archivedAt = '2026-12-01T00:00:00.000Z'
    prisma.libraryFile.findUnique = (async () => ({
      id: 'file-1', name: 'Case.3mf', ownerBridgeId: null, storedPath: current, uploadedAt: new Date('2026-12-30T00:00:00.000Z')
    })) as unknown as typeof prisma.libraryFile.findUnique
    prisma.libraryFileVersion.findFirst = (async (args: { where: { uploadedAt: Date } }) => (
      args.where.uploadedAt.toISOString() === archivedAt ? { name: 'Case.3mf', ownerBridgeId: null, storedPath: archived } : null
    )) as unknown as typeof prisma.libraryFileVersion.findFirst

    await withSlicingApp({
      auth: {
        authEnabled: true,
        actor: { type: 'user', userId: 'user-1' },
        permissions: [LIBRARY_VIEW_PERMISSION],
        runtimePolicy: { demoMode: false }
      },
      workspace: TEST_WORKSPACE
    }, async (baseUrl) => {
      const resolve = async (route: string, body: Record<string, unknown>) => await fetch(`${baseUrl}/api/slicing/profiles/${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceFileId: 'file-1', ...body })
      })
      const configOf = async (response: Response) => ((await response.json()) as { config: Record<string, unknown> }).config
      const process = { processProfileId: 'project:process:Mine' }
      const filament = { filamentProfileId: 'project:filament:Mine', projectFilamentId: 1 }

      assert.equal((await configOf(await resolve('resolve-process', process))).wall_loops, '6')
      assert.equal((await configOf(await resolve('resolve-process', { ...process, sourceFileUploadedAt: archivedAt }))).wall_loops, '2')
      assert.deepEqual([(await configOf(await resolve('resolve-filament', filament))).nozzle_temperature].flat(), ['220'])
      assert.deepEqual([(await configOf(await resolve('resolve-filament', { ...filament, sourceFileUploadedAt: archivedAt }))).nozzle_temperature].flat(), ['190'])

      // A version that is gone is an error, not a reason to answer from the current one.
      const missing = await resolve('resolve-process', { ...process, sourceFileUploadedAt: '2026-11-01T00:00:00.000Z' })
      assert.equal(missing.status, 404)
    })
  } finally {
    prisma.libraryFile.findUnique = originalFileFindUnique
    prisma.libraryFileVersion.findFirst = originalVersionFindFirst
    await rm(dir, { recursive: true, force: true })
  }
})

async function withSlicingApp(
  input: { auth: RequestAuthContext; workspace?: RequestWorkspaceSummary | null },
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = express()
  app.use(express.json())
  app.use((request, _response, next) => {
    request.auth = input.auth
    request.workspace = input.workspace ?? null
    next()
  })
  app.use('/api/slicing', slicingRouter)
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    if (error instanceof HttpError) {
      response.status(error.statusCode).json({ error: error.message })
      return
    }
    response.status(500).json({ error: 'Internal server error' })
  })

  const server = await listen(app)
  const address = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${address.port}`
  try {
    await run(baseUrl)
  } finally {
    await close(server)
  }
}

function listen(app: express.Express): Promise<Server> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server))
  })
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }
      resolve()
    })
  })
}
