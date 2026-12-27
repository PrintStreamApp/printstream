/**
 * Client for the standalone BambuStudio slicer runtime(s).
 *
 * The API owns workspace checks, queueing, and library persistence. This client
 * only speaks to the external worker container(s) that run the CLI.
 * `SLICER_SERVICE_URL` may list several identical sidecars (comma-separated):
 * slices go to the least-busy instance, progress polls follow the instance
 * that owns the job, and reads (health/profiles/resolve) fail over in order.
 */
import { hasMessageText, localizedTextSchema, renderText, slicerEngineInstallStatusSchema, slicingMetadataSchema, slicingOutputLineSchema, slicingPresetSummarySchema, slicingTargetDescriptorSchema, text, type LocalizedText, type SliceEnvelope, type SlicerEngineInstallStatus, type SlicingMetadata, type SlicingOutputLine, type SlicingPresetSummary, type SlicingTargetDescriptor } from '@printstream/shared'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { Agent } from 'undici'
import { env } from './env.js'
import { HttpError } from './http-error.js'
import { buildSliceUploadFrame } from './slice-upload-frame.js'
import type { ResolvedSlicingPresetFile } from './slicing-presets.js'

/**
 * Dispatcher for the long-running `/slice` POST only. The slicer sends no response headers until the
 * whole CLI slice finishes, so undici's default 300s `headersTimeout` (and `bodyTimeout`) would abort
 * a legitimately long multi-plate/multi-material slice with an opaque `UND_ERR_HEADERS_TIMEOUT` after
 * the CPU was already spent. Disabling both (0) hands the time ceiling entirely to the caller's
 * `AbortSignal` (SLICING_REQUEST_TIMEOUT_MS), which is the intended bound. Scoped to this request so
 * the rest of the API's HTTP egress keeps undici's safety timeouts.
 */
const sliceRequestDispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 })

export interface SlicerCapabilities {
  configured: boolean
  healthy: boolean
  slicerName: string | null
  defaultTargetId: string | null
  targets: SlicingTargetDescriptor[]
  /** An engine being fetched right now, or null. Surfaced to ordinary users. */
  engineInstall: SlicerEngineInstallStatus | null
}

export interface SlicerRunInput {
  jobId: string
  sourceFileName: string
  sourcePath: string
  request: SliceEnvelope['request']
  profileFiles?: ResolvedSlicingPresetFile[]
  /** API-resolved facts that choose engine execution without rewriting prepared project metadata. */
  executionHints?: SliceEnvelope['executionHints']
  /** Optional caller-specific output ceiling enforced while streaming the artifact. */
  maxArtifactBytes?: number
  signal: AbortSignal
}

export interface SlicerRunResult {
  outputFileName: string | null
  output: SlicingOutputLine[]
  metadata: SlicingMetadata
  artifactPath: string
}

/**
 * One live-progress poll's outcome. Distinguishing these is the whole point: see
 * {@link SlicerClient.progress} and the watchdog in `slicer-contact.ts`.
 *
 * - `output`: the instance answered; `lines` is its CLI output so far (possibly unchanged).
 * - `unclaimed`, no instance is bound to this job yet (queued), or it has just been released.
 *   Says nothing about health.
 * - `unknown`: the bound instance answered 404: it is running, and this job is not on it.
 * - `unreachable`: the instance could not be reached or returned an error status.
 */
export type SlicerProgressResult =
  | { kind: 'output'; lines: SlicingOutputLine[] }
  | { kind: 'unclaimed' }
  | { kind: 'unknown' }
  | { kind: 'unreachable'; reason: string }

/**
 * A slice the slicer service refused or failed, with the CLI output it returned.
 *
 * The message is the service's own English reason, relayed as it came, or catalog text when the
 * API words the reason itself (a bare status, a host runtime mismatch). `text` carries the catalog
 * text, either the API's or the service's own `errorText`, so the job's error renders in the
 * reader's language.
 */
export class SlicerServiceError extends Error {
  readonly output: SlicingOutputLine[]
  /** The reason as catalog text: worded by the API, or the service's own `errorText`; null when English only. */
  readonly text: LocalizedText | null

  /**
   * @param messageOrText the service's English reason, or catalog text the API worded.
   * @param serviceText the service's own catalog text for an English reason, kept as the message
   *   so the retry rule and logs read exactly what the service said.
   */
  constructor(messageOrText: string | LocalizedText, output: SlicingOutputLine[], serviceText: LocalizedText | null = null) {
    const catalogText = typeof messageOrText === 'string' ? serviceText : messageOrText
    super(typeof messageOrText === 'string' ? messageOrText : renderText('en-US', messageOrText))
    this.name = 'SlicerServiceError'
    this.output = output
    this.text = catalogText
  }
}

export class SlicerClient {
  private readonly baseUrls: string[]
  /** In-flight slice count per instance base URL; drives least-busy assignment. */
  private readonly inflight = new Map<string, number>()
  /** Active slicer job id -> owning instance, so progress polls hit the instance running the job. */
  private readonly jobInstances = new Map<string, string>()

  /**
   * All instances are assumed to run the same slicer image (same targets and
   * builtin profiles): reads (health, profiles, resolve) try instances in
   * order and return the first success, while slices are assigned to the
   * least-busy instance.
   */
  constructor(baseUrls: string | readonly string[] | null = env.SLICER_SERVICE_URLS) {
    const list = baseUrls == null ? [] : typeof baseUrls === 'string' ? [baseUrls] : [...baseUrls]
    this.baseUrls = list.map((url) => url.replace(/\/+$/, '')).filter((url) => url.length > 0)
  }

  isConfigured(): boolean {
    return this.baseUrls.length > 0
  }

  async capabilities(): Promise<SlicerCapabilities> {
    if (this.baseUrls.length === 0) {
      return { configured: false, healthy: false, slicerName: null, defaultTargetId: null, targets: [], engineInstall: null }
    }

    for (const baseUrl of this.baseUrls) {
      try {
        const response = await fetch(`${baseUrl}/health`, {
          headers: this.headers(),
          signal: AbortSignal.timeout(Math.min(env.SLICING_REQUEST_TIMEOUT_MS, 10_000))
        })
        if (!response.ok) {
          console.warn('[slicer] capabilities failed', `slicer service at ${baseUrl} returned ${response.status}`)
          continue
        }
        const body = await response.json().catch(() => ({})) as { name?: unknown; defaultTargetId?: unknown; targets?: unknown; engineInstall?: unknown }
        const targets = parseSlicerTargets(body.targets)
        const defaultTargetId = typeof body.defaultTargetId === 'string' && body.defaultTargetId.trim() ? body.defaultTargetId.trim() : null
        const defaultTarget = defaultTargetId ? targets.find((target) => target.id === defaultTargetId) ?? null : targets[0] ?? null
        return {
          configured: true,
          healthy: true,
          slicerName: defaultTarget?.label ?? (typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'PrintStream slicer'),
          defaultTargetId,
          targets,
          // Through the shared schema, not another hand-read field: a rebuilt
          // subset silently drops whatever the contract grows next.
          engineInstall: slicerEngineInstallStatusSchema.nullable().catch(null).parse(body.engineInstall ?? null)
        }
      } catch (error) {
        console.warn('[slicer] capabilities failed', `${baseUrl}: ${(error as Error).message}`)
      }
    }
    return { configured: true, healthy: false, slicerName: null, defaultTargetId: null, targets: [], engineInstall: null }
  }

  async profiles(targetId?: string | null): Promise<SlicingPresetSummary[]> {
    for (const baseUrl of this.baseUrls) {
      try {
        const params = new URLSearchParams()
        if (targetId?.trim()) params.set('targetId', targetId.trim())
        const response = await fetch(`${baseUrl}/profiles${params.size > 0 ? `?${params.toString()}` : ''}`, {
          headers: this.headers(),
          signal: AbortSignal.timeout(Math.min(env.SLICING_REQUEST_TIMEOUT_MS, 10_000))
        })
        if (!response.ok) {
          console.warn('[slicer] profiles failed', `slicer service at ${baseUrl} returned ${response.status}`)
          continue
        }
        const body = await response.json().catch(() => null) as { profiles?: unknown } | null
        return parseProfiles(body?.profiles)
      } catch (error) {
        console.warn('[slicer] profiles failed', `${baseUrl}: ${(error as Error).message}`)
      }
    }
    return []
  }

  /**
   * Resolves a process profile to its fully-merged config map (inherits chain
   * resolved for builtin; custom diff merged onto its base). Returns null when
   * the slicer is unavailable or the profile cannot be resolved.
   */
  async resolveProcessConfig(
    targetId: string | null | undefined,
    profile: { source: 'builtin' | 'custom'; name: string; content?: string }
  ): Promise<Record<string, string | string[]> | null> {
    return this.resolveProfileConfig('process', targetId, profile)
  }

  /**
   * Resolves a FILAMENT profile to its fully-merged config map (same resolution as
   * {@link resolveProcessConfig}, `kind: 'filament'`). Backs the material settings dialog's base
   * values. Returns null when the slicer is unavailable or the profile cannot be resolved.
   */
  async resolveFilamentConfig(
    targetId: string | null | undefined,
    profile: { source: 'builtin' | 'custom'; name: string; content?: string }
  ): Promise<Record<string, string | string[]> | null> {
    return this.resolveProfileConfig('filament', targetId, profile)
  }

  /**
   * Shared resolver behind {@link resolveProcessConfig} / {@link resolveFilamentConfig}: POSTs to the
   * slicer's `/profiles/resolve` (which follows the `inherits` chain for a builtin preset or merges a
   * custom diff onto its system base) and normalizes the returned config.
   */
  private async resolveProfileConfig(
    kind: 'machine' | 'process' | 'filament',
    targetId: string | null | undefined,
    profile: { source: 'builtin' | 'custom'; name: string; content?: string }
  ): Promise<Record<string, string | string[]> | null> {
    for (const baseUrl of this.baseUrls) {
      try {
        const params = new URLSearchParams()
        if (targetId?.trim()) params.set('targetId', targetId.trim())
        const response = await fetch(`${baseUrl}/profiles/resolve${params.size > 0 ? `?${params.toString()}` : ''}`, {
          method: 'POST',
          headers: { ...this.headers(), 'content-type': 'application/json' },
          body: JSON.stringify({ source: profile.source, kind, name: profile.name, content: profile.content }),
          signal: AbortSignal.timeout(Math.min(env.SLICING_REQUEST_TIMEOUT_MS, 10_000))
        })
        if (!response.ok) {
          console.warn(`[slicer] resolve ${kind} config failed`, `slicer service at ${baseUrl} returned ${response.status}`)
          continue
        }
        const body = await response.json().catch(() => null) as { config?: unknown } | null
        if (!body || typeof body.config !== 'object' || body.config == null) return null
        return normalizeResolvedConfig(body.config as Record<string, unknown>)
      } catch (error) {
        console.warn(`[slicer] resolve ${kind} config failed`, `${baseUrl}: ${(error as Error).message}`)
      }
    }
    return null
  }

  /**
   * Resolves a machine profile to its fully-merged config map (the `inherits`/`include`
   * chain resolved). Used to retarget a project's machine on save without slicing. Returns
   * null when the slicer is unavailable or the machine preset cannot be resolved.
   */
  async resolveMachineConfig(
    targetId: string | null | undefined,
    profile: { source: 'builtin' | 'custom'; name: string; content?: string }
  ): Promise<Record<string, string | string[]> | null> {
    for (const baseUrl of this.baseUrls) {
      try {
        const params = new URLSearchParams()
        if (targetId?.trim()) params.set('targetId', targetId.trim())
        const response = await fetch(`${baseUrl}/profiles/resolve${params.size > 0 ? `?${params.toString()}` : ''}`, {
          method: 'POST',
          headers: { ...this.headers(), 'content-type': 'application/json' },
          body: JSON.stringify({ source: profile.source, kind: 'machine', name: profile.name, content: profile.content }),
          // The merged machine profile is small; the short-request cap is fine.
          signal: AbortSignal.timeout(Math.min(env.SLICING_REQUEST_TIMEOUT_MS, 10_000))
        })
        if (!response.ok) {
          console.warn('[slicer] resolveMachineConfig failed', `slicer service at ${baseUrl} returned ${response.status}`)
          continue
        }
        const body = await response.json().catch(() => null) as { config?: unknown } | null
        if (!body || typeof body.config !== 'object' || body.config == null) return null
        return normalizeResolvedConfig(body.config as Record<string, unknown>)
      } catch (error) {
        console.warn('[slicer] resolveMachineConfig failed', `${baseUrl}: ${(error as Error).message}`)
      }
    }
    return null
  }

  /**
   * The 3D build-plate mesh (binary STL) for a printer model, from the slicer's bundled
   * BambuStudio resources, or null when this target has none. Decoration for the editor's bed
   * view, so a miss is normal and logged at debug volume only: the client falls back to the
   * plain millimetre grid. See apps/slicer/src/bed-model.ts.
   */
  async bedModel(targetId: string | null | undefined, printerModel: string): Promise<Buffer | null> {
    for (const baseUrl of this.baseUrls) {
      try {
        const params = new URLSearchParams()
        if (targetId?.trim()) params.set('targetId', targetId.trim())
        params.set('printerModel', printerModel)
        const response = await fetch(`${baseUrl}/bed-model?${params.toString()}`, {
          headers: this.headers(),
          // Tens of kilobytes at most; the short-request cap is plenty.
          signal: AbortSignal.timeout(Math.min(env.SLICING_REQUEST_TIMEOUT_MS, 10_000))
        })
        // 404 = this target ships no bed for that model. Expected, not a failure to report.
        if (response.status === 404) return null
        if (!response.ok) {
          console.warn('[slicer] bedModel failed', `slicer service at ${baseUrl} returned ${response.status}`)
          continue
        }
        return Buffer.from(await response.arrayBuffer())
      } catch (error) {
        console.warn('[slicer] bedModel failed', `${baseUrl}: ${(error as Error).message}`)
      }
    }
    return null
  }

  /**
   * BambuStudio's measured flush tables (raw text, keyed by `nozzle_flush_dataset` code) from this
   * target's bundled resources, for the editor's flushing-volumes calculation.
   *
   * Returns `{}` rather than throwing when no slicer answers or the engine ships none: the
   * calculation degrades to Studio's colour formula, which is what Studio itself does with a
   * missing data file, so an install with no slicer still gets a working dialog. Parsing belongs to
   * the shared `parseFlushVolumeDataset`, this only moves bytes. See apps/slicer/src/flush-data.ts.
   */
  async flushDatasets(targetId: string | null | undefined): Promise<Record<string, string>> {
    for (const baseUrl of this.baseUrls) {
      try {
        const params = new URLSearchParams()
        if (targetId?.trim()) params.set('targetId', targetId.trim())
        const response = await fetch(`${baseUrl}/flush-data?${params.toString()}`, {
          headers: this.headers(),
          // A handful of kilobytes; the short-request cap is plenty.
          signal: AbortSignal.timeout(Math.min(env.SLICING_REQUEST_TIMEOUT_MS, 10_000))
        })
        if (!response.ok) {
          console.warn('[slicer] flushDatasets failed', `slicer service at ${baseUrl} returned ${response.status}`)
          continue
        }
        const body = await response.json() as { datasets?: unknown }
        if (!body.datasets || typeof body.datasets !== 'object') return {}
        const out: Record<string, string> = {}
        for (const [code, text] of Object.entries(body.datasets as Record<string, unknown>)) {
          if (typeof text === 'string') out[code] = text
        }
        return out
      } catch (error) {
        console.warn('[slicer] flushDatasets failed', `${baseUrl}: ${(error as Error).message}`)
      }
    }
    return {}
  }

  /**
   * Bambu's measured filament mixes from this target's resources, as raw JSON text. Null when no
   * slicer answers or the engine has none: the browser then predicts colours with its own model.
   */
  async measuredMixes(targetId: string | null | undefined): Promise<string | null> {
    for (const baseUrl of this.baseUrls) {
      try {
        const params = new URLSearchParams()
        if (targetId?.trim()) params.set('targetId', targetId.trim())
        const response = await fetch(`${baseUrl}/measured-mixes?${params.toString()}`, {
          headers: this.headers(),
          signal: AbortSignal.timeout(Math.min(env.SLICING_REQUEST_TIMEOUT_MS, 10_000))
        })
        if (!response.ok) {
          console.warn('[slicer] measuredMixes failed', `slicer service at ${baseUrl} returned ${response.status}`)
          continue
        }
        const body = await response.json() as { recipes?: unknown }
        return typeof body.recipes === 'string' ? body.recipes : null
      } catch (error) {
        console.warn('[slicer] measuredMixes failed', `${baseUrl}: ${(error as Error).message}`)
      }
    }
    return null
  }

  /**
   * BambuStudio's OWN computed flush matrix plus the settings it derived it from, so the browser
   * can check our port against the engine that will actually slice (`evaluateFlushCalibration`).
   *
   * A diagnostic: null whenever the engine cannot be probed, which must never break the dialog it
   * checks. The probe runs the CLI without slicing, but it is still a process spawn: callers cache
   * it per target rather than calling it per interaction. See apps/slicer/src/flush-calibration.ts.
   */
  async flushCalibration(targetId: string | null | undefined): Promise<{ settingsJson: string; matrix: string[] } | null> {
    for (const baseUrl of this.baseUrls) {
      try {
        const params = new URLSearchParams()
        if (targetId?.trim()) params.set('targetId', targetId.trim())
        const response = await fetch(`${baseUrl}/flush-calibration?${params.toString()}`, {
          headers: this.headers(),
          // A CLI spawn, so it needs the full slicing budget rather than the short-request cap.
          signal: AbortSignal.timeout(env.SLICING_REQUEST_TIMEOUT_MS)
        })
        if (!response.ok) {
          console.warn('[slicer] flushCalibration failed', `slicer service at ${baseUrl} returned ${response.status}`)
          continue
        }
        const body = await response.json() as { calibration?: { settingsJson?: unknown; matrix?: unknown } | null }
        const calibration = body.calibration
        if (!calibration || typeof calibration.settingsJson !== 'string' || !Array.isArray(calibration.matrix)) return null
        return { settingsJson: calibration.settingsJson, matrix: calibration.matrix.map((entry) => String(entry)) }
      } catch (error) {
        console.warn('[slicer] flushCalibration failed', `${baseUrl}: ${(error as Error).message}`)
      }
    }
    return null
  }

  async run(input: SlicerRunInput): Promise<SlicerRunResult> {
    const baseUrl = this.claimInstance(input.jobId)
    try {
      return await this.runOnInstance(baseUrl, input)
    } finally {
      this.releaseInstance(input.jobId, baseUrl)
    }
  }

  private async runOnInstance(baseUrl: string, input: SlicerRunInput): Promise<SlicerRunResult> {
    const maxArtifactBytes = Math.min(input.maxArtifactBytes ?? env.SLICING_MAX_ARTIFACT_BYTES, env.SLICING_MAX_ARTIFACT_BYTES)
    // The editor's per-plate thumbnails are only needed by the API, which bakes them into the
    // sliced output afterwards. Keep them out of the worker manifest even though the manifest now
    // travels in the body: a large plate set still should not cross this process boundary twice.
    const slicerRequest = 'sceneEdit' in input.request && input.request.sceneEdit?.plateThumbnails
      ? { ...input.request, sceneEdit: { ...input.request.sceneEdit, plateThumbnails: undefined } }
      : input.request
    // Typed against the shared SliceEnvelope so the producer (here) and the slicer's
    // validator (`sliceEnvelopeSchema`) cannot drift.
    const sliceEnvelope: SliceEnvelope = {
      jobId: input.jobId,
      sourceFileName: input.sourceFileName,
      request: slicerRequest,
      maxOutputBytes: maxArtifactBytes,
      profileFiles: input.profileFiles ?? [],
      executionHints: input.executionHints
    }
    const sourceInfo = await stat(input.sourcePath)
    if (!sourceInfo.isFile() || sourceInfo.size <= 0) throw new HttpError(500, text('error.slicing.source-file-missing-or-empty'))
    const upload = buildSliceUploadFrame(sliceEnvelope, input.sourcePath, sourceInfo.size)

    const artifactDir = await mkdtemp(path.join(tmpdir(), 'printstream-slice-'))
    const downloadPath = path.join(artifactDir, 'download.bin')
    const response = await this.runSliceRequest({
      url: `${baseUrl}/slice`,
      body: upload.body,
      contentLength: upload.contentLength,
      outputPath: downloadPath,
      maxArtifactBytes,
      signal: input.signal
    }).catch(async (error) => {
      await rm(downloadPath, { force: true }).catch(() => undefined)
      await rm(artifactDir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    })

    const outputFileName = decodeHeaderValue(response.headers.get('x-printstream-output-file-name'))
    const output = parseOutputLinesHeader(response.headers.get('x-printstream-output-lines'))
    const metadata = parseMetadataHeader(response.headers.get('x-printstream-metadata'))
    const contentLength = parseContentLength(response.headers.get('content-length'))
    if (contentLength != null && contentLength > maxArtifactBytes) {
      await rm(downloadPath, { force: true }).catch(() => undefined)
      await rm(artifactDir, { recursive: true, force: true }).catch(() => undefined)
      throw slicedArtifactTooLargeError()
    }

    const downloadInfo = await stat(downloadPath)
    if (!downloadInfo.isFile() || downloadInfo.size <= 0) {
      await rm(downloadPath, { force: true }).catch(() => undefined)
      await rm(artifactDir, { recursive: true, force: true }).catch(() => undefined)
      throw new HttpError(502, text('error.slicing.service-empty-artifact'))
    }
    if (downloadInfo.size > maxArtifactBytes) {
      await rm(downloadPath, { force: true }).catch(() => undefined)
      await rm(artifactDir, { recursive: true, force: true }).catch(() => undefined)
      throw slicedArtifactTooLargeError()
    }

    const artifactPath = path.join(artifactDir, outputFileName || `${input.jobId}.gcode.3mf`)
    if (artifactPath !== downloadPath) {
      await rename(downloadPath, artifactPath)
    }
    return {
      outputFileName,
      output,
      metadata,
      artifactPath
    }
  }

  /**
   * Poll the instance running `jobId` for its live CLI output.
   *
   * The outcomes are reported SEPARATELY rather than collapsed into "no output": the caller uses
   * them as a watchdog (`slicer-contact.ts`), and "the instance says it has never heard of this
   * job" means something very different from "nothing new yet". Collapsing them is what let a
   * slice whose service had restarted keep reporting its healthy "Slicing..." heartbeat until the
   * 30-minute request ceiling.
   */
  async progress(jobId: string): Promise<SlicerProgressResult> {
    // Progress must be read from the instance running the job; before the job
    // is claimed (or after it finishes) there is nothing to poll.
    const baseUrl = this.jobInstances.get(jobId)
    if (!baseUrl) return { kind: 'unclaimed' }
    try {
      const response = await fetch(`${baseUrl}/jobs/${encodeURIComponent(jobId)}`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(Math.min(env.SLICING_REQUEST_TIMEOUT_MS, 10_000))
      })
      // The instance we dispatched to is up and does not have this job: it restarted (losing its
      // in-memory job table) or was replaced. The slice is gone, whatever the open POST looks like.
      if (response.status === 404) return { kind: 'unknown' }
      if (!response.ok) {
        const reason = `slicer service returned ${response.status}`
        console.warn('[slicer] progress failed', reason)
        return { kind: 'unreachable', reason }
      }
      const body = await response.json().catch(() => null) as { output?: unknown } | null
      return { kind: 'output', lines: parseOutputLines(body?.output) }
    } catch (error) {
      const reason = (error as Error).message
      console.warn('[slicer] progress failed', reason)
      return { kind: 'unreachable', reason }
    }
  }

  /**
   * The engines each configured instance offers, as ONE answer.
   *
   * Fanned out because `SLICER_SERVICE_URL` may name several identical sidecars
   * (production runs two) and a slice lands on whichever is least busy. An
   * engine present on only some instances is therefore not usable: it would
   * slice or fail depending on routing. So an engine reads as installed only
   * when EVERY instance has it, and a partial state surfaces as not-installed,
   * which the install below then repairs.
   */
  async listEngines(): Promise<SlicerEngineListing | null> {
    if (this.baseUrls.length === 0) return null
    const responses = await Promise.all(this.baseUrls.map(async (baseUrl) => {
      try {
        const response = await fetch(`${baseUrl}/engines`, {
          headers: this.headers(),
          signal: AbortSignal.timeout(Math.min(env.SLICING_REQUEST_TIMEOUT_MS, 15_000))
        })
        if (!response.ok) {
          console.warn('[slicer] engines listing failed', `${baseUrl} returned ${response.status}`)
          return null
        }
        return await response.json() as SlicerEngineListing
      } catch (error) {
        console.warn('[slicer] engines listing failed', error instanceof Error ? error.message : error)
        return null
      }
    }))
    const reachable = responses.filter((entry): entry is SlicerEngineListing => entry !== null)
    // An unreachable instance is not an empty one: reporting engines as absent
    // because a sidecar was restarting would invite a pointless reinstall.
    if (reachable.length !== this.baseUrls.length) return null

    const first = reachable[0]!
    return {
      ...first,
      engines: first.engines.map((engine) => ({
        ...engine,
        installed: reachable.every((listing) =>
          listing.engines.find((candidate) => candidate.id === engine.id)?.installed === true)
      }))
    }
  }

  /**
   * Start an install, or perform a removal, on EVERY instance.
   *
   * Both calls return promptly: the slicer answers an install with 202 and does
   * the download in the background, so nothing here waits on a multi-hundred-
   * megabyte transfer. Progress is read back through {@link listEngines}, which
   * is also what makes a partial state visible, an engine reads as installed
   * only once every instance has it.
   *
   * Issued to all instances together. They are separate containers with
   * separate volumes, and serialising would leave the fleet inconsistent for
   * however long the first download took.
   *
   * A failure names the instance. The others keep whatever they did, which the
   * listing reports honestly rather than hiding.
   */
  async changeEngine(id: string, action: 'install' | 'remove'): Promise<void> {
    if (this.baseUrls.length === 0) throw new HttpError(503, text('error.slicing.slicer-service-not-configured'))
    const failures: string[] = []
    await Promise.all(this.baseUrls.map(async (baseUrl) => {
      const url = action === 'install'
        ? `${baseUrl}/engines/${encodeURIComponent(id)}/install`
        : `${baseUrl}/engines/${encodeURIComponent(id)}`
      try {
        const response = await fetch(url, {
          method: action === 'install' ? 'POST' : 'DELETE',
          headers: this.headers(),
          // Seconds, not minutes: this only starts the work. A removal deletes a
          // directory, which is also quick.
          signal: AbortSignal.timeout(60_000)
        })
        if (!response.ok) {
          const detail = await response.text().catch(() => '')
          failures.push(`${baseUrl}: ${response.status} ${detail}`.trim())
        }
      } catch (error) {
        failures.push(`${baseUrl}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }))
    if (failures.length > 0) {
      throw new Error(`Could not ${action} ${id} on ${failures.length} slicer instance(s): ${failures.join('; ')}`)
    }
  }

  private headers(): Record<string, string> {
    return env.SLICER_SERVICE_TOKEN ? { Authorization: `Bearer ${env.SLICER_SERVICE_TOKEN}` } : {}
  }

  /**
   * Assigns a slice to the least-busy instance (first configured wins ties)
   * and records the job -> instance binding for progress routing. The caller
   * must pair this with {@link releaseInstance} (run() does, in a finally).
   */
  private claimInstance(jobId: string): string {
    if (this.baseUrls.length === 0) throw new HttpError(503, text('error.slicing.slicer-service-not-configured'))
    let chosen = this.baseUrls[0]!
    let chosenInflight = this.inflight.get(chosen) ?? 0
    for (const baseUrl of this.baseUrls) {
      const count = this.inflight.get(baseUrl) ?? 0
      if (count < chosenInflight) {
        chosen = baseUrl
        chosenInflight = count
      }
    }
    this.inflight.set(chosen, chosenInflight + 1)
    this.jobInstances.set(jobId, chosen)
    return chosen
  }

  private releaseInstance(jobId: string, baseUrl: string): void {
    const count = this.inflight.get(baseUrl) ?? 0
    this.inflight.set(baseUrl, Math.max(0, count - 1))
    this.jobInstances.delete(jobId)
  }

  private async runSliceRequest(input: {
    url: string
    body: Readable
    contentLength: number
    outputPath: string
    maxArtifactBytes: number
    signal: AbortSignal
  }): Promise<{ headers: Headers }> {
    const requestBody = Readable.toWeb(input.body) as unknown as BodyInit
    // Bound the slice (the long call) by SLICING_REQUEST_TIMEOUT_MS combined with the caller's
    // cancel signal, otherwise a slicer that stalls mid-stream leaves the job slicing forever,
    // holding a concurrency slot. The timeout aborts both the fetch and the body pipeline below.
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(env.SLICING_REQUEST_TIMEOUT_MS)])
    const requestInit: RequestInit & { duplex: 'half'; dispatcher: Agent } = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(input.contentLength),
        ...this.headers()
      },
      body: requestBody,
      duplex: 'half',
      // Disable undici's header/body timeouts for the slice; the AbortSignal above is the real ceiling.
      dispatcher: sliceRequestDispatcher,
      signal
    }
    const response = await fetch(input.url, requestInit).catch((error: unknown) => {
      throw normalizeSlicerServiceTransportError(error, signal)
    })

    if (!response.ok) {
      const body = await response.arrayBuffer().catch(() => new ArrayBuffer(0))
      const parsed = parseJsonBuffer(Buffer.from(body)) as { error?: unknown; errorText?: unknown; output?: unknown } | null
      const output = parseOutputLines(parsed?.output)
      if (typeof parsed?.error === 'string') {
        // The service's English reason is relayed as it came, with its catalog text when it sent
        // text this build can render. An older service sends English only; its host-runtime
        // refusal is the one reason the API still words itself.
        const serviceText = readServiceErrorText(parsed.errorText)
        if (serviceText) throw new SlicerServiceError(parsed.error, output, serviceText)
        throw new SlicerServiceError(slicerRuntimeErrorText(parsed.error) ?? parsed.error, output)
      }
      throw new SlicerServiceError(text('error.slicing.service-returned-status', { status: response.status }), output)
    }

    if (!response.body) {
      throw new HttpError(502, text('error.slicing.service-empty-response'))
    }

    const contentLength = parseContentLength(response.headers.get('content-length'))
    if (contentLength != null && contentLength > input.maxArtifactBytes) {
      throw slicedArtifactTooLargeError()
    }

    let receivedBytes = 0
    const enforceSizeLimit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        receivedBytes += chunk.byteLength
        callback(receivedBytes > input.maxArtifactBytes
          ? slicedArtifactTooLargeError()
          : null, chunk)
      }
    })

    await pipeline(
      Readable.fromWeb(response.body as unknown as NodeReadableStream),
      enforceSizeLimit,
      createWriteStream(input.outputPath)
    ).catch((error: unknown) => {
      if (signal.aborted) {
        throw buildAbortError(signal)
      }
      throw normalizeSlicerServiceTransportError(error, signal)
    })

    return { headers: response.headers }
  }
}

/** The refusal for a sliced file larger than the caller's or the server's ceiling. */
function slicedArtifactTooLargeError(): HttpError {
  return new HttpError(413, text('error.slicing.sliced-artifact-too-large'))
}

function buildAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason
  return new Error(typeof signal.reason === 'string' && signal.reason ? signal.reason : 'The operation was aborted')
}

function normalizeSlicerServiceTransportError(error: unknown, signal: AbortSignal): Error {
  if (signal.aborted) return buildAbortError(signal)
  if (!(error instanceof Error)) {
    return new Error(String(error))
  }

  const causeCode = getErrorCauseCode(error)
  if (causeCode === 'HPE_HEADER_OVERFLOW') {
    return new HttpError(502, text('error.slicing.service-oversized-headers'))
  }
  if (error.name === 'AbortError') {
    return buildAbortError(signal)
  }
  if (error.message.trim().toLowerCase() === 'fetch failed') {
    return new HttpError(502, causeCode
      ? text('error.slicing.service-unreachable-code', { code: causeCode })
      : text('error.slicing.service-unreachable'))
  }
  return error
}

function getErrorCauseCode(error: Error): string | null {
  const candidate = (error as { cause?: unknown }).cause
  if (!candidate || typeof candidate !== 'object') return null
  const code = (candidate as { code?: unknown }).code
  return typeof code === 'string' && code.trim().length > 0 ? code.trim() : null
}

function parseJsonBuffer(buffer: Buffer): unknown {
  if (buffer.byteLength <= 0) return null
  try {
    return JSON.parse(buffer.toString('utf8'))
  } catch {
    return null
  }
}

function parseContentLength(value: string | null | undefined): number | null {
  if (!value) return null
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function parseSlicerTargets(value: unknown): SlicingTargetDescriptor[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const parsed = slicingTargetDescriptorSchema.safeParse(entry)
    return parsed.success ? [parsed.data] : []
  })
}

/**
 * Parse the slicer's `/profiles` response through the SHARED summary schema.
 *
 * Deliberately not a hand-written field list: this used to rebuild each summary
 * field by field, so every field added to `slicingPresetSummarySchema` was
 * silently dropped here on its way to the browser: `filamentIsSupport` and
 * `layerHeight` both arrived at the API and never reached the slice dialog
 * (issue #66). Validating against the schema keeps this hop honest as the
 * contract grows.
 *
 * Non-conforming entries are skipped rather than failing the whole catalogue: a
 * single malformed preset must not blank the slice dialog.
 */
function parseProfiles(value: unknown): SlicingPresetSummary[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const parsed = slicingPresetSummarySchema.safeParse(entry)
    // Builtin presets are the only kind the slicer owns; a `custom` preset coming
    // back from it would shadow the workspace's own stored presets.
    if (!parsed.success || parsed.data.source !== 'builtin') return []
    return [parsed.data]
  })
}

function decodeHeaderValue(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function parseOutputLinesHeader(value: string | null | undefined): SlicingOutputLine[] {
  if (!value) return []
  try {
    return parseOutputLines(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
  } catch {
    return []
  }
}

/**
 * Parse the worker's slice output lines through the SHARED schema, for the same
 * reason as {@link parseProfiles}, a hand-listed field set silently drops
 * anything the contract grows (issue #66).
 *
 * `createdAt` is stamped here when the worker omitted it rather than rejecting
 * the line: these lines are the only diagnostic trail a failed slice leaves, so
 * losing one to a missing timestamp costs more than the timestamp is worth.
 */
function parseOutputLines(value: unknown): SlicingOutputLine[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (typeof entry !== 'object' || entry == null) return []
    const record = entry as Record<string, unknown>
    const candidate = typeof record.createdAt === 'string'
      ? record
      : { ...record, createdAt: new Date().toISOString() }
    const parsed = slicingOutputLineSchema.safeParse(candidate)
    if (parsed.success) return [parsed.data]
    // A malformed `messageText` costs only the translation, never the line: the English `text`
    // is still the diagnostic trail.
    const { messageText: _messageText, ...english } = candidate as Record<string, unknown>
    const fallback = slicingOutputLineSchema.safeParse(english)
    return fallback.success ? [fallback.data] : []
  })
}

function parseMetadataHeader(value: string | null | undefined): SlicingMetadata {
  if (!value) return undefined
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    const result = slicingMetadataSchema.safeParse(parsed)
    return result.success ? result.data : undefined
  } catch {
    return undefined
  }
}

/**
 * The slicer service's `errorText` for a failed slice, or null when it sent none, sent something
 * that is not catalog text, or names a key this build does not know (a newer service), in which
 * case its English is shown.
 */
function readServiceErrorText(value: unknown): LocalizedText | null {
  const parsed = localizedTextSchema.safeParse(value)
  return parsed.success && hasMessageText(parsed.data) ? parsed.data : null
}

/**
 * The host-runtime refusal for a slicer binary built against a newer glibc/libstdc++ than this
 * image has (the loader's "version `GLIBCXX_3.4.30' not found" lines), naming the missing
 * versions; null for any other reason, which is relayed as it came.
 */
function slicerRuntimeErrorText(message: string): LocalizedText | null {
  if (!message || !/GLIBCXX_|GLIBC_/i.test(message) || !/version `[^']+' not found/i.test(message)) {
    return null
  }
  const missingVersions = Array.from(new Set(
    message
      .split(/\r?\n/)
      .flatMap((line) => {
        const match = line.match(/version `([^']+)' not found/i)
        return match?.[1] ? [match[1]] : []
      })
  ))
  // The versions are symbol names, not language, so they are inserted as one value.
  return missingVersions.length > 0
    ? text('error.slicing.runtime-incompatible-versions', { versions: missingVersions.join(', ') })
    : text('error.slicing.runtime-incompatible')
}

export const slicerClient = new SlicerClient()

/**
 * Coerces a resolved BambuStudio config record into the serialized-string form
 * the process-settings editor expects (scalars as strings, vectors as string
 * arrays). Nested objects are dropped.
 */
function normalizeResolvedConfig(record: Record<string, unknown>): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string') result[key] = value
    else if (typeof value === 'number' || typeof value === 'boolean') result[key] = String(value)
    else if (Array.isArray(value)) {
      result[key] = value.map((entry) => typeof entry === 'string' ? entry : String(entry))
    }
  }
  return result
}

export interface SlicerEngineSummary {
  id: string
  label: string
  version: string
  slicerName: string
  prerelease: boolean
  installed: boolean
  downloadBytes: number
  installBytes: number
  /** In-flight or failed work on this engine; null when nothing is happening. */
  status: SlicerEngineInstallStatus | null
}

export interface SlicerEngineListing {
  defaultTargetId: string | null
  engines: SlicerEngineSummary[]
  /** False where no engine can run on the slicer's platform (Linux on ARM). */
  platformSupported: boolean
}
