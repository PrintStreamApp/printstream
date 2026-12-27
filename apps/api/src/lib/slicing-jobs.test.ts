process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import { createWriteStream } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'
import type { CreateSlicingJob, SlicingOutputLine } from '@printstream/shared'
import yazl from 'yazl'
import { readPrintJobThumbnail, savePrintJobThumbnail } from './print-job-thumbnails.js'
import { HttpError } from './http-error.js'
import { prisma } from './prisma.js'
import { SlicerServiceError, slicerClient, type SlicerCapabilities } from './slicer-client.js'
import { SlicingJobs, resolveSlicingSourcePath, type AuthorSliceSettings, type PersistSlicedArtifact, type ResolveSlicingSource } from './slicing-jobs.js'

// These suites slice from fixture paths that don't exist on disk and mock the
// slicer, so use the persisted path as-is rather than re-resolving from the DB.
// (Re-resolution itself is covered by the resolveSlicingSourcePath tests.)
const passthroughResolveSource: ResolveSlicingSource = async ({ sourcePath }) => sourcePath

// The settings-authoring step reaches the slicer's profile resolver and the workspace's stored
// presets, neither of which exists here. Its own behaviour is covered by
// slice-settings-authoring.test.ts; returning null is the "nothing to author" path, so the chain
// slices the file it already had. The test below drives the authored path explicitly.
const noAuthoring: AuthorSliceSettings = async () => null

const originalIsConfigured = slicerClient.isConfigured
const originalRun = slicerClient.run
const originalProgress = slicerClient.progress
const originalPreparedSlicingSourceFindFirst = prisma.preparedSlicingSource.findFirst
const originalConsoleInfo = console.info
const originalConsoleWarn = console.warn
const originalConsoleError = console.error
const originalConsoleDebug = console.debug

afterEach(() => {
  slicerClient.isConfigured = originalIsConfigured
  slicerClient.run = originalRun
  slicerClient.progress = originalProgress
  prisma.preparedSlicingSource.findFirst = originalPreparedSlicingSourceFindFirst
  console.info = originalConsoleInfo
  console.warn = originalConsoleWarn
  console.error = originalConsoleError
  console.debug = originalConsoleDebug
})

test('resolveSlicingSourcePath returns the persisted path when it still exists', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'printstream-slice-source-'))
  try {
    const sourcePath = path.join(dir, 'source.3mf')
    await writeFile(sourcePath, Buffer.from('3mf bytes'))
    const resolved = await resolveSlicingSourcePath({ sourceFileId: 'file-1', sourcePath, workspaceId: 'ws-1' })
    // The cached copy exists, so it is used as-is without any library re-fetch.
    assert.equal(resolved, sourcePath)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an unchanged hidden slice is ready from cache without occupying the slicer', async () => {
  let runCalls = 0
  let lookupCalls = 0
  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.run = (async () => {
    runCalls += 1
    throw new Error('the slicer must not run on a cache hit')
  }) as typeof slicerClient.run

  const sourceTag = { id: 'source-tag', entityKind: 'file' as const, name: 'Original', group: '', color: '#123456' }
  const jobs = new SlicingJobs({
    resolveSource: passthroughResolveSource,
    authorSliceSettings: noAuthoring,
    persistThumbnail: async () => null,
    resolveSlicerCapabilities: async () => makeCacheCapabilities(),
    lookupResultCache: async (input) => {
      assert.deepEqual(JSON.parse(input.sourceTagSnapshotJson!), { tags: [sourceTag], spoolIds: [] })
      lookupCalls += 1
      return {
        cacheKey: 'cache-key',
        hit: {
          outputFileId: 'fresh-cache-output',
          outputFileName: 'part.gcode.3mf',
          slicerName: 'Bambu Studio',
          metadata: { estimatedPrintTimeSeconds: 90 }
        }
      }
    }
  })

  const job = jobs.enqueue({
    tagSnapshot: [sourceTag],
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: 'bridge-1',
    request: { ...makeRequest(), hiddenOutput: true, slicerTargetId: 'bambu-studio' }
  })

  await waitFor(() => {
    const current = jobs.get('workspace-1', job.id)
    assert.equal(current.status, 'ready')
    assert.equal(current.outputFileId, 'fresh-cache-output')
    assert.equal(current.outputFileName, 'part.gcode.3mf')
    assert.deepEqual(current.metadata, { estimatedPrintTimeSeconds: 90 })
    assert.equal(current.output.at(-1)?.text, 'Slicing complete')
  })
  assert.equal(lookupCalls, 1)
  assert.equal(runCalls, 0)
})

test('a missing browser-prepared cache re-resolves only a same-workspace hidden snapshot', async () => {
  let where: Record<string, unknown> | undefined
  prisma.preparedSlicingSource.findFirst = ((async (args: { where: Record<string, unknown> }) => {
    where = args.where
    return null
  }) as unknown) as typeof prisma.preparedSlicingSource.findFirst

  await assert.rejects(
    resolveSlicingSourcePath({
      sourceFileId: 'original-project',
      sourcePath: path.join(tmpdir(), `missing-prepared-${Date.now()}.3mf`),
      workspaceId: 'workspace-1',
      contentBase: { fileId: 'configuration-base', versionId: 'version-opened' },
      preparedSource: { id: 'prepared-proof', contractVersion: 1 }
    }),
    /browser-prepared project.*no longer available/
  )
  assert.deepEqual(where, {
    id: 'prepared-proof',
    workspaceId: 'workspace-1',
    sourceFileId: 'original-project',
    configurationBaseFileId: 'configuration-base',
    configurationBaseVersionId: 'version-opened',
    contractVersion: 1,
    libraryFile: {
      workspaceId: 'workspace-1',
      deletedAt: null,
      hidden: true,
      origin: 'snapshot',
      snapshotKey: { not: null }
    }
  })
})

test('slicing jobs surface live slicer output before the run finishes', async () => {
  const jobs = new SlicingJobs({ resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
  let releaseRun: (() => void) | undefined
  const runReleased = new Promise<void>((resolve) => {
    releaseRun = resolve
  })
  let progressCalls = 0

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => {
    progressCalls += 1
    if (progressCalls < 2) return { kind: 'output', lines: [] }
    return { kind: 'output', lines: [makeOutput('stdout', 'Processing layer 12/248')] }
  }) as typeof slicerClient.progress
  slicerClient.run = (async () => {
    await runReleased
    throw new SlicerServiceError('Slicing failed', [])
  }) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    request: makeRequest()
  })

  await waitFor(async () => {
    const current = jobs.get('workspace-1', job.id)
    assert.equal(current.status, 'slicing')
    assert.equal(current.output.some((entry) => entry.text === 'Processing layer 12/248'), true)
  })

  if (releaseRun) releaseRun()

  await waitFor(async () => {
    const current = jobs.get('workspace-1', job.id)
    assert.equal(current.status, 'failed')
    assert.equal(current.error, 'Slicing failed')
  })
})

test('slicing jobs log lifecycle changes and CLI output lines', async () => {
  const jobs = new SlicingJobs({ resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
  const logged: string[] = []
  let releaseRun: (() => void) | undefined
  const runReleased = new Promise<void>((resolve) => {
    releaseRun = resolve
  })

  console.info = ((...args: unknown[]) => { logged.push(args.join(' ')) }) as typeof console.info
  console.warn = ((...args: unknown[]) => { logged.push(args.join(' ')) }) as typeof console.warn
  console.error = ((...args: unknown[]) => { logged.push(args.join(' ')) }) as typeof console.error
  console.debug = ((...args: unknown[]) => { logged.push(args.join(' ')) }) as typeof console.debug

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'output', lines: [
    makeOutput('stdout', 'Processing layer 12/248'),
    makeOutput('stderr', 'warning: unsupported seam hint')
  ] })) as typeof slicerClient.progress
  slicerClient.run = (async () => {
    await runReleased
    throw new SlicerServiceError('Slicing failed', [])
  }) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    request: makeRequest()
  })

  await waitFor(async () => {
    assert.equal(logged.some((entry) => entry.includes(`[slicing:${job.id}] Queued slicing job`)), true)
    assert.equal(logged.some((entry) => entry.includes('Processing layer 12/248')), true)
    assert.equal(logged.some((entry) => entry.includes('warning: unsupported seam hint')), true)
  })

  if (releaseRun) releaseRun()

  await waitFor(async () => {
    assert.equal(logged.some((entry) => entry.includes('failed: Slicing failed')), true)
  })
})

test('slicing jobs emit elapsed-time heartbeats when live output is unavailable', async () => {
  const jobs = new SlicingJobs({ progressPollIntervalMs: 10, progressHeartbeatIntervalMs: 20, resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
  let releaseRun: (() => void) | undefined
  const runReleased = new Promise<void>((resolve) => {
    releaseRun = resolve
  })

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => {
    await runReleased
    throw new SlicerServiceError('Slicing failed', [])
  }) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    request: makeRequest()
  })

  await waitFor(async () => {
    const current = jobs.get('workspace-1', job.id)
    assert.equal(current.output.some((entry) => entry.text.includes('Slicing...')), true)
  })

  // The elapsed time travels as seconds too, so the web can write it the reader's way.
  const heartbeat = jobs.get('workspace-1', job.id).output.find((entry) => entry.messageText?.key === 'slicing.progress.heartbeat')
  assert.equal(typeof heartbeat?.messageText?.params?.elapsedSeconds, 'number')

  if (releaseRun) releaseRun()

  await waitFor(async () => {
    const current = jobs.get('workspace-1', job.id)
    assert.equal(current.status, 'failed')
  })
})

test('a slice the slicer stops acknowledging fails with the real reason, not a hang or a cancel', async () => {
  // The scenario this exists for: the slicer service restarts mid-slice. Its POST can sit
  // half-open until the 30-minute ceiling, so the progress channel is the only prompt signal,
  // and it used to be discarded while the job kept claiming it was slicing.
  const jobs = new SlicingJobs({
    progressPollIntervalMs: 5,
    progressHeartbeatIntervalMs: 10,
    lostUnknownGraceMs: 20,
    resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring
  })
  let aborted: AbortSignal | undefined

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  // The instance is up and has never heard of this job.
  slicerClient.progress = (async () => ({ kind: 'unknown' })) as typeof slicerClient.progress
  slicerClient.run = ((async (input: { signal?: AbortSignal }) => {
    aborted = input.signal
    // Never resolves on its own, only the watchdog's abort can end this slice, which is the
    // half-open socket the ceiling would otherwise cover for.
    // The watchdog can fire before the request starts when the machine is busy, and an abort that
    // has already happened sends no event. Like the real request, this must end at once then: a
    // slice that never ends holds the only slot and fails every test after it.
    if (!input.signal?.aborted) {
      await new Promise<void>((resolve) => input.signal?.addEventListener('abort', () => resolve(), { once: true }))
    }
    throw new Error('The operation was aborted')
  })) as unknown as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    request: makeRequest()
  })

  await waitFor(async () => {
    const current = jobs.get('workspace-1', job.id)
    assert.equal(current.status, 'failed')
  })
  const finished = jobs.get('workspace-1', job.id)
  assert.notEqual(finished.status, 'cancelled', 'a lost slice must not be blamed on the user')
  assert.match(finished.error ?? '', /slicer restarted/i)
  assert.deepEqual(finished.errorText, { key: 'slicing.progress.lost-restarted' })
  assert.equal(aborted?.aborted, true, 'the slice request itself must be aborted, not left running')
  // The heartbeat must never have claimed progress while the slicer was disowning the job.
  assert.equal(finished.output.some((entry) => entry.text.includes('Slicing...')), false)
  assert.equal(finished.output.some((entry) => entry.text.includes('no longer tracking this job')), true)
  // Heartbeats carry catalog text the web classifies by key, beside their unchanged English.
  assert.equal(finished.output.some((entry) => entry.messageText?.key === 'slicing.progress.heartbeat-untracked'), true)
})

test('a slicer client refusal it worded itself becomes the job\'s catalog error text', async () => {
  const refusals = [
    new SlicerServiceError({ key: 'error.slicing.service-returned-status', params: { status: 502 } }, []),
    new HttpError(503, { key: 'error.slicing.slicer-service-not-configured' })
  ]

  for (const refusal of refusals) {
    const jobs = new SlicingJobs({ progressPollIntervalMs: 10, progressHeartbeatIntervalMs: 20, resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
    slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
    slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
    slicerClient.run = (async () => {
      throw refusal
    }) as typeof slicerClient.run

    const job = jobs.enqueue({
      workspaceId: 'workspace-1',
      workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
      sourceFileId: 'file-1',
      sourceFileName: 'part.3mf',
      sourcePath: '/tmp/part.3mf',
      targetBridgeId: null,
      request: makeRequest()
    })

    await waitFor(async () => {
      assert.equal(jobs.get('workspace-1', job.id).status, 'failed')
    })
    const failed = jobs.get('workspace-1', job.id)
    assert.deepEqual(failed.errorText, refusal.text)
    // The English `error` stays for older clients and Home Assistant.
    assert.equal(failed.error, refusal.message)
  }
})

test('slicing jobs reload persisted history after restart', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-state-'))
  const stateFilePath = path.join(tempDir, 'state.json')
  const options = {
    progressPollIntervalMs: 10,
    progressHeartbeatIntervalMs: 10,
    persistState: true,
    stateFilePath,
    resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring
  }

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => {
    throw new SlicerServiceError('Slicing failed', [])
  }) as typeof slicerClient.run

  const capturedTags = [{ id: 'tag', entityKind: 'file' as const, name: 'Original', group: 'Customer', color: '#123456' }]
  const first = new SlicingJobs(options)
  const queued = first.enqueue({
    tagSnapshot: capturedTags,
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    request: makeRequest()
  })

  capturedTags[0]!.name = 'Changed after enqueue'

  try {
    await waitFor(async () => {
      const current = first.get('workspace-1', queued.id)
      assert.equal(current.status, 'failed')
    })

    await waitFor(async () => {
      const raw = await readFile(stateFilePath, 'utf8')
      assert.equal(raw.includes(queued.id), true)
    })

    const reloaded = new SlicingJobs(options)
    const list = reloaded.list('workspace-1')
    assert.equal(list.length, 1)
    assert.equal(list[0]?.id, queued.id)
    assert.equal(list[0]?.status, 'failed')
    assert.equal(list[0]?.error, 'Slicing failed')
    assert.equal(list[0]?.tagSnapshot?.[0]?.name, 'Original')
    list[0]!.tagSnapshot![0]!.name = 'Changed DTO'
    assert.equal(reloaded.get('workspace-1', queued.id).tagSnapshot?.[0]?.name, 'Original')
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('a state file written before catalog text still loads, and an interrupted job gains its text', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-legacy-state-'))
  const stateFilePath = path.join(tempDir, 'state.json')
  const base = {
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    workspaceId: 'workspace-1',
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    executionPrinterModel: null,
    outputFileId: null,
    outputFileName: null,
    thumbnailPath: null,
    request: makeRequest(),
    profileFiles: [],
    slicerName: null,
    metadata: undefined,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:05.000Z',
    startedAt: '2026-11-01T00:00:01.000Z',
    cancelRequested: false
  }
  // No `messageText` on any line and no `errorText`, as servers before catalog text wrote them.
  await writeFile(stateFilePath, JSON.stringify({
    jobs: [
      {
        ...base,
        id: 'legacy-failed',
        status: 'failed',
        output: [{ stream: 'system', text: 'Slicing failed', createdAt: '2026-11-01T00:00:05.000Z' }],
        error: 'Slicing failed',
        finishedAt: '2026-11-01T00:00:05.000Z'
      },
      {
        ...base,
        id: 'legacy-running',
        status: 'slicing',
        output: [{ stream: 'system', text: 'Slicing... 4s elapsed', createdAt: '2026-11-01T00:00:05.000Z' }],
        error: null,
        finishedAt: null
      }
    ]
  }))

  try {
    const jobs = new SlicingJobs({ persistState: true, stateFilePath, resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
    const failed = jobs.get('workspace-1', 'legacy-failed')
    assert.equal(failed.error, 'Slicing failed')
    assert.equal(failed.errorText ?? null, null)
    assert.equal(failed.output[0]?.messageText, undefined)

    const interrupted = jobs.get('workspace-1', 'legacy-running')
    assert.equal(interrupted.status, 'failed')
    assert.equal(interrupted.error, 'Slicing was interrupted by a server restart. Slice again to retry.')
    assert.deepEqual(interrupted.errorText, { key: 'slicing.progress.interrupted' })
    assert.deepEqual(interrupted.output.at(-1)?.messageText, { key: 'slicing.progress.interrupted' })
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('listActive drops finished jobs older than the recency window while list keeps them', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-active-'))
  const stateFilePath = path.join(tempDir, 'state.json')
  const options = {
    progressPollIntervalMs: 10,
    progressHeartbeatIntervalMs: 10,
    persistState: true,
    stateFilePath,
    resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring
  }

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => {
    throw new SlicerServiceError('Slicing failed', [])
  }) as typeof slicerClient.run

  const first = new SlicingJobs(options)
  const queued = first.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    request: makeRequest()
  })

  try {
    await waitFor(async () => {
      assert.equal(first.get('workspace-1', queued.id).status, 'failed')
    })
    await waitFor(async () => {
      const raw = await readFile(stateFilePath, 'utf8')
      assert.equal(raw.includes(queued.id), true)
    })

    // Age a CLONE of the real persisted record far past the recency window, then rehydrate:
    // the store never exposes a way to backdate a live job, and hand-writing a record from
    // scratch would drift from the persisted shape the hydrator actually accepts.
    const persisted = JSON.parse(await readFile(stateFilePath, 'utf8')) as { jobs: Array<Record<string, unknown>> }
    const template = persisted.jobs[0]
    assert.ok(template)
    const aged = '2026-01-01T00:00:00.000Z'
    persisted.jobs.push({ ...template, id: 'old-finished-job', createdAt: aged, updatedAt: aged, startedAt: aged, finishedAt: aged })
    await writeFile(stateFilePath, JSON.stringify(persisted), 'utf8')

    const reloaded = new SlicingJobs(options)
    assert.deepEqual(reloaded.list('workspace-1').map((job) => job.id).sort(), ['old-finished-job', queued.id].sort())
    assert.deepEqual(reloaded.listActive('workspace-1').map((job) => job.id), [queued.id])
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('slicing jobs persist slice-to-print artifacts as hidden files', async () => {
  const sourceTag = { id: 'source-tag', entityKind: 'file' as const, name: 'Original', group: '', color: '#123456' }
  const persistedInputs: Array<{ hidden: boolean; folderId: string | null; fileName: string }> = []
  const cachedInputs: Array<{ cacheKey: string; outputFileId: string }> = []
  const jobs = new SlicingJobs({
    progressPollIntervalMs: 10,
    progressHeartbeatIntervalMs: 10_000,
    resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring,
    persistArtifact: async (input) => {
      assert.deepEqual(JSON.parse(input.sourceTagSnapshotJson!), { tags: [sourceTag], spoolIds: [] })
      persistedInputs.push({ hidden: input.hidden, folderId: input.folderId, fileName: input.fileName })
      return {
        file: {
        id: 'hidden-output-file',
        workspaceId: input.workspaceId,
        ownerBridgeId: input.bridgeId,
        name: input.fileName,
        storedPath: 'hidden-output.gcode.3mf',
        sizeBytes: input.sizeBytes,
        kind: 'gcode',
        folderId: null,
        hidden: input.hidden,
        uploadedAt: new Date(),
        thumbnailPath: null,
        currentVersionNumber: 1,
        snapshotKey: null
        },
        unchanged: false
      } as Awaited<ReturnType<PersistSlicedArtifact>>
    },
    persistThumbnail: async () => null,
    resolveSlicerCapabilities: async () => makeCacheCapabilities(),
    lookupResultCache: async () => ({ cacheKey: 'cache-miss-key', hit: null }),
    storeResultCache: async (input) => {
      cachedInputs.push({ cacheKey: input.cacheKey, outputFileId: input.outputFileId })
    }
  })
  const tempDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-success-'))
  const artifactPath = path.join(tempDir, 'result.gcode.3mf')
  await createTestThreeMf(artifactPath, { printer_settings_id: 'Bambu Lab X1C 0.4 nozzle' })

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => ({
    outputFileName: 'result.gcode.3mf',
    output: [],
    metadata: undefined,
    artifactPath
  })) as typeof slicerClient.run

  const job = jobs.enqueue({
    tagSnapshot: [sourceTag],
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: 'bridge-1',
    request: {
      ...makeRequest(),
      outputFolderId: 'folder-1',
      hiddenOutput: true
    }
  })

  try {
    await waitFor(async () => {
      const current = jobs.get('workspace-1', job.id)
      assert.equal(current.status, 'ready')
      assert.equal(current.outputFileId, 'hidden-output-file')
      assert.equal(current.output.some((entry) => entry.text === 'Slicing complete'), true)
    })

    assert.deepEqual(persistedInputs, [{ hidden: true, folderId: 'folder-1', fileName: 'result.gcode.3mf' }])
    assert.deepEqual(cachedInputs, [{ cacheKey: 'cache-miss-key', outputFileId: 'hidden-output-file' }])
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('a result with plates missing is not kept for the next identical slice', async () => {
  let storeCalls = 0
  const tempDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-partial-'))
  const artifactPath = path.join(tempDir, 'result.gcode.3mf')
  await createTestThreeMf(artifactPath, { printer_settings_id: 'Bambu Lab X1C 0.4 nozzle' })
  const jobs = new SlicingJobs({
    progressPollIntervalMs: 10,
    progressHeartbeatIntervalMs: 10_000,
    resolveSource: passthroughResolveSource,
    authorSliceSettings: noAuthoring,
    persistArtifact: async (input) => ({
      file: { id: 'partial-output', ownerBridgeId: input.bridgeId, name: input.fileName },
      unchanged: false
    } as Awaited<ReturnType<PersistSlicedArtifact>>),
    persistThumbnail: async () => null,
    preserveProject: async () => null,
    resolveSlicerCapabilities: async () => makeCacheCapabilities(),
    lookupResultCache: async () => ({ cacheKey: 'partial-key', hit: null }),
    storeResultCache: async () => { storeCalls += 1 }
  })
  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => ({
    outputFileName: 'result.gcode.3mf',
    output: [],
    metadata: { plates: [{ index: 2 }], failedPlates: [{ plate: 1 }] },
    artifactPath
  })) as typeof slicerClient.run

  try {
    const job = jobs.enqueue({
      workspaceId: 'workspace-1',
      workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
      sourceFileId: 'file-1',
      sourceFileName: 'part.3mf',
      sourcePath: '/tmp/part.3mf',
      targetBridgeId: 'bridge-1',
      request: { ...makeRequest(), hiddenOutput: true }
    })
    await waitFor(async () => {
      const current = jobs.get('workspace-1', job.id)
      assert.equal(current.status, 'ready')
      assert.deepEqual(current.metadata?.failedPlates, [{ plate: 1 }])
    })
    assert.equal(storeCalls, 0)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('a queued runtime-state change prevents storing a slice under the earlier cache identity', async () => {
  let lookupStarted = false
  let releaseLookup: (() => void) | undefined
  const lookupGate = new Promise<void>((resolve) => { releaseLookup = resolve })
  let storeCalls = 0
  const tempDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-cache-runtime-'))
  const sourcePath = path.join(tempDir, 'part.3mf')
  const artifactPath = path.join(tempDir, 'result.gcode.3mf')
  await writeFile(sourcePath, 'prepared project bytes')
  await createTestThreeMf(artifactPath, { printer_settings_id: 'Bambu Lab X1C 0.4 nozzle' })

  const jobs = new SlicingJobs({
    progressPollIntervalMs: 10,
    progressHeartbeatIntervalMs: 10_000,
    resolveSource: passthroughResolveSource,
    authorSliceSettings: noAuthoring,
    persistArtifact: async (input) => ({
      file: { id: 'runtime-output', ownerBridgeId: input.bridgeId, name: input.fileName },
      unchanged: false
    } as Awaited<ReturnType<PersistSlicedArtifact>>),
    persistThumbnail: async () => null,
    preserveProject: async () => null,
    resolveSlicerCapabilities: async () => makeCacheCapabilities(),
    lookupResultCache: async () => {
      lookupStarted = true
      await lookupGate
      return { cacheKey: 'switch-state-key', hit: null }
    },
    storeResultCache: async () => { storeCalls += 1 }
  })
  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => ({
    outputFileName: 'result.gcode.3mf',
    output: [],
    metadata: undefined,
    artifactPath
  })) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath,
    targetBridgeId: 'bridge-1',
    request: { ...makeRequest(), hiddenOutput: true, slicerTargetId: 'bambu-studio' }
  })

  try {
    await waitFor(() => assert.equal(lookupStarted, true))
    const internal = (jobs as unknown as {
      jobs: Map<string, { cacheHasFilamentTrackSwitch: boolean | null }>
    }).jobs.get(job.id)
    assert.ok(internal)
    // The manual-profile target reads false at execution. Simulate a lookup that observed true.
    internal.cacheHasFilamentTrackSwitch = true
    releaseLookup?.()

    await waitFor(() => assert.equal(jobs.get('workspace-1', job.id).status, 'ready'))
    assert.equal(storeCalls, 0)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('a successful slice keeps the project it handed the engine, linked to the output', async () => {
  // The project the CLI actually consumed lives in a temp dir that runSlicerJob deletes on
  // the way out, so this asserts the preserved bytes are read WHILE they still exist and are
  // the prepared project, not the library file, and not the sliced G-code.
  const preserved: Array<{ bytes: string; fileName: string; outputId: string; settings: unknown }> = []
  const jobs = new SlicingJobs({
    progressPollIntervalMs: 10,
    progressHeartbeatIntervalMs: 10_000,
    resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring,
    persistArtifact: async (input) => ({
      file: { id: 'output-file', ownerBridgeId: input.bridgeId, name: input.fileName },
      unchanged: false
    } as Awaited<ReturnType<PersistSlicedArtifact>>),
    preserveProject: async (input) => {
      preserved.push({
        bytes: (await readFile(input.preparedProjectPath)).toString('utf8'),
        fileName: input.fileName,
        outputId: input.output.id,
        settings: input.settings
      })
      return 'project-snapshot'
    }
  })
  const tempDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-preserve-'))
  const sourcePath = path.join(tempDir, 'part.3mf')
  const artifactPath = path.join(tempDir, 'result.gcode.3mf')
  await writeFile(sourcePath, 'prepared project bytes')
  await createTestThreeMf(artifactPath, { printer_settings_id: 'Bambu Lab X1C 0.4 nozzle' })

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => ({
    outputFileName: 'result.gcode.3mf',
    output: [],
    metadata: undefined,
    artifactPath
  })) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath,
    targetBridgeId: 'bridge-1',
    request: { ...makeRequest(), plate: 2 }
  })

  try {
    await waitFor(async () => {
      assert.equal(jobs.get('workspace-1', job.id).status, 'ready')
    })
    assert.equal(preserved.length, 1)
    assert.equal(preserved[0]?.bytes, 'prepared project bytes')
    // Named after the SOURCE project, not the .gcode.3mf it produced.
    assert.equal(preserved[0]?.fileName, 'part.3mf')
    assert.equal(preserved[0]?.outputId, 'output-file')
    // Only what re-slicing the preserved project needs; the scene is already baked into it.
    assert.deepEqual(preserved[0]?.settings, { target: makeRequest().target, plate: 2 })
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('the project the engine slices is the project that gets kept', async () => {
  // The whole reason settings authoring sits in the rewrite chain rather than in the preservation
  // step: whatever the chain produces must be BOTH what the CLI reads and what we keep. If the two
  // ever diverge, "slice again" reopens a project that never produced this print.
  let slicedPath: string | null = null
  const preserved: string[] = []
  const tempDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-authored-'))
  // Its OWN directory: every entry in the chain's `rewrittenSourcePaths` has its containing dir
  // removed wholesale afterwards, so sharing one with the artifact deletes the artifact.
  const authoredDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-authored-out-'))
  const sourcePath = path.join(tempDir, 'part.3mf')
  const authoredPath = path.join(authoredDir, 'authored.3mf')
  const artifactPath = path.join(tempDir, 'result.gcode.3mf')
  await writeFile(sourcePath, 'the project before authoring')
  await writeFile(authoredPath, 'the project WITH this slice\'s settings')
  await createTestThreeMf(artifactPath, { printer_settings_id: 'Bambu Lab X1C 0.4 nozzle' })

  const jobs = new SlicingJobs({
    progressPollIntervalMs: 10,
    progressHeartbeatIntervalMs: 10_000,
    resolveSource: passthroughResolveSource,
    authorSliceSettings: async () => authoredPath,
    persistArtifact: async (input) => ({
      file: { id: 'output-file', ownerBridgeId: input.bridgeId, name: input.fileName },
      unchanged: false
    } as Awaited<ReturnType<PersistSlicedArtifact>>),
    preserveProject: async (input) => {
      preserved.push((await readFile(input.preparedProjectPath)).toString('utf8'))
      return 'project-snapshot'
    }
  })

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async (input: { sourcePath: string }) => {
    slicedPath = input.sourcePath
    return { outputFileName: 'result.gcode.3mf', output: [], metadata: undefined, artifactPath }
  }) as unknown as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath,
    targetBridgeId: 'bridge-1',
    request: makeRequest()
  })

  try {
    await waitFor(async () => {
      assert.equal(jobs.get('workspace-1', job.id).status, 'ready')
    })
    assert.equal(slicedPath, authoredPath, 'the engine reads the authored project, not the raw source')
    assert.deepEqual(preserved, ['the project WITH this slice\'s settings'], 'and that is what we keep')
  } finally {
    await rm(tempDir, { recursive: true, force: true })
    await rm(authoredDir, { recursive: true, force: true })
  }
})

test('a browser-prepared source skips editor-owned server preparation but keeps live runtime authoring', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-browser-prepared-'))
  const sourcePath = path.join(tempDir, 'prepared.3mf')
  await writeFile(sourcePath, 'browser-authored project bytes')
  let runtimeOnlySeen: boolean | undefined
  let slicedPath: string | null = null
  const warnings: string[] = []
  console.warn = ((...args: unknown[]) => { warnings.push(args.join(' ')) }) as typeof console.warn

  const jobs = new SlicingJobs({
    progressPollIntervalMs: 10,
    progressHeartbeatIntervalMs: 10_000,
    resolveSource: passthroughResolveSource,
    authorSliceSettings: async (input) => {
      runtimeOnlySeen = input.runtimeOnly
      return null
    }
  })
  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async (input: { sourcePath: string }) => {
    slicedPath = input.sourcePath
    throw new SlicerServiceError('stop after inspecting the prepared input', [])
  }) as unknown as typeof slicerClient.run

  const request: CreateSlicingJob = {
    ...makeRequest(),
    preparedSource: { id: 'prepared-proof', contractVersion: 1 }
  }
  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'original-project',
    sourceFileName: 'part.3mf',
    sourcePath,
    targetBridgeId: 'bridge-1',
    request
  })

  try {
    await waitFor(() => assert.equal(jobs.get('workspace-1', job.id).status, 'failed'))
    assert.equal(slicedPath, sourcePath, 'the API must hand the browser-authored bytes through unchanged')
    assert.equal(runtimeOnlySeen, true, 'only live server-owned facts may still be authored')
    assert.equal(
      warnings.some((line) => line.includes('Mesh weld pre-pass skipped')),
      false,
      'the legacy mesh scan must not run over a browser-prepared source'
    )
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('prepared source retention covers live and retriable jobs but releases terminal jobs', async () => {
  const jobs = new SlicingJobs({ resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  const queued = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'source-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/missing/prepared.3mf',
    targetBridgeId: 'bridge-1',
    request: { ...makeRequest(), preparedSource: { id: 'prepared-live', contractVersion: 1 } }
  })
  assert.deepEqual(jobs.preparedSourceIdsForRetention(), ['prepared-live'])
  await waitFor(() => assert.equal(jobs.get('workspace-1', queued.id).status, 'failed'))
  assert.deepEqual(jobs.preparedSourceIdsForRetention(), ['prepared-live'], 'failed jobs remain retriable')
  const internalJobs = (jobs as unknown as { jobs: Map<string, { status: string }> }).jobs
  internalJobs.get(queued.id)!.status = 'cancelled'
  assert.deepEqual(jobs.preparedSourceIdsForRetention(), [])
})

test('a slice whose output is not persisted keeps no project', async () => {
  // Preserving is only safe once the output is durable: a snapshot row is never swept, so
  // one written for a slice that produced nothing would be unreferenced bytes forever.
  let preserveCalls = 0
  const jobs = new SlicingJobs({
    progressPollIntervalMs: 10,
    progressHeartbeatIntervalMs: 10_000,
    resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring,
    persistArtifact: async () => { throw new Error('bridge offline') },
    preserveProject: async () => { preserveCalls += 1; return 'project-snapshot' }
  })
  const tempDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-preserve-skip-'))
  const sourcePath = path.join(tempDir, 'part.3mf')
  const artifactPath = path.join(tempDir, 'result.gcode.3mf')
  await writeFile(sourcePath, 'prepared project bytes')
  await createTestThreeMf(artifactPath, { printer_settings_id: 'Bambu Lab X1C 0.4 nozzle' })

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => ({
    outputFileName: 'result.gcode.3mf',
    output: [],
    metadata: undefined,
    artifactPath
  })) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath,
    targetBridgeId: 'bridge-1',
    request: makeRequest()
  })

  try {
    await waitFor(async () => {
      assert.equal(jobs.get('workspace-1', job.id).status, 'failed')
    })
    assert.equal(preserveCalls, 0)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('the job list carries a finished job as its outcome line alone', async () => {
  // The list is polled by every open tab and grows with history: measured at 471 KB over 194
  // jobs, of which `output` was 208 KB. A finished job is rendered from its LAST system line (its
  // outcome) and nothing else, so that is all the list ships. An ACTIVE job must keep stdout, its
  // progress frames come from there.
  const jobs = new SlicingJobs({ progressPollIntervalMs: 5, resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
  let releaseRun: (() => void) | undefined
  const runReleased = new Promise<void>((resolve) => { releaseRun = resolve })

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  // The engine's own chatter only ever arrives on stdout/stderr.
  slicerClient.progress = (async () => ({ kind: 'output', lines: [
    makeOutput('stdout', '{"message":"Exporting 3mf","total_percent":97}')
  ] })) as typeof slicerClient.progress
  slicerClient.run = (async () => {
    await runReleased
    throw new SlicerServiceError('Slicing failed', [])
  }) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    request: makeRequest()
  })

  await waitFor(async () => {
    const whileActive = jobs.list('workspace-1').find((entry) => entry.id === job.id)
    assert.equal(whileActive?.output.some((line) => line.stream === 'stdout'), true, 'a running job keeps its progress frames')
  })

  if (releaseRun) releaseRun()
  await waitFor(async () => {
    assert.equal(jobs.get('workspace-1', job.id).status, 'failed')
  })

  const listed = jobs.list('workspace-1').find((entry) => entry.id === job.id)
  assert.equal(listed?.output.some((line) => line.stream !== 'system'), false, 'a finished job ships no engine log')
  assert.equal(listed?.output.length, 1, 'exactly its outcome, not every status line it passed through')
  assert.equal(listed?.output[0]?.text, 'Slicing failed', 'and that outcome is the last line, not the first')
  assert.equal(
    listed?.output.some((line) => line.text === 'Applying slice settings to the project'),
    false,
    'the earlier status lines are dead weight once the job is over'
  )
  // The single-job route is still the full record, engine log included.
  const full = jobs.get('workspace-1', job.id)
  assert.equal(full.output.some((line) => line.stream === 'stdout'), true)
  assert.equal(full.output.some((line) => line.text === 'Applying slice settings to the project'), true)
})

test('closing the tab that started a slice cancels it, and leaves other tabs and finished jobs alone', async () => {
  const jobs = new SlicingJobs({ resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
  let releaseRun: (() => void) | undefined
  const runReleased = new Promise<void>((resolve) => { releaseRun = resolve })

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => {
    await runReleased
    throw new SlicerServiceError('Slicing failed', [])
  }) as typeof slicerClient.run

  const enqueueFor = (ownerClientId: string | undefined) => jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    request: { ...makeRequest(), ownerClientId }
  })

  const mine = enqueueFor('tab-1')
  const theirs = enqueueFor('tab-2')
  // A job with no owning tab (a script, an integration) is nobody's to reap.
  const unowned = enqueueFor(undefined)

  jobs.cancelForOwner('tab-1')

  assert.equal(jobs.get('workspace-1', mine.id).cancelRequested, true)
  assert.equal(jobs.get('workspace-1', theirs.id).cancelRequested, false, "another tab's slice is untouched")
  assert.equal(jobs.get('workspace-1', unowned.id).cancelRequested, false, 'an unowned slice is untouched')

  if (releaseRun) releaseRun()
  await waitFor(async () => {
    assert.equal(jobs.get('workspace-1', theirs.id).status, 'failed')
  })

  // A slice that already finished belongs to the user, not to the tab that started it.
  const finishedStatus = jobs.get('workspace-1', theirs.id).status
  jobs.cancelForOwner('tab-2')
  assert.equal(jobs.get('workspace-1', theirs.id).status, finishedStatus, 'a terminal job is never re-cancelled')

  // Every slice shares one slot, so one still waiting here would run inside the next test, against
  // that test's stand-in slicer, and delete its artifact.
  await waitFor(async () => {
    assert.equal(jobs.get('workspace-1', unowned.id).status, 'failed')
  })
})

test('slicing jobs persist durable history thumbnails and clean them up on delete', async () => {
  const persistedThumbnailCalls: Array<{ jobId: string; preferredFileIds: Array<string | null | undefined>; plate: number }> = []
  const jobs = new SlicingJobs({
    progressPollIntervalMs: 10,
    progressHeartbeatIntervalMs: 10_000,
    resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring,
    persistArtifact: async (input) => ({
      file: {
      id: 'output-file-1',
      workspaceId: input.workspaceId,
      ownerBridgeId: input.bridgeId,
      name: input.fileName,
      storedPath: 'output.gcode.3mf',
      sizeBytes: input.sizeBytes,
      kind: 'gcode',
      folderId: input.folderId ?? null,
      hidden: input.hidden,
      uploadedAt: new Date(),
      thumbnailPath: null,
      currentVersionNumber: 1,
      snapshotKey: null
      },
      unchanged: false
    }) as Awaited<ReturnType<PersistSlicedArtifact>>,
    persistThumbnail: async (input) => {
      persistedThumbnailCalls.push(input)
      return await savePrintJobThumbnail(input.jobId, Buffer.from('png'))
    }
  })
  const tempDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-history-thumb-'))
  const artifactPath = path.join(tempDir, 'result.gcode.3mf')
  await createTestThreeMf(artifactPath, { printer_settings_id: 'Bambu Lab X1C 0.4 nozzle' })

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => ({
    outputFileName: 'result.gcode.3mf',
    output: [],
    metadata: undefined,
    artifactPath
  })) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: 'bridge-1',
    request: makeRequest()
  })

  try {
    let thumbnailPath: string | null = null
    await waitFor(async () => {
      const current = jobs.get('workspace-1', job.id)
      assert.equal(current.status, 'ready')
      thumbnailPath = jobs.getThumbnailInfo('workspace-1', job.id).thumbnailPath
      assert.equal(typeof thumbnailPath, 'string')
    })

    assert.deepEqual(jobs.getThumbnailInfo('workspace-1', job.id), {
      thumbnailPath,
      sourceFileId: 'file-1',
      outputFileId: 'output-file-1',
      plate: 1
    })
    assert.deepEqual(persistedThumbnailCalls, [{
      jobId: job.id,
      preferredFileIds: ['output-file-1', 'file-1'],
      plate: 1
    }])

    assert.ok(thumbnailPath)
    assert.deepEqual(await readPrintJobThumbnail(thumbnailPath), Buffer.from('png'))
    await jobs.delete('workspace-1', job.id)
    assert.equal(await readPrintJobThumbnail(thumbnailPath), null)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})




test('slicing jobs retry a signal-death slicer exit once with unchanged inputs, then fail', async () => {
  // Exit 139 (SIGSEGV) et al. happen intermittently under qemu emulation on inputs that slice
  // clean when re-run; one bounded retry absorbs the flake without masking a deterministic crash.
  const jobs = new SlicingJobs({ progressPollIntervalMs: 10, progressHeartbeatIntervalMs: 10_000, resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
  const runJobIds: string[] = []

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async (input) => {
    runJobIds.push(input.jobId)
    throw new SlicerServiceError('Slicer CLI exited with code 139', [])
  }) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    profileFiles: [
      { id: 'builtin-machine', source: 'builtin', kind: 'machine', name: 'Bambu Lab P1S 0.4 nozzle' }
    ],
    request: makeRequest()
  })

  await waitFor(async () => {
    const current = jobs.get('workspace-1', job.id)
    assert.equal(current.status, 'failed')
    // Exactly one retry: two run attempts with distinct attempt job ids, then the crash surfaces.
    assert.equal(runJobIds.length, 2)
    assert.notEqual(runJobIds[0], runJobIds[1])
    assert.equal(current.output.some((entry) => entry.text.includes('The slicer stopped unexpectedly. Trying again…')), true)
    assert.match(current.error ?? '', /exited with code 139/)
  })
})

test('slicing jobs do not crash-retry ordinary non-signal slicer failures', async () => {
  const jobs = new SlicingJobs({ progressPollIntervalMs: 10, progressHeartbeatIntervalMs: 10_000, resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
  let runs = 0

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => {
    runs += 1
    throw new SlicerServiceError('Slicer CLI exited with code 1', [])
  }) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    profileFiles: [
      { id: 'builtin-machine', source: 'builtin', kind: 'machine', name: 'Bambu Lab P1S 0.4 nozzle' }
    ],
    request: makeRequest()
  })

  await waitFor(async () => {
    const current = jobs.get('workspace-1', job.id)
    assert.equal(current.status, 'failed')
    assert.equal(runs, 1)
  })
})

/**
 * The counterpart to the crash retry above: a slice the engine rejects for a REAL reason fails.
 *
 * There used to be a second retry that dropped the built-in preset files the engine complained
 * about, blanked the project's matching preset identities, and reported success. It changed the
 * print without telling anyone. It is also unnecessary: BambuStudio's CLI slices from the project's
 * embedded config when no preset flags are passed (`BambuStudio.cpp:3516`), and the slice authors
 * the chosen presets into that config first, so the files carry nothing the project lacks.
 */
test('a builtin-profile compatibility failure fails the slice instead of retrying without the profile', async () => {
  const jobs = new SlicingJobs({ progressPollIntervalMs: 10, progressHeartbeatIntervalMs: 10_000, resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
  const runProfileKinds: string[][] = []

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async (input) => {
    runProfileKinds.push((input.profileFiles ?? []).map((profile) => `${profile.source}:${profile.kind}`))
    throw new SlicerServiceError('Slicer CLI exited with code 251', [
      makeOutput('stderr', ":file /opt/bambustudio/squashfs-root/resources/profiles/BBL/machine_full/Bambu Lab P1S.json's from unsupported")
    ])
  }) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    profileFiles: [
      { id: 'builtin-machine', source: 'builtin', kind: 'machine', name: 'Bambu Lab P1S' },
      { id: 'custom-process', source: 'custom', kind: 'process', name: 'Project Quality', content: '{"type":"process","name":"Project Quality"}' }
    ],
    request: makeRequest()
  })

  await waitFor(async () => {
    const current = jobs.get('workspace-1', job.id)
    assert.equal(current.status, 'failed')
    // ONE attempt, with the profiles the caller chose still intact.
    assert.deepEqual(runProfileKinds, [['builtin:machine', 'custom:process']])
    assert.equal(
      current.output.some((entry) => entry.text.includes('Retrying without the incompatible')),
      false,
      'the silent profile-dropping retry is gone'
    )
  })
})

test('retrying a failed slice re-runs it under the same job id, re-homed on the retrying tab', async () => {
  const jobs = new SlicingJobs({ progressPollIntervalMs: 10, progressHeartbeatIntervalMs: 10_000, resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
  let runs = 0

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => {
    runs += 1
    throw new SlicerServiceError('Slicing failed', [])
  }) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    request: { ...makeRequest(), ownerClientId: 'tab-a' }
  })
  await waitFor(() => {
    assert.equal(jobs.get('workspace-1', job.id).status, 'failed')
    assert.equal(runs, 1)
  })
  assert.equal(
    jobs.get('workspace-1', job.id).output.some((line) => line.text.includes('Slicing failed')),
    true,
    'the failed attempt logged its reason'
  )

  const retried = jobs.retry('workspace-1', job.id, 'tab-b')
  // The id is the contract: every toast and slice dialog tracks a slice by it, so a retry that
  // minted a new job would leave the surface showing the failure watching a corpse.
  assert.equal(retried.id, job.id)
  assert.equal(retried.error, null)
  // Only the FAILED attempt's log has to be gone. The new run has already opened its own by the
  // time this returns: `retry` pumps the queue synchronously, so `run` reaches its first status
  // line before the caller sees the DTO.
  assert.equal(
    retried.output.some((line) => line.text.includes('Slicing failed')),
    false,
    'the failed attempt log must not bleed into the new run'
  )
  // The retrying tab owns it now: ownerClientId decides who is shown the toast and whose departure
  // cancels the work, and both have to follow the retry rather than the tab that first failed.
  assert.equal(retried.ownerClientId, 'tab-b')

  await waitFor(() => {
    assert.equal(runs, 2, 'the retry actually reached the slicer')
    assert.equal(jobs.get('workspace-1', job.id).status, 'failed')
  })
})

test('retrying clears the failed attempt thumbnail so a successful retry can derive its own', async () => {
  // A failed slice has no output yet, so `ensureHistoryThumbnail` can only derive one from the
  // SOURCE file, and it early-returns once a path is set. Leaving that path across a retry pins the
  // pre-slice preview onto a job that went on to produce a real sliced plate cover.
  const persistedThumbnailCalls: unknown[] = []
  const jobs = new SlicingJobs({
    progressPollIntervalMs: 10,
    progressHeartbeatIntervalMs: 10_000,
    resolveSource: passthroughResolveSource,
    authorSliceSettings: noAuthoring,
    persistThumbnail: async (input) => {
      persistedThumbnailCalls.push(input)
      return await savePrintJobThumbnail(input.jobId, Buffer.from('png'))
    }
  })

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => { throw new SlicerServiceError('Slicing failed', []) }) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    request: makeRequest()
  })
  await waitFor(() => assert.equal(jobs.get('workspace-1', job.id).status, 'failed'))

  const failedThumbnail = jobs.getThumbnailInfo('workspace-1', job.id).thumbnailPath
  assert.equal(typeof failedThumbnail, 'string', 'the failed attempt persisted a source-derived thumbnail')

  jobs.retry('workspace-1', job.id, 'tab-a')
  // Cleared, which is the whole fix: `ensureHistoryThumbnail` early-returns on a set path, so this
  // is what lets the next attempt derive one from the sliced output it actually produces.
  assert.equal(
    jobs.getThumbnailInfo('workspace-1', job.id).thumbnailPath,
    null,
    'the retry must be able to derive a thumbnail from its own output'
  )
  assert.ok(persistedThumbnailCalls.length >= 1)
  // Settle the re-queued attempt before finishing. These tests share the module-level
  // `slicerClient`, so a run still in flight here lands its stub calls in whichever test replaces
  // the singleton next (it did: it added a phantom run to the no-op test below).
  jobs.cancel('workspace-1', job.id)
  await waitFor(() => {
    const status = jobs.get('workspace-1', job.id).status
    assert.ok(status === 'failed' || status === 'cancelled' || status === 'ready', `still running: ${status}`)
  })
})

test('retrying drops the failed attempt\'s output name, so the retry does not re-deduplicate it', async () => {
  // `outputFileName` is assigned BEFORE the artifact is persisted, so a save that fails leaves it
  // set on the failed job. `run()` then reads `result.outputFileName ?? job.outputFileName`, so a
  // slicer answering with no name re-uses the previous attempt's already-deduplicated one and the
  // save produces "part (2) (2).gcode.3mf". `outputFileId` is asserted alongside it to pin the
  // reset: it cannot be set on a failed job today (every step after the persist swallows its own
  // errors), and the retry must not start depending on that staying true.
  const jobs = new SlicingJobs({
    progressPollIntervalMs: 10,
    progressHeartbeatIntervalMs: 10_000,
    resolveSource: passthroughResolveSource,
    authorSliceSettings: noAuthoring,
    persistArtifact: async () => { throw new Error('bridge offline') }
  })

  const tempDir = await mkdtemp(path.join(tmpdir(), 'slicing-jobs-save-failure-'))
  const artifactPath = path.join(tempDir, 'result.gcode.3mf')
  await createTestThreeMf(artifactPath, { printer_settings_id: 'Bambu Lab X1C 0.4 nozzle' })

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => ({
    outputFileName: 'chosen (2).gcode.3mf', output: [], metadata: undefined, artifactPath
  })) as typeof slicerClient.run

  try {
    const job = jobs.enqueue({
      workspaceId: 'workspace-1',
      workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
      sourceFileId: 'file-1',
      sourceFileName: 'part.3mf',
      sourcePath: '/tmp/part.3mf',
      targetBridgeId: null,
      request: { ...makeRequest(), outputFileName: 'chosen.gcode.3mf' }
    })
    await waitFor(() => assert.equal(jobs.get('workspace-1', job.id).status, 'failed'))
    assert.equal(jobs.get('workspace-1', job.id).outputFileName, 'chosen (2).gcode.3mf',
      'the name was chosen before the save that failed')

    // Back to what the REQUEST asked for. Both wrong answers are excluded by this one assertion:
    // the stale deduplicated name (which `run()` would have re-used), and a bare null (which makes
    // a slicer answering without a name fall through to the source-derived default, where the
    // first attempt used the requested one).
    const retried = jobs.retry('workspace-1', job.id, 'tab-a')
    assert.equal(retried.outputFileName, 'chosen.gcode.3mf')
    assert.equal(retried.outputFileId, null)

    jobs.cancel('workspace-1', job.id)
    await waitFor(() => {
      const status = jobs.get('workspace-1', job.id).status
      assert.ok(status === 'failed' || status === 'cancelled' || status === 'ready', `still running: ${status}`)
    })
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('retrying a slice that did not fail is a no-op rather than an error', async () => {
  // Two tabs racing one toast, or a double-click, must not re-queue work or throw at the user.
  const jobs = new SlicingJobs({ progressPollIntervalMs: 10, progressHeartbeatIntervalMs: 10_000, resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
  let runs = 0
  let releaseRun = () => {}
  const runReleased = new Promise<void>((resolve) => { releaseRun = resolve })

  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  slicerClient.progress = (async () => ({ kind: 'unclaimed' })) as typeof slicerClient.progress
  slicerClient.run = (async () => {
    runs += 1
    await runReleased
    throw new SlicerServiceError('Slicing failed', [])
  }) as typeof slicerClient.run

  const job = jobs.enqueue({
    workspaceId: 'workspace-1',
    workspace: { id: 'workspace-1', slug: 'alpha', name: 'Alpha' },
    sourceFileId: 'file-1',
    sourceFileName: 'part.3mf',
    sourcePath: '/tmp/part.3mf',
    targetBridgeId: null,
    request: { ...makeRequest(), ownerClientId: 'tab-a' }
  })
  try {
    await waitFor(() => assert.equal(runs, 1))

    const untouched = jobs.retry('workspace-1', job.id, 'tab-b')
    assert.equal(untouched.ownerClientId, 'tab-a', 'a running slice keeps its owner')
    assert.equal(runs, 1, 'a running slice is not re-queued')
  } finally {
    // Unconditional: these tests share the module-level `slicerClient`, so a run left awaiting
    // this promise would outlive the test, keep the event loop alive, and land its stub calls in
    // whichever test replaced the singleton next.
    releaseRun()
  }
  await waitFor(() => assert.equal(jobs.get('workspace-1', job.id).status, 'failed'))
})

test('retrying an unknown slicing job is a 404, not a silent no-op', () => {
  const jobs = new SlicingJobs({ progressPollIntervalMs: 10, progressHeartbeatIntervalMs: 10_000, resolveSource: passthroughResolveSource, authorSliceSettings: noAuthoring })
  slicerClient.isConfigured = (() => true) as typeof slicerClient.isConfigured
  assert.throws(() => jobs.retry('workspace-1', 'missing-job', 'tab-a'), /not found/i)
})

function makeRequest(): CreateSlicingJob {
  return {
    sourceFileId: 'file-1',
    target: {
      mode: 'manualProfile',
      printerProfileId: 'printer-profile',
      printerModel: 'X1C',
      processProfileId: 'process-profile',
      filamentMappings: []
    },
    plate: 1
  }
}

/** Minimal healthy engine catalogue for cache-orchestration tests. */
function makeCacheCapabilities(): SlicerCapabilities {
  return {
    configured: true,
    healthy: true,
    slicerName: 'Bambu Studio',
    defaultTargetId: 'bambu-studio',
    targets: [{
      id: 'bambu-studio',
      label: 'Bambu Studio',
      family: 'bambustudio',
      version: '1.0.0',
      slicerName: 'Bambu Studio',
      supportsEstimateModeMachineSwitch: false,
      isDefault: true,
      prerelease: false
    }],
    engineInstall: null
  }
}

function makeOutput(stream: SlicingOutputLine['stream'], text: string): SlicingOutputLine {
  return {
    stream,
    text,
    createdAt: new Date().toISOString()
  }
}

async function waitFor(assertion: () => void | Promise<void>, timeoutMs = 3_000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      await assertion()
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  await assertion()
}

async function createTestThreeMf(filePath: string, projectSettings: Record<string, unknown>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const zip = new yazl.ZipFile()
    const output = createWriteStream(filePath)
    zip.outputStream.pipe(output)
    zip.outputStream.on('error', reject)
    output.on('error', reject)
    output.on('finish', () => resolve())
    zip.addBuffer(Buffer.from(JSON.stringify(projectSettings, null, 2), 'utf8'), 'Metadata/project_settings.config')
    zip.addBuffer(Buffer.from('placeholder', 'utf8'), 'Metadata/slice_info.config')
    zip.end()
  })
}
