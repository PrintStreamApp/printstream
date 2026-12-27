/**
 * Execute one slice after the 3MF input is prepared.
 *
 * This module owns runtime profile materialization, the CLI invocation, and when to slice plate by
 * plate (`plate-by-plate.ts`). The HTTP entrypoint owns request bounds, cancellation signals, and response streaming.
 * Prepared projects skip legacy profile and project-settings authoring by policy.
 */
import path from 'node:path'
import { text, type LocalizedText, type SliceNotice, type SlicePlateFailure, type SlicingInstalledNozzle, type SlicingNozzleInventory, type SlicingOutputLine, type SlicingPresetFile, type SlicingToolhead } from '@printstream/shared'
import { readPlateIds, resolveAllPlateExecutionModel, shouldUseAllPlateMergeFallback } from './all-plate-fallback.js'
import { ensurePositionalInputArgument, insertArgsBeforePositionalInput, splitArgsTemplate, stripUnsupportedFlagArguments } from './cli-args.js'
import { executeCli } from './cli-process.js'
import type { EngineWarningCollector } from './engine-warnings.js'
import { prepareProfileArgs } from './cli-profile-materialization.js'
import { selectCliProfileFiles, selectPreparedRuntimeProfileFiles, selectSettingsExportProfileFiles } from './cli-profile-selection.js'
import { env } from './env.js'
import { buildFilamentMapArgs } from './filament-map-args.js'
import { type FilamentSlotRequest } from './filament-slot-coverage.js'
import { buildInstalledNozzleArgs, resolveInstalledNozzleLayout } from './installed-nozzle-args.js'
import { assertNozzlesPrintMaterials, materialName, printsSeveralMaterials, readFilamentPresetProfiles } from './installed-nozzle-checks.js'
import {
  INSTALLED_NOZZLES_MIN_ENGINE,
  applyNozzleFlowsToProjectSettings,
  findMissingNozzleSize,
  isHandMadeFilamentMapMode,
  modelSettingsCarriesManualFilamentMap,
  type InstalledNozzleLayout
} from '@printstream/shared/three-mf'
import { compareVersions } from './engines/manifest.js'
import { readOptionalZipEntryText } from './zip-io.js'
import { prepareMixedNozzleArgs } from './mixed-nozzle-args.js'
import { pinProjectToNozzle } from './pinned-nozzle.js'
import { assertFileUsesInstalledNozzles, slicePlatesSeparately, type PlateByPlateInput } from './plate-by-plate.js'
import { isPlateFailure } from './plate-failure.js'
import { type SlicedArtifactMetadata } from './output-metadata.js'
import { slicerInputPolicy } from './prepared-input-policy.js'
import { preparePrimeTowerArgs } from './prime-tower-args.js'
import { ensureEmbeddedProjectSettings } from './project-settings-fallback.js'
import { buildSkipObjectsArgs, deriveSkipObjectIdentifyIds } from './skip-objects.js'
import { appendDiagnosticLine, appendStatusLine } from './slice-output.js'
import { type RuntimeSlicerTarget } from './slicer-targets.js'
import { rewriteThreeMfProjectSettings } from './three-mf-project-rewrite.js'
import { readThreeMfProjectSettings } from './three-mf-project-settings.js'
import { appendNotice, keepNotice } from './slice-notices.js'

export async function runCli(input: {
  slicerTarget: RuntimeSlicerTarget
  inputPath: string
  outputPath: string
  outputFileName: string
  outputLines: SlicingOutputLine[]
  plate: number
  profileFiles: SlicingPresetFile[]
  processSettingOverrides: Record<string, string | string[]>
  /** Project-local machine overrides, applied onto the MACHINE preset file for the same reason. */
  machineSettingOverrides: Record<string, string | string[]>
  filamentSettingOverrides: Record<string, string | string[]>
  /** Per-material "tune" overrides keyed by 1-based project filament SLOT (from the material dialog). */
  perMaterialFilamentOverrides: Record<number, Record<string, string | string[]>>
  /** The request's filament mappings, one per project slot; drives `--load-filaments` coverage. */
  filamentSlots: readonly FilamentSlotRequest[]
  metadata: SlicedArtifactMetadata | null
  supportedFlags: ReadonlySet<string>
  rewroteProjectSettings: boolean
  /** Manual dual-nozzle assignment to pin on the CLI; null when nozzle mode stays automatic. */
  manualFilamentMap: string[] | null
  /** The target printer's installed hotends, when the API could read them off a nozzle rack. */
  nozzleInventory: SlicingNozzleInventory | null
  /** The nozzle flow asked for per toolhead; a browser-prepared project already carries it. */
  toolheads?: readonly SlicingToolhead[]
  /** Collects what the result has to say about how it was sliced. */
  notices?: SliceNotice[]
  /** The one nozzle to slice for (a calibration test); null for every other slice. */
  pinnedNozzle?: SlicingInstalledNozzle | null
  /** Whether the slice is for a real printer, whose hotends would be used if they could be read. */
  targetsRealPrinter: boolean
  /** The request's explicit "slice it anyway" for a project newer than this engine. */
  allowNewerProjectFile: boolean
  /** Whether the browser already authored the complete project handed to the engine. */
  inputPolicy: ReturnType<typeof slicerInputPolicy>
  /** API-resolved model used only for engine strategy, never project metadata authoring. */
  executionPrinterModel: string | null
  bambuHomeDir: string
  bambuConfigDir: string
  bambuCacheDir: string
  bambuDataDir: string
  jobKey: string
  jobTempDir: string
  maxOutputBytes: number
  /** Aborted when the API client cancels the slice; kills the CLI child so the slot frees. */
  signal?: AbortSignal
  /** Reads each slice run's output for the engine's non-fatal warnings. */
  engineWarnings?: EngineWarningCollector
}): Promise<{
  /** The installed hotends the engine was told about; null when it sliced on its own assumptions. */
  installedNozzles: InstalledNozzleLayout | null
  /** Plates of an all-plates slice that are missing from the result, and why. */
  failedPlates: SlicePlateFailure[]
}> {
  const supportedFlags = input.supportedFlags
  const cliProfileFiles = input.inputPolicy.loadRequestProfiles
    ? selectCliProfileFiles(input.profileFiles, { rewroteProjectSettings: input.rewroteProjectSettings })
    : selectPreparedRuntimeProfileFiles(input.profileFiles)
  const profileArgs = input.inputPolicy.loadRequestProfiles || cliProfileFiles.length > 0
    ? await prepareProfileArgs({
        profileFiles: cliProfileFiles,
        workDir: path.dirname(input.outputPath),
        profileDir: input.slicerTarget.profileDir,
        inputPath: input.inputPath,
        filamentSlots: input.filamentSlots,
        processSettingOverrides: input.processSettingOverrides,
        machineSettingOverrides: input.machineSettingOverrides,
        filamentSettingOverrides: input.filamentSettingOverrides,
        perMaterialFilamentOverrides: input.perMaterialFilamentOverrides,
        includeFilamentProfiles: input.inputPolicy.loadRequestProfiles,
        log: (message) => appendDiagnosticLine(input.outputLines, message)
      })
    : []
  // A "from scratch" scaffold 3MF (calibration prints, new-project saves) carries the BBL marker
  // but no, or only a partial, embedded project_settings.config, which segfaults the CLI's
  // BBL-project loader. Synthesize/complete it from the slice's own profiles so it loads; a no-op
  // for real projects that already embed a complete one. Runs before the all-plate branch so a
  // multi-plate scaffold's per-plate slices load too.
  //
  // The export gets its OWN arg set: it loads no 3MF, so unlike the slice it needs the machine
  // profile handed to it explicitly (see `selectSettingsExportProfileFiles`). Only re-materialized
  // when the slice's selection actually dropped something, and silently: the caller already
  // logged whatever `prepareProfileArgs` had to say about this same file set.
  const exportProfileFiles = input.inputPolicy.ensureEmbeddedProjectSettings
    ? selectSettingsExportProfileFiles(input.profileFiles)
    : []
  let exportProfileArgs: string[] = []
  if (input.inputPolicy.ensureEmbeddedProjectSettings) {
    exportProfileArgs = exportProfileFiles.length === cliProfileFiles.length
      ? profileArgs
      : await prepareProfileArgs({
        profileFiles: exportProfileFiles,
        workDir: path.dirname(input.outputPath),
        profileDir: input.slicerTarget.profileDir,
        inputPath: input.inputPath,
        filamentSlots: input.filamentSlots,
        processSettingOverrides: input.processSettingOverrides,
        machineSettingOverrides: input.machineSettingOverrides,
        filamentSettingOverrides: input.filamentSettingOverrides,
        perMaterialFilamentOverrides: input.perMaterialFilamentOverrides
      })
  }
  const completeInputPath = input.inputPolicy.ensureEmbeddedProjectSettings
    ? await ensureEmbeddedProjectSettings({
        inputPath: input.inputPath,
        cliPath: input.slicerTarget.cliPath,
        appDir: input.slicerTarget.appDir ?? null,
        profileArgs: exportProfileArgs,
        profileDir: input.slicerTarget.profileDir,
        workDir: path.dirname(input.outputPath),
        env: {
          ...process.env,
          HOME: input.bambuHomeDir,
          XDG_CONFIG_HOME: input.bambuConfigDir,
          XDG_CACHE_HOME: input.bambuCacheDir,
          XDG_DATA_HOME: input.bambuDataDir
        },
        engineJobKey: input.jobKey,
        log: (message) => appendDiagnosticLine(input.outputLines, message),
        signal: input.signal
      })
    : input.inputPath
  // A calibration is sliced for one nozzle, which only now can be written down: the machine's own
  // numbering of its extruders arrived with the settings above.
  const pinned = input.pinnedNozzle
    ? await pinProjectToNozzle({
        inputPath: completeInputPath,
        outputPath: path.join(path.dirname(input.outputPath), 'input.pinned-nozzle.3mf'),
        nozzle: input.pinnedNozzle,
        engineVersion: input.slicerTarget.version,
        presets: { profileDir: input.slicerTarget.profileDir, profileFiles: input.profileFiles, filaments: input.filamentSlots }
      })
    : null
  const preparedInputPath = pinned?.inputPath
    ?? (input.inputPolicy.rewriteRequestMetadata ? await writeNozzleFlows(completeInputPath, input.outputPath, input.toolheads) : completeInputPath)
  const manualFilamentMap = pinned?.filamentMap ?? input.manualFilamentMap
  // Read from the file the engine is about to open, so every way of preparing it ends up here. Only a
  // missing file reads as "not stated": the checks and arguments below must not be skipped because one
  // could not be read.
  const projectSettings = await readThreeMfProjectSettings(preparedInputPath)
  const modelSettingsXml = await readOptionalZipEntryText(preparedInputPath, 'Metadata/model_settings.config')
  const installedNozzles = pinned?.layout ?? resolveInstalledNozzleLayout({
    projectSettings,
    inventory: input.nozzleInventory,
    engineVersion: input.slicerTarget.version
  })
  const notices = input.notices ?? []
  if (shouldSayHotendsWereNotUsed({ ...input, projectSettings, installedNozzles })) {
    appendNotice(input.outputLines, notices, hotendsNotUsedNotice(projectSettings, input.nozzleInventory))
  }
  if (installedNozzles && projectSettings && input.nozzleInventory?.amsNotDescribed && printsSeveralMaterials(modelSettingsXml, projectSettings, input.plate)) {
    keepNotice(notices, text('slicing.notice.ams-purge-not-counted'))
  }
  const filamentPresets = projectSettings
    ? await readFilamentPresetProfiles({ settings: projectSettings, profileDir: input.slicerTarget.profileDir, profileFiles: input.profileFiles, filaments: input.filamentSlots })
    : undefined
  const assertPlatePrintable = (plate: number) => assertNozzlesPrintMaterials({
    projectSettings,
    presets: filamentPresets,
    modelSettingsXml,
    layout: installedNozzles,
    groupedByHand: manualFilamentMap !== null || isHandMadeFilamentMapMode(projectSettings?.filament_map_mode)
      || modelSettingsCarriesManualFilamentMap(modelSettingsXml ?? ''),
    plate
  })
  const engineSettingsArgs = [
    ...profileArgs,
    ...(pinned?.nozzleArgs ?? buildInstalledNozzleArgs(installedNozzles)),
    ...await prepareMixedNozzleArgs({
      projectSettings,
      engineVersion: input.slicerTarget.version,
      loadsFilamentPresets: profileArgs.includes('--load-filaments'),
      workDir: path.dirname(input.outputPath),
      installedSizes: installedNozzles?.sizes ?? null
    })
  ]
  const sliceProfileArgs = [...engineSettingsArgs, ...await preparePrimeTowerArgs(engineSettingsArgs, projectSettings)]
  // Per-object selection: objects the user deselected (print/slice dialog or editor Printable
  // toggle) arrive as build items marked printable="0". The CLI only honors that via --skip-objects
  // (by identify_id), so translate it here. Empty when nothing is excluded.
  const skipObjectArgs = buildSkipObjectsArgs(await deriveSkipObjectIdentifyIds(preparedInputPath))
  // The user was warned this project is newer than the engine and chose to slice anyway; without
  // the flag BambuStudio refuses to open it at all (exit 232). Never inferred, only ever set from
  // the request's explicit acknowledgement, because bypassing the vendor's version gate can let an
  // older engine silently misread newer settings.
  const allowNewerFileArgs = input.allowNewerProjectFile && supportedFlags.has('--allow-newer-file')
    ? ['--allow-newer-file']
    : []
  if (input.allowNewerProjectFile && allowNewerFileArgs.length === 0) {
    // The user accepted the override but this engine has no such flag, so the slice will still be
    // refused. Say so, or the failure looks like the acknowledgement was ignored at random.
    console.warn('[slicer] allowNewerProjectFile requested but this engine does not support --allow-newer-file; the project version refusal still applies')
  }
  // Every engine run of this slice gets these, whether it slices one plate or all of them.
  const runArgs = [...sliceProfileArgs, ...skipObjectArgs, ...allowNewerFileArgs]
  // Each needs a file of its own, so it takes a packaged result and a project with several plates.
  const plateIds = input.plate === 0 && input.outputFileName.toLowerCase().endsWith('.3mf') ? await readPlateIds(preparedInputPath) : null
  const plateByPlate: PlateByPlateInput | null = plateIds && plateIds.all.length > 1 && plateIds.filled.length > 0
    ? { ...input, inputPath: preparedInputPath, manualFilamentMap, plateIds: plateIds.filled, profileArgs: runArgs, assertPlatePrintable, installedNozzles }
    : null
  if (plateByPlate && shouldUseAllPlateMergeFallback({
    plate: input.plate,
    outputFileName: input.outputFileName,
    printerModel: resolveAllPlateExecutionModel(
      input.executionPrinterModel,
      input.metadata?.printerModel ?? null
    )
  })) {
    appendStatusLine(input.outputLines, text('slicing.progress.plates-separately'))
    return { installedNozzles, failedPlates: await slicePlatesSeparately(plateByPlate) }
  }
  const templateArgs = ensurePositionalInputArgument(
    stripUnsupportedFlagArguments(
      splitArgsTemplate(input.slicerTarget.cliArgsTemplate ?? env.SLICER_CLI_ARGS_TEMPLATE ?? '').map((value) => {
        return value
          .replaceAll('{input}', preparedInputPath)
          .replaceAll('{output}', input.outputPath)
          .replaceAll('{outputDir}', path.dirname(input.outputPath))
          .replaceAll('{outputFileName}', input.outputFileName)
          .replaceAll('{plate}', String(input.plate))
          .replaceAll('{plateZeroBased}', String(Math.max(0, input.plate - 1)))
          .replaceAll('{homeDir}', input.bambuHomeDir)
          .replaceAll('{configDir}', input.bambuConfigDir)
          .replaceAll('{cacheDir}', input.bambuCacheDir)
          .replaceAll('{dataDir}', input.bambuDataDir)
      }),
      supportedFlags,
      ['--export-json']
    ),
    preparedInputPath
  )
  const args = insertArgsBeforePositionalInput(templateArgs, preparedInputPath, [
    ...runArgs,
    // Manual dual-nozzle assignment: only the CLI flag makes it take effect (filament-map-args.ts).
    ...buildFilamentMapArgs(manualFilamentMap)
  ])

  // Plate 0 slices every plate, so a warning with no plate of its own stays unplaced.
  input.engineWarnings?.beginRun(input.plate > 0 ? input.plate : null)
  try {
    assertPlatePrintable(input.plate)
    await executeCli({
      slicerTarget: input.slicerTarget,
      args,
      outputPath: input.outputPath,
      outputLines: input.outputLines,
      onOutput: input.engineWarnings ? (channel, chunk) => input.engineWarnings?.noteOutput(channel, chunk) : undefined,
      supportedFlags,
      bambuHomeDir: input.bambuHomeDir,
      bambuConfigDir: input.bambuConfigDir,
      bambuCacheDir: input.bambuCacheDir,
      bambuDataDir: input.bambuDataDir,
      jobKey: input.jobKey,
      jobTempDir: input.jobTempDir,
      maxOutputBytes: input.maxOutputBytes,
      signal: input.signal
    })
    // Judged here too, while the other plates can still be saved; `prepareSlicedResult` checks every result.
    if (plateByPlate) await assertFileUsesInstalledNozzles(input.outputPath, installedNozzles)
  } catch (error) {
    if (!plateByPlate || input.signal?.aborted || !isPlateFailure(error)) throw error
    // The engine gave up on every plate because of one. Its own export is all or nothing, so start over.
    appendStatusLine(input.outputLines, text('slicing.progress.plate-problem-separately'))
    input.engineWarnings?.startOver()
    return { installedNozzles, failedPlates: await slicePlatesSeparately(plateByPlate) }
  }
  return { installedNozzles, failedPlates: [] }
}

/**
 * Write the asked nozzle flows into a copy of the project, and return the file to slice: the copy, or
 * the input itself when the flows change nothing. Runs after `ensureEmbeddedProjectSettings`, because
 * only then does every project name its machine's extruders.
 */
async function writeNozzleFlows(inputPath: string, outputPath: string, toolheads: readonly SlicingToolhead[] | undefined): Promise<string> {
  const settings = await readThreeMfProjectSettings(inputPath)
  if (!settings || applyNozzleFlowsToProjectSettings(settings, toolheads) === settings) return inputPath

  const rewrittenPath = path.join(path.dirname(outputPath), 'input.nozzle-flows.3mf')
  await rewriteThreeMfProjectSettings(inputPath, rewrittenPath, (current) => applyNozzleFlowsToProjectSettings(current, toolheads))
  return rewrittenPath
}

/**
 * Why a slice for a real rack assumed a full set of standard hotends: the project asks for a nozzle
 * size the rack holds none of, which the user can act on, or the rack could not be vouched for.
 */
function hotendsNotUsedNotice(settings: Record<string, unknown> | null, inventory: SlicingNozzleInventory | null): LocalizedText {
  const missing = settings && inventory ? findMissingNozzleSize(settings, inventory) : null
  if (!missing) return text('slicing.progress.printer-hotends-not-used')
  if (missing.slot === null) return text('slicing.notice.nozzle-size-not-installed', { size: missing.size })
  return text('slicing.notice.material-nozzle-size-not-installed', {
    size: missing.size,
    number: missing.slot,
    material: materialName(settings!, missing.slot)
  })
}

/**
 * Whether to tell the user the slice ran without the printer's hotends: a real printer with a
 * nozzle rack, an engine that could have used them, and no list we could trust. Otherwise a slice
 * for a full set of standard hotends would look like one for the rack as it stands.
 */
function shouldSayHotendsWereNotUsed(input: {
  targetsRealPrinter: boolean
  slicerTarget: RuntimeSlicerTarget
  projectSettings: Record<string, unknown> | null
  installedNozzles: InstalledNozzleLayout | null
}): boolean {
  if (!input.targetsRealPrinter || input.installedNozzles || !input.projectSettings) return false
  const hasRack = [input.projectSettings.extruder_max_nozzle_count].flat().some((count) => Number(count) > 1)
  return hasRack && compareVersions(input.slicerTarget.version, INSTALLED_NOZZLES_MIN_ENGINE) >= 0
}
