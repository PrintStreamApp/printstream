/**
 * Slice every plate of a project in an engine run of its own and combine the results.
 *
 * Used where the engine cannot export all plates at once (`all-plate-fallback.ts`), and where it
 * could but gave up because one plate failed. A plate that fails is left out of the result and
 * reported (`plate-failure.ts`); the slice fails only when no plate succeeds.
 */
import path from 'node:path'
import { text, type LocalizedText, type SlicePlateFailure, type SlicingOutputLine } from '@printstream/shared'
import type { InstalledNozzleLayout } from '@printstream/shared/three-mf'
import { mergeAllPlateOutputs } from './all-plate-fallback.js'
import { buildCliArgs } from './cli-args.js'
import { executeCli } from './cli-process.js'
import type { EngineWarningCollector } from './engine-warnings.js'
import { assertResultUsesInstalledNozzles } from './installed-nozzle-checks.js'
import type { SlicedArtifactMetadata } from './output-metadata.js'
import { boundPlateFailures, isPlateFailure, plateFailureReason } from './plate-failure.js'
import { SliceFailure } from './slice-failure.js'
import { appendStatusLine } from './slice-output.js'
import { normalizeCliOutput } from './slice-output-files.js'
import type { RuntimeSlicerTarget } from './slicer-targets.js'
import { readZipEntryText } from './zip-io.js'

export interface PlateByPlateInput {
  slicerTarget: RuntimeSlicerTarget
  inputPath: string
  outputPath: string
  outputFileName: string
  outputLines: SlicingOutputLine[]
  /** The plates to slice, 1-based; empty plates are already left out. */
  plateIds: number[]
  /** Settings, skipped objects and everything else each run gets, beside its plate. */
  profileArgs: string[]
  metadata: SlicedArtifactMetadata | null
  /** Refuses a plate whose materials the printer's nozzles cannot print, before the engine sees it. */
  assertPlatePrintable: (plate: number) => void
  /** The installed hotends to hold each plate's result against; null when unknown. */
  installedNozzles: InstalledNozzleLayout | null
  supportedFlags: ReadonlySet<string>
  /** Manual dual-nozzle assignment to pin on the CLI; null when nozzle mode stays automatic. */
  manualFilamentMap: string[] | null
  bambuHomeDir: string
  bambuConfigDir: string
  bambuCacheDir: string
  bambuDataDir: string
  jobKey: string
  jobTempDir: string
  maxOutputBytes: number
  /** Client-cancel signal, forwarded to executeCli to kill the CLI child. */
  signal?: AbortSignal
  /** Reads each plate's run for the engine's non-fatal warnings. */
  engineWarnings?: EngineWarningCollector
}

/** @returns The plates that could not be sliced; empty when the result holds them all. */
export async function slicePlatesSeparately(input: PlateByPlateInput): Promise<SlicePlateFailure[]> {
  const plateOutputs: Array<{ plate: number; filePath: string }> = []
  const failures: Array<{ plate: number; reason: LocalizedText }> = []

  for (const plate of input.plateIds) {
    appendStatusLine(input.outputLines, text('slicing.progress.plate', { index: plate, count: Math.max(...input.plateIds) }))
    try {
      plateOutputs.push({ plate, filePath: await sliceOnePlate(input, plate) })
    } catch (error) {
      if (input.signal?.aborted || !isPlateFailure(error)) throw error
      const reason = plateFailureReason(error.text)
      failures.push({ plate, reason })
      // Said at once, so whoever watches can cancel instead of waiting for the other plates.
      appendStatusLine(input.outputLines, text('slicing.progress.plate-failed', { plate, reason }))
    }
  }

  const [firstFailure] = failures
  if (plateOutputs.length === 0 && firstFailure) throw new SliceFailure(text('slicer.error.every-plate-failed', firstFailure))
  appendStatusLine(input.outputLines, text('slicing.progress.combining-plates'))
  await mergeAllPlateOutputs({ outputPath: input.outputPath, plateOutputs })
  return boundPlateFailures(failures)
}

/** Slice one plate into a file of its own beside the final output, and return its path. */
async function sliceOnePlate(input: PlateByPlateInput, plate: number): Promise<string> {
  const outputDir = path.dirname(input.outputPath)
  const outputFileName = buildPlateOutputFileName(input.outputFileName, plate)
  const outputPath = path.join(outputDir, outputFileName)
  const { bambuHomeDir, bambuConfigDir, bambuCacheDir, bambuDataDir, slicerTarget, supportedFlags, engineWarnings } = input
  const engineDirs = { bambuHomeDir, bambuConfigDir, bambuCacheDir, bambuDataDir }

  input.assertPlatePrintable(plate)
  engineWarnings?.beginRun(plate)
  await executeCli({
    slicerTarget,
    args: buildCliArgs({
      slicerTarget,
      inputPath: input.inputPath,
      outputPath,
      outputFileName,
      plate,
      supportedFlags,
      profileArgs: input.profileArgs,
      manualFilamentMap: input.manualFilamentMap,
      removedFlags: ['--export-json'],
      removedStandaloneFlags: [],
      ...engineDirs
    }),
    outputPath,
    outputLines: input.outputLines,
    onOutput: engineWarnings ? (channel, chunk) => engineWarnings.noteOutput(channel, chunk) : undefined,
    supportedFlags,
    ...engineDirs,
    jobKey: input.jobKey,
    jobTempDir: input.jobTempDir,
    maxOutputBytes: input.maxOutputBytes,
    signal: input.signal
  })
  await normalizeCliOutput({ outputPath, outputDir, outputFileName, metadata: input.metadata })
  await assertFileUsesInstalledNozzles(outputPath, input.installedNozzles)
  return outputPath
}

/** {@link assertResultUsesInstalledNozzles} for a sliced project file. */
export async function assertFileUsesInstalledNozzles(filePath: string, layout: InstalledNozzleLayout | null): Promise<void> {
  if (!layout) return
  assertResultUsesInstalledNozzles(await readZipEntryText(filePath, 'Metadata/slice_info.config').catch(() => null), layout)
}

function buildPlateOutputFileName(outputFileName: string, plate: number): string {
  const dotIndex = outputFileName.indexOf('.')
  if (dotIndex < 0) return `${outputFileName}-plate-${plate}`
  return `${outputFileName.slice(0, dotIndex)}-plate-${plate}${outputFileName.slice(dotIndex)}`
}
