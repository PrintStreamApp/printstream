/**
 * Prepare one 3MF for the selected slicing policy.
 *
 * Browser-prepared projects are already authoritative and pass through byte-for-byte. Legacy
 * projects may need machine retargeting, embedded profile overrides, stale nozzle-group removal,
 * preview invalidation, and a move onto the new bed before the CLI reads them. The entrypoint owns
 * request bounds, cancellation, and response framing; this module owns project authoring.
 */
import { readFile, rename } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { findUnprintableManualGrouping, isProjectSlicingPresetId, sliceEnvelopeSchema, text, type SliceNotice, type SlicingOutputLine, type SlicingPresetFile } from '@printstream/shared'
import { applyNozzleFlowsToProjectSettings, applyNozzleSizesToProjectSettings, bedMoveForPrinterChange, recenterBuildItemsXml, recenterPrimeTowers, resolveNozzleManualGrouping } from '@printstream/shared/three-mf'
import { requestedNozzleSizes } from './mixed-nozzle-args.js'
import { materialName, readFilamentPresetProfiles } from './installed-nozzle-checks.js'
import { SliceFailure } from './slice-failure.js'
import { assertSupportedEmbeddedMachineSwitch, shouldRetargetEmbeddedMachine } from './machine-switch-guard.js'
import { mergeInheritedMachineProfile, retargetProjectSettingsToMachine } from './machine-switch-repair.js'
import { applyManualFilamentMapToModelSettings, buildManualNozzleAssignment, clearManualFilamentMapFromModelSettings, buildSlicedArtifactMetadata, isPlatePreviewEntry, metadataChangesFilamentColours, readAuthoredManualFilamentMap, rewriteProjectSettingsMetadata } from './output-metadata.js'
import { sanitizeProfileFileName } from './profile-file-name.js'
import { appendDiagnosticLine, appendStatusLine } from './slice-output.js'
import { appendNotice } from './slice-notices.js'
import { slicerInputPolicy } from './prepared-input-policy.js'
import { sliceInfoCarriesNozzleGroupIds, stripSliceInfoNozzleGroupIds } from './stale-slice-info.js'
import { readThreeMfProjectSettings } from './three-mf-project-settings.js'
import { rewriteThreeMfProjectSettings } from './three-mf-project-rewrite.js'
import { readZipEntryText } from './zip-io.js'
import { type RuntimeSlicerTarget } from './slicer-targets.js'

const FALLBACK_MANUAL_MACHINE_PROFILE_ID = '__printstream-fallback-manual-machine__'

/**
 * Move a project this service converted to another printer onto that printer's bed: see
 * `recenter-plates.ts` in the shared package. The API converts projects before they get here and
 * makes the same move; this covers one it could not convert.
 */
async function recenterConvertedProject(convertedPath: string, sourcePath: string, outputLines: SlicingOutputLine[]): Promise<void> {
  const before = await readThreeMfProjectSettings(sourcePath).catch(() => null)
  const after = await readThreeMfProjectSettings(convertedPath).catch(() => null)
  const move = before && after ? bedMoveForPrinterChange(before, after) : null
  if (!move) return
  const modelSettingsXml = await readZipEntryText(convertedPath, 'Metadata/model_settings.config').catch(() => '')
  const recenteredPath = `${convertedPath}.recenter`
  await rewriteThreeMfProjectSettings(
    convertedPath,
    recenteredPath,
    (settings) => recenterPrimeTowers(settings, move),
    { model3dTransform: (modelXml) => recenterBuildItemsXml(modelXml, modelSettingsXml, move) }
  )
  await rename(recenteredPath, convertedPath)
  appendStatusLine(outputLines, text('slicing.progress.recentered', { width: move.target.width, depth: move.target.depth }))
}

export async function prepareInputThreeMf(input: {
  slicerTarget: RuntimeSlicerTarget
  inputPath: string
  outputPath: string
  request: z.infer<typeof sliceEnvelopeSchema>['request']
  profileFiles: SlicingPresetFile[]
  stripEmbeddedProfileRefs: boolean
  processSettingOverrides: Record<string, string | string[]>
  outputLines: SlicingOutputLine[]
  /** Collects what the result has to say about how it was sliced. */
  notices?: SliceNotice[]
}): Promise<{
  inputPath: string
  rewroteProjectSettings: boolean
  /** 1-based slicer extruder per filament when Manual nozzle mode is forced; null otherwise. */
  manualFilamentMap: string[] | null
}> {
  const projectSettings = await readThreeMfProjectSettings(input.inputPath)
  const inputPolicy = slicerInputPolicy(input.request)

  if (inputPolicy.projectSettingsAuthoritative) {
    if (!projectSettings) {
      throw new SliceFailure(text('slicer.error.prepared-project-settings-unreadable'))
    }

    // BambuStudio takes a Manual-mode map from `--filament-map`, so carry the browser-authored map
    // into the CLI arguments without changing the project. The browser already wrote the matching
    // per-plate mode and removed previous-slice nozzle groups before staging these bytes.
    const manualFilamentMap = readAuthoredManualFilamentMap(projectSettings)
    await assertManualGroupingPrints(projectSettings, manualFilamentMap, input)
    return {
      inputPath: input.inputPath,
      rewroteProjectSettings: false,
      manualFilamentMap
    }
  }

  if (!('sourceFileId' in input.request)) {
    throw new SliceFailure(text('slicer.error.public-request-unprepared'))
  }

  const machineSwitchProfileName = input.profileFiles.find((profile) => profile.kind === 'machine')?.name ?? null
  assertSupportedEmbeddedMachineSwitch({
    request: input.request,
    profileFiles: input.profileFiles,
    projectSettings
  })
  // Cross-model slice: retarget the project's embedded machine OURSELVES, the same
  // native `retargetProjectSettingsToMachine` rewrite the editor's "save as a different
  // printer" uses, so PrintStream stays the source of truth for the 3MF's machine and
  // the CLI receives a project that already natively targets the requested printer. No
  // CLI `--estimate-mode` round-trip, no dependency on the slicer version's flags.
  const needsMachineSwitch = shouldRetargetEmbeddedMachine({
    request: input.request,
    profileFiles: input.profileFiles,
    projectSettings
  })
  if (needsMachineSwitch && !machineSwitchProfileName) {
    throw new SliceFailure(text('slicer.error.machine-profile-required'))
  }
  const machineSwitchProfile = needsMachineSwitch && machineSwitchProfileName
    ? await readMergedMachineProfile(input.slicerTarget.profileDir, machineSwitchProfileName)
    : null

  // A project-embedded ("project:") process profile has no separate process
  // profile file, so its overrides must be merged into the 3MF's own
  // project_settings.config rather than a materialized preset.
  const applyEmbeddedProcessOverrides =
    isProjectSlicingPresetId(input.request.target.processProfileId) &&
    Object.keys(input.processSettingOverrides).length > 0

  const metadata = buildSlicedArtifactMetadata(input.request, input.profileFiles)

  // A previous slice's nozzle groups crash the CLI at load on every printer: see
  // `stale-slice-info.ts`. Worth a rewrite on its own, so it joins the gate below rather than
  // riding along only when something else already needed one.
  const sliceInfoXml = await readZipEntryText(input.inputPath, 'Metadata/slice_info.config').catch(() => '')
  const hasStaleNozzleGroups = sliceInfoCarriesNozzleGroupIds(sliceInfoXml)

  // Whether the project SETTINGS are being rewritten, which is a different question from whether a
  // new file is being written: a slice_info-only sanitize produces a copy whose settings are
  // untouched. The distinction is load-bearing: `rewroteProjectSettings` drops the machine profile
  // from `--load-settings` (`cli-profile-selection.ts`), correct only when the copy carries a
  // retargeted/identity-stamped machine of its own.
  // BambuStudio's hotend-level "Nozzle Manual" grouping, which the engine refuses as it stands.
  const nozzleManual = await resolveSourceNozzleManualGrouping(input.inputPath, projectSettings, Boolean(machineSwitchProfile))
  const nozzleSizes = requestedNozzleSizes(input.request.target.filamentMappings)
  const rewritesProjectSettings = Boolean(metadata) || nozzleSizes !== null || Boolean(machineSwitchProfile)
    || input.stripEmbeddedProfileRefs || applyEmbeddedProcessOverrides || nozzleManual !== null

  if (!rewritesProjectSettings && !hasStaleNozzleGroups) {
    return {
      inputPath: input.inputPath,
      rewroteProjectSettings: false,
      manualFilamentMap: null
    }
  }
  // The slicer CLI reads `filament_map_mode` from model_settings.config (per plate),
  // not project_settings.config, so a manual nozzle choice must be forced there or the
  // CLI auto-assigns nozzles for flush and ignores the chosen Left/Right. The MAP that goes
  // with that mode is a separate matter: the CLI ignores it in both configs and only reads
  // `--filament-map`, so the assignment is also returned for the CLI args (see
  // `filament-map-args.ts`, without the flag the slice aborts on a garbage extruder id).
  // Build the per-plate Manual map from the same assignment we write into project_settings, against
  // the TARGET machine's extruder map when the project is being retargeted (the source's
  // single-nozzle map would otherwise suppress the assignment on a switch to dual-nozzle).
  const nozzleAssignmentSettings = projectSettings && machineSwitchProfile
    ? { ...projectSettings, physical_extruder_map: machineSwitchProfile.physical_extruder_map }
    : projectSettings
  const requestedNozzle = metadata && nozzleAssignmentSettings
    ? buildManualNozzleAssignment(nozzleAssignmentSettings, metadata.filamentByProjectId)
    : null
  // A request that names nozzles wins. Otherwise a "Nozzle Manual" source keeps each material on
  // its extruder where the machine has two, and is handed to the engine where it has one.
  const keptNozzleManual = !requestedNozzle && nozzleManual && 'keptByExtruder' in nozzleManual
    ? { filament_map_mode: 'Manual' as const, filament_map: nozzleManual.keptByExtruder }
    : null
  const nozzleManualHandedOver = !requestedNozzle && nozzleManual !== null && keptNozzleManual === null
  const manualNozzle = requestedNozzle ?? keptNozzleManual
  // A switch to a single-nozzle machine clears a dual-nozzle source's per-plate Manual map: the
  // shared retarget clears the project's half, and the CLI reads the mode from the plates.
  const switchesToSingleNozzle = Boolean(machineSwitchProfile)
    && (!Array.isArray(machineSwitchProfile?.physical_extruder_map) || machineSwitchProfile.physical_extruder_map.length <= 1)
  // When the user left the grouping to the engine, a mode the source's plates still carry must go
  // too: a leftover Manual would be sliced with no map on the command line, and a leftover
  // Convenience against spools the engine invents. A caller that says nothing about nozzles leaves
  // the source's own grouping standing (`groupingLeftToEngine`).
  const requestLeavesGroupingToEngine = Boolean(projectSettings && metadata?.groupingLeftToEngine)
  const modelSettingsTransform = manualNozzle
    ? (xml: string) => applyManualFilamentMapToModelSettings(xml, manualNozzle.filament_map.join(' '))
    : switchesToSingleNozzle || requestLeavesGroupingToEngine || nozzleManualHandedOver
      ? clearManualFilamentMapFromModelSettings
      : undefined
  // A colour change makes the source's embedded plate previews stale (they were rendered
  // with the OLD colours), and because the colours are rewritten into the project below,
  // the CLI's own filament_color_changed check can never notice. Drop the previews from
  // the prepared copy instead: a GL-capable runtime re-renders them into the sliced output
  // (see bambu-studio-cli.sh), and one that cannot render leaves them missing for
  // `backfillPlateThumbnails` to restore from the ORIGINAL input, today's behaviour.
  const stripStalePlatePreviews = Boolean(metadata && projectSettings && metadataChangesFilamentColours(projectSettings, metadata))
  let authoredSettings: Record<string, unknown> | null = null
  const hasEmbeddedProjectSettings = await rewriteThreeMfProjectSettings(input.inputPath, input.outputPath, (settings) => {
    let rewrittenSettings = settings
    if (machineSwitchProfile && machineSwitchProfileName) {
      rewrittenSettings = retargetProjectSettingsToMachine(rewrittenSettings, machineSwitchProfile, {
        printerSettingsId: machineSwitchProfileName,
        printerModel: firstProfileString(machineSwitchProfile.printer_model) ?? deriveModelFromMachineName(machineSwitchProfileName)
      })
    }
    if (metadata) rewrittenSettings = rewriteProjectSettingsMetadata(rewrittenSettings, metadata)
    // The project's own half of the "Nozzle Manual" outcome; the plates' half is the transform above.
    if (keptNozzleManual) rewrittenSettings = { ...rewrittenSettings, ...keptNozzleManual }
    if (nozzleManualHandedOver) rewrittenSettings = clearGroupingMode(rewrittenSettings)
    if (input.stripEmbeddedProfileRefs) rewrittenSettings = stripEmbeddedProfileRefs(rewrittenSettings)
    if (nozzleSizes) rewrittenSettings = applyNozzleSizesToProjectSettings(rewrittenSettings, nozzleSizes)
    if (applyEmbeddedProcessOverrides) rewrittenSettings = mergeProcessOverridesIntoProjectSettings(rewrittenSettings, input.processSettingOverrides)
    authoredSettings = rewrittenSettings
    return rewrittenSettings
  }, {
    modelSettingsTransform,
    sliceInfoTransform: hasStaleNozzleGroups ? stripSliceInfoNozzleGroupIds : undefined,
    omitEntry: stripStalePlatePreviews ? isPlatePreviewEntry : undefined
  })
  if (hasStaleNozzleGroups) {
    appendDiagnosticLine(input.outputLines, 'Dropped a previous slice\'s nozzle groups from slice_info.config')
  }
  if (stripStalePlatePreviews) {
    appendDiagnosticLine(input.outputLines, 'Filament colours changed; dropped the source\'s plate previews so fresh ones can be rendered')
  }
  if (!hasEmbeddedProjectSettings) {
    // Nowhere to record them, and the engine prints one size without saying so.
    if (nozzleSizes) throw new SliceFailure(text('slicer.error.mixed-nozzles-need-project'))
    // No embedded settings means the Manual mode this assignment depends on was never written:
    // passing the map on the CLI would pin an assignment the plate never asked for. Keep the
    // rewritten copy anyway when it carries the stale-nozzle-group fix, which is what stands
    // between this file and a SIGSEGV at load.
    return {
      inputPath: hasStaleNozzleGroups ? input.outputPath : input.inputPath,
      rewroteProjectSettings: false,
      manualFilamentMap: null
    }
  }
  if (keptNozzleManual) appendNotice(input.outputLines, input.notices ?? [], text('slicing.progress.hotend-grouping-kept-by-nozzle'))
  if (nozzleManualHandedOver) appendNotice(input.outputLines, input.notices ?? [], text('slicing.progress.hotend-grouping-handed-over'))
  // Judged with the flows it will be sliced at, which are written once the settings are complete.
  await assertManualGroupingPrints(
    authoredSettings && applyNozzleFlowsToProjectSettings(authoredSettings, input.request.target.toolheads),
    manualNozzle?.filament_map ?? null,
    input
  )
  if (machineSwitchProfile && machineSwitchProfileName) {
    appendStatusLine(input.outputLines, text('slicing.progress.retargeted', { profile: machineSwitchProfileName }))
    await recenterConvertedProject(input.outputPath, input.inputPath, input.outputLines)
  }
  return {
    inputPath: input.outputPath,
    rewroteProjectSettings: rewritesProjectSettings,
    manualFilamentMap: manualNozzle?.filament_map ?? null
  }
}

/**
 * What becomes of a source project's "Nozzle Manual" grouping (see `resolveNozzleManualGrouping`);
 * null for any other project. A project being moved to another printer keeps none of it: the map
 * counts the old machine's extruders.
 */
async function resolveSourceNozzleManualGrouping(
  inputPath: string,
  projectSettings: Record<string, unknown> | null,
  switchesMachine: boolean
): Promise<ReturnType<typeof resolveNozzleManualGrouping>> {
  if (!projectSettings) return null
  const modelSettingsXml = await readZipEntryText(inputPath, 'Metadata/model_settings.config').catch(() => null)
  const grouping = resolveNozzleManualGrouping(projectSettings, modelSettingsXml)
  return grouping && switchesMachine ? { handedToSlicer: true } : grouping
}

/** Drop the project's grouping mode so the engine groups by its default; the map keeps its length. */
function clearGroupingMode(settings: Record<string, unknown>): Record<string, unknown> {
  const next = { ...settings }
  delete next.filament_map_mode
  return next
}

/**
 * Refuse a hand-made grouping that puts a material on a nozzle that cannot print it. The engine's
 * command line tests only the `filament_printable` bits there, so a material sent to a nozzle of a
 * flow it has no profile for is sliced with the wrong one and reported as a success. The web
 * refuses the same grouping before the request is sent; this is the rule for every other caller.
 */
async function assertManualGroupingPrints(
  settings: Record<string, unknown> | null,
  filamentMap: readonly string[] | null,
  input: Pick<Parameters<typeof prepareInputThreeMf>[0], 'slicerTarget' | 'profileFiles' | 'request'>
): Promise<void> {
  if (!settings || !filamentMap) return
  const presets = await readFilamentPresetProfiles({
    settings,
    profileDir: input.slicerTarget.profileDir,
    profileFiles: input.profileFiles,
    filaments: input.request.target.filamentMappings ?? []
  })
  const [slot] = findUnprintableManualGrouping(settings, filamentMap, presets)
  if (slot === undefined) return
  throw new SliceFailure(text('slicer.error.grouping-unprintable', { number: slot, material: materialName(settings, slot) }))
}

/** First non-empty string from a BambuStudio profile value (string or string array). */
function firstProfileString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (Array.isArray(value)) {
    const first = value.find((entry) => typeof entry === 'string' && entry.trim())
    return typeof first === 'string' ? first.trim() : null
  }
  return null
}

/** Fallback printer_model from a machine preset name, dropping its nozzle-size suffix. */
function deriveModelFromMachineName(name: string): string {
  return name.replace(/\s+\d+(?:\.\d+)?\s*nozzle.*$/i, '').trim() || name
}

export function shouldStripEmbeddedProfileRefs(request: z.infer<typeof sliceEnvelopeSchema>['request']): boolean {
  return request.target.mode === 'manualProfile' && request.target.printerProfileId === FALLBACK_MANUAL_MACHINE_PROFILE_ID
}

function stripEmbeddedProfileRefs(settings: Record<string, unknown>): Record<string, unknown> {
  const next = { ...settings }
  // Legacy workers can re-load incompatible machine_full presets from project ids.
  // Clearing these references lets CLI resolve neutral defaults instead.
  next.printer_settings_id = ''
  next.print_settings_id = ''
  next.print_compatible_printers = []
  return next
}

/**
 * Merges process-setting overrides into a 3MF's embedded project_settings.config.
 * Used for project-embedded process profiles, whose effective process config is
 * the project settings themselves (no separate preset file is loaded).
 */
function mergeProcessOverridesIntoProjectSettings(
  settings: Record<string, unknown>,
  overrides: Record<string, string | string[]>
): Record<string, unknown> {
  const next = { ...settings }
  for (const [key, value] of Object.entries(overrides)) next[key] = value
  return next
}

async function readMergedMachineProfile(profileDir: string, machineProfileName: string): Promise<Record<string, unknown>> {
  const records = new Map<string, Record<string, unknown>>()

  const readProfileRecord = async (profileName: string): Promise<void> => {
    if (records.has(profileName)) return
    const filePath = path.join(profileDir, 'machine_full', `${sanitizeProfileFileName(profileName)}.json`)
    const parsed = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
    records.set(profileName, parsed)
    const inherits = typeof parsed.inherits === 'string' && parsed.inherits.trim().length > 0 ? parsed.inherits.trim() : null
    if (inherits) {
      await readProfileRecord(inherits)
    }
    const includes = Array.isArray(parsed.include)
      ? parsed.include.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      : []
    for (const includeName of includes) {
      await readProfileRecord(includeName)
    }
  }

  await readProfileRecord(machineProfileName)
  return mergeInheritedMachineProfile(machineProfileName, records)
}
