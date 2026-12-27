/**
 * Prepare a completed CLI result for the HTTP response.
 *
 * Legacy packages may need metadata repair, missing plate thumbnails, or plain G-code extraction.
 * Read package usage before extraction, then validate the final bytes and merge engine timing.
 * The slice route owns the response stream and disconnect cleanup.
 */
import { stat } from 'node:fs/promises'
import { isDirectPrintableFileName, text, type SliceNotice, type SlicePlateFailure, type SlicingInstalledNozzle, type SlicingMetadata } from '@printstream/shared'
import { SliceFailure } from './slice-failure.js'
import { finishEngineWarnings, type EngineWarningCollector } from './engine-warnings.js'
import { backfillPlateThumbnails } from './all-plate-fallback.js'
import { readSlicedOutputTiming } from './gcode-header.js'
import { type SlicedArtifactMetadata } from './output-metadata.js'
import { rewriteRetractionCalibration } from './retraction-calibration.js'
import { tryReadSlicingMetadata } from './slice-result-metadata.js'
import { extractGcodeFromPackagedOutput, fillPackagedPrinterModelId, normalizeCliOutput } from './slice-output-files.js'
import { mergeSlicedOutputTiming, mergeSlicedOutputUsage, parseSlicedOutputUsage } from './sliced-output-usage.js'
import { readThreeMfProjectSettings } from './three-mf-project-settings.js'
import { readZipEntryText } from './zip-io.js'
import { assertResultUsesInstalledNozzles } from './installed-nozzle-checks.js'
import { assertResultPrintsOnPinnedNozzle } from './pinned-nozzle.js'
import type { InstalledNozzleLayout } from '@printstream/shared/three-mf'

export class SliceOutputLimitError extends SliceFailure {
  constructor() {
    super(text('slicer.error.output-too-large'))
  }
}

/** Return final file size and metadata after all format-specific output work has completed. */
export async function prepareSlicedResult(input: {
  outputPath: string
  outputDir: string
  outputFileName: string
  originalInputPath: string
  retractionCalibration: boolean
  metadata: SlicedArtifactMetadata | null
  /** The model sliced for, used only when the result itself names no known printer. */
  printerModel: string | null
  maxOutputBytes: number
  /** The installed hotends the engine was told about, to hold the result against; null when unknown. */
  installedNozzles?: InstalledNozzleLayout | null
  /** The one nozzle the slice had to print with; null for every slice but a calibration's. */
  pinnedNozzle?: SlicingInstalledNozzle | null
  /** What the result has to say about how it was sliced (`slice-notices.ts`). */
  notices?: SliceNotice[]
  /** Plates missing from the result because they could not be sliced. */
  failedPlates?: SlicePlateFailure[]
  /** What the engine warned about while slicing; its warnings join the returned metadata. */
  engineWarnings?: EngineWarningCollector
}): Promise<{ size: number; metadata: SlicingMetadata }> {
  await normalizeCliOutput({
    outputPath: input.outputPath,
    outputDir: input.outputDir,
    outputFileName: input.outputFileName,
    metadata: input.metadata
  })

  // The ordinary route stamps the ID from the request along with the other metadata.
  if (!input.metadata && input.outputFileName.toLowerCase().endsWith('.3mf')) {
    await fillPackagedPrinterModelId(input.outputPath, input.printerModel)
  }

  // The CLI can skip plate thumbnails when GL is unavailable. The original project retains
  // the previews that a legacy prepared copy may have stripped.
  if (input.outputFileName.toLowerCase().endsWith('.3mf')) {
    await backfillPlateThumbnails(input.outputPath, input.originalInputPath)
  }

  if (input.retractionCalibration) {
    await rewriteRetractionCalibration(input.outputPath)
  }

  // Plain G-code extraction discards slice_info.config, so collect its material usage first.
  const sliceInfoXml = await readZipEntryText(input.outputPath, 'Metadata/slice_info.config').catch(() => null)
  // The engine adds hotends of its own rather than refuse a material, and still reports success.
  assertResultUsesInstalledNozzles(sliceInfoXml, input.installedNozzles ?? null)
  if (input.pinnedNozzle) {
    const settings = await readThreeMfProjectSettings(input.outputPath).catch(() => null)
    assertResultPrintsOnPinnedNozzle(sliceInfoXml, settings, input.pinnedNozzle)
  }
  const packagedUsage = sliceInfoXml == null ? null : parseUsageOrNull(sliceInfoXml, await outputTargetsNozzleRack(input.outputPath))
  if (input.outputFileName.toLowerCase().endsWith('.gcode')) {
    const extracted = await extractGcodeFromPackagedOutput(input.outputPath)
    if (!extracted) {
      throw new SliceFailure(text('slicer.error.no-plain-gcode'))
    }
  }

  const info = await stat(input.outputPath)
  if (!info.isFile() || info.size <= 0) throw new SliceFailure(text('slicer.error.no-output-file'))
  if (info.size > input.maxOutputBytes) throw new SliceOutputLimitError()
  if (!isDirectPrintableFileName(input.outputFileName)) throw new SliceFailure(text('slicer.error.output-not-printable'))

  const estimates = mergeSlicedOutputTiming(
    mergeSlicedOutputUsage(await tryReadSlicingMetadata(input.outputDir, input.outputFileName), packagedUsage),
    await readSlicedOutputTiming(input.outputPath)
  )
  // Before the engine's warnings, which take whatever room the header has left.
  const said = {
    ...(input.notices?.length ? { notices: input.notices } : {}),
    ...(input.failedPlates?.length ? { failedPlates: input.failedPlates } : {})
  }
  const metadata = Object.keys(said).length > 0 ? { ...(estimates ?? {}), ...said } : estimates
  if (!input.engineWarnings) return { size: info.size, metadata }

  // A warning never changes the outcome: the slice succeeded, and this only describes it.
  const warnings = await finishEngineWarnings({
    collector: input.engineWarnings,
    workDir: input.outputDir,
    sliceInfoXml,
    otherMetadataJsonBytes: Buffer.byteLength(JSON.stringify(metadata ?? {}), 'utf8')
  })
  return { size: info.size, metadata: Object.keys(warnings).length > 0 ? { ...(metadata ?? {}), ...warnings } : metadata }
}

/** Packaged material usage, or null when the slice info cannot be read as one. */
function parseUsageOrNull(sliceInfoXml: string, nameEveryNozzle: boolean): ReturnType<typeof parseSlicedOutputUsage> {
  try {
    return parseSlicedOutputUsage(sliceInfoXml, { nameEveryNozzle })
  } catch {
    return null
  }
}

/**
 * Whether the sliced project is for a printer with a nozzle rack: one of its extruders can hold
 * several nozzles. An unreadable project reads as no rack, which only leaves a label out.
 */
async function outputTargetsNozzleRack(outputPath: string): Promise<boolean> {
  try {
    const settings = JSON.parse(await readZipEntryText(outputPath, 'Metadata/project_settings.config')) as Record<string, unknown>
    return [settings.extruder_max_nozzle_count].flat().some((count) => Number(count) > 1)
  } catch {
    return false
  }
}
