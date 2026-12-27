/**
 * 3MF (Bambu flavor) index parser: the pure string→typed-index core shared by the API
 * (`apps/api/src/lib/three-mf-reader.ts`) and the bridge
 * (`apps/bridge/src/library-3mf.ts`).
 *
 * Library files are bridge-owned by default, so the bridge normally produces the 3MF index the web
 * sees (via the `library.inspect3mf` RPC); the API runs the same parse for the local-copy/fallback
 * path. Both apps used to keep a hand-copied mirror of this logic, this module is the single source
 * of truth so they can never drift. It is deliberately Node-free (pure string/JSON/regex work): the
 * ZIP I/O that feeds it the raw XML/JSON entries stays in each app.
 *
 * The parser is tolerant by design: unknown XML attributes are ignored, and a missing slice-info file
 * falls back to model-settings plate metadata, embedded thumbnails, and finally a synthetic
 * single-plate default so the rest of the UI still works.
 *
 * Output uses the shared `BridgeLibraryThreeMf*` schema types, which are also the RPC contract.
 * When you change the parsed index shape, add the field to `bridgeLibraryThreeMfIndexSchema` (Zod
 * strips anything the schema omits) and bump {@link THREE_MF_INDEX_PARSER_VERSION} so both apps'
 * caches re-derive instead of serving stale indexes.
 */
import { FEATURE_MATERIAL_KEYS, withoutIgnoredFeatureMaterials } from './ignored-feature-materials.js'
import { readExtruderNozzleStats } from './nozzle-layout.js'
import { readProjectNozzleFlows, type ProjectNozzleFlow } from './nozzle-flows.js'
import { readProjectNozzleSizes } from './nozzle-sizes.js'
import { plateTimelapseIssues } from './timelapse-issues.js'
import { isHandMadeFilamentMapMode, modelSettingsCarriesManualFilamentMap, resolveNozzleManualGrouping } from './manual-filament-map.js'
import type { PrinterModel } from '../printer.js'
import type { PrinterNozzleFlow } from '../printer-contracts.js'
import { collectSettingsRepairs } from '../repairs/index.js'
import type {
  BridgeLibraryThreeMfFilament,
  BridgeLibraryThreeMfIndex,
  BridgeLibraryThreeMfObject,
  BridgeLibraryThreeMfPlate,
  BridgeLibraryThreeMfProjectFilament
} from '../bridge-runtime.js'
import { objectHeadOf, readObjectProcessOverridesFromHead } from './object-overrides.js'
import { decodeXmlAttributeValue } from './xml-write.js'
import { canonicalCurrBedType } from '../plate-types.js'
import { readMachineInheritsSlot } from '../three-mf-project-config.js'
import { parseProjectMixedFilaments } from '../mixed-filament.js'
import {
  parseFirstLayerFilamentSequence,
  parseOtherLayerFilamentSequences,
  type PlateLayerFilamentSequence
} from '../plate-filament-sequence.js'

export { decodeXmlAttributeValue }

/**
 * Version of the parsed-index logic. Both apps key their caches on this (the bridge's in-memory LRU
 * and the API's derived-index cache), so bumping it once invalidates stale indexes everywhere.
 * v13: per-plate `filamentChanges`/`pauses` from `custom_gcode_per_layer.xml`.
 * v14: per-filament `isSupport`/`isSoluble` from `filament_is_support`/`filament_soluble`.
 * v15: filament slot count also counts the support/soluble flag arrays (a project whose flags
 *      outran its colours/types/names used to lose its trailing filament slots).
 * v30: `unrepairableSettingsRepairReasons`: which flagged defects the Repair action would
 *      DECLINE, so a surface stops offering a button that writes a version and changes nothing.
 * v20: `needsSettingsRepair` also covers a `filament_self_index` that does not match the
 *      variant rows: Bambu Studio refuses to OPEN such a project (`filament-variant-index.ts`).
 * v16: `needsSettingsRepair`: flush matrix vs machine topology mismatch (see
 *      flush-volumes-matrix.ts).
 * v17: `projectVersion`: the Bambu Studio version that saved the project, for the
 *      newer-than-the-engine refusal check (see bambu-file-version.ts).
 * v19: per-object `processOverrides`, so the prepare-print dialog (which never loads the scene)
 *      can show and re-send them; a partial map is dropped by the authoritative slice transform.
 * v21: per-slot `filamentPresetName`: the raw `filament_settings_id`, because the display name
 *      beside it strips the machine suffix and cannot identify a preset (see the field's doc).
 * v22: the plain X1 is recognized. Not a shape change but a VALUE one: an X1 project previously
 *      reported no compatible model at all, so cached indexes hold that miss and must re-derive.
 * v23: `settingsRepairReasons` also covers a slot whose `filament_ids` entry names a different
 *      material from its preset. A VALUE change: cached indexes were derived before the reason
 *      existed, so they report an affected project as clean and must re-derive.
 * v24: `settingsRepairReasons` also covers a project that names filament presets but carries none of
 *      their values. Same VALUE-change reasoning as v23.
 * v25: `settingsRepairReasons` also covers `inherits_group` left at the width of a filament set the
 *      project no longer has: the engine reads the filament names past their end and SIGSEGVs
 *      while LOADING (exit 139). Same VALUE-change reasoning as v23: affected projects sitting in
 *      the cache report clean and must re-derive.
 * v26: `settingsRepairReasons` also covers objects whose material lives only in part-level
 *      `extruder` metadata (the CLI slices by the OBJECT-level entry, so they print with filament
 *      1), and `filamentPhysics` detection was blunted (ANY missing sentinel or a stale-width
 *      filament array flags, not only the all-dropped shape). Same VALUE-change reasoning as v23.
 * v27: `flushMatrix` also flags a `flush_multiplier` the engine's g-code-time size check rejects
 *      (exit 156, "Flush volumes matrix do not match to the correct size!"): see
 *      `isFlushMultiplierInconsistent`. Same VALUE-change reasoning as v23.
 * v31: the SCENE carries per-object `heightRanges` parsed from `Metadata/layer_config_ranges.xml`
 *      (BambuStudio's height range modifiers), so the editor can show and edit bands a file
 *      already has. The scene cache in `three-mf-reader.ts` is keyed on this constant, so a
 *      cached scene would otherwise keep reporting a project as having no ranges.
 * v32: the SCENE also carries per-object `layerHeightProfile` from
 *      `Metadata/layer_heights_profile.txt` (variable layer height). Same cache reasoning as v31.
 * v33: the SCENE carries `layerHeightLimits` (the machine's min/max layer height from
 *      `project_settings.config`). Without it the editor fell back to BambuStudio's DEFAULT band
 *      and could author a layer outside the machine's real one, which makes the engine discard the
 *      whole profile. Same cache reasoning as v31.
 * v34: each PART carries its `textInfo`, the `<text_info/>` record that makes text re-editable.
 *      A cached scene from v33 has none, so text saved by this version would reopen as anonymous
 *      solids until something else invalidated the entry.
 * v35: NO slice_info `<object>`/`<filament>` attribute run excludes `/` any more, so an entry whose
 *      NAME or other value contains one ("Bracket 1/2") is parsed instead of silently dropped. A
 *      v34 cache is missing those entries entirely, which hid objects from the print picker and
 *      from skip resolution, and hid filaments from the nozzle map and the stale-slice_info check,
 *      so it has to be re-parsed rather than trusted.
 * v36: each PART carries its `svgPart`, the `<printstream_svg/>` record that makes an extruded SVG
 *      re-editable, alongside the `textInfo` of v34. A cached scene from v35 has none, so artwork
 *      saved by this version would reopen as anonymous solids until something else invalidated the
 *      entry, the same failure v34 describes for text.
 * v37: each project filament carries `costPerKg` (the project's `filament_cost`, money per kg),
 *      which the preview's all-plates statistics totals into a material cost. A v36 cache has the
 *      field on no slot, so every plate would report a cost of nothing rather than the file's own
 *      prices, and nothing else about the entry would invalidate it.
 * v38: `processProfileInherits`, the project process preset's own parent (`inherits_group[0]`). It
 *      is the name the ENGINE judges the project's process compatibility by, so without it a slice
 *      dialog sees a project preset that declares nothing, calls it compatible with any printer,
 *      and offers a P1P-lineage process on an X2D. A v37 cache has it on no file, and nothing else
 *      about the entry would invalidate it.
 * v39: per-plate `optimalAssignment` from `Metadata/filament_sequence.json`, the slicer's filament
 *      grouping, for the Filament Track Switch arrangement hint. A bump rather than a lazy read
 *      because the field is absent from every v38 index and its absence is MEANINGFUL to the hint
 *      ("this plate was not sliced for a switch"), so a stale cache would read as a definite no.
 * v40: per-plate settings (`bedTypeOverride`, `printSequence`, `spiralMode`, `locked`), and with
 *      them a `plateType` that now resolves the plate's OWN `bed_type` ahead of the project-global
 *      `curr_bed_type` instead of reporting the global on every plate. A v39 cache answers a
 *      per-plate bed type with the project's, so a plate printed on a Textured PEI sheet reports
 *      the project's Cool Plate to every chip and first-layer estimate, and nothing else about the
 *      entry would invalidate it. Also adds `projectPlateType`, the project-global on its own:
 *      once `plateType` resolves an override first, "the first plate that names one" is no longer
 *      the project's value, and reading it as such re-saves one plate's override as the global.
 * v41: each project filament identifies virtual mixed slots, their components, ratios, gradient,
 *      and validation issues. Older cached indexes expose those slots as physical trays.
 * v42: plate indexes include first-layer and ranged later-layer physical filament sequences.
 * v43: sliced filament groups resolve through each plate's nozzle table before physical mapping.
 * v44: `printerProfileInherits`, the project machine preset's own parent (the machine slot of
 *      `inherits_group`). For a custom printer it is the name the engine judges process compatibility by, so
 *      without it a project saved on a custom P1P refuses every stock P1P process in the picker
 *      while the engine accepts them. A v43 cache has it on no file, and nothing else about the
 *      entry would invalidate it.
 * v46: sliced filaments carry `changeSeconds`, the time spent loading and unloading each one, and
 *      project filaments carry `nozzleDiameter` when the project mixes nozzle sizes.
 * v47: sliced filaments carry `nozzleFlow` and `directlyUsed`, and the index says whether the file's
 *      nozzle grouping was made by hand (`filamentGroupingByHand`). An older cache has neither.
 * v48: BambuStudio's "Nozzle Manual" counts as a grouping made by hand everywhere, and on a
 *      two-extruder rack printer its filaments name their extruder from `filament_map`. A VALUE
 *      change: a cached index read such a project's rack hotend number as an extruder.
 * v49: sliced plates carry `timelapseIssues`, what the slice says about recording a timelapse.
 * v50: `projectNozzleFlows`, the nozzle flows the project states. An older cache has none, and the
 *      slice dialog would then slice a High Flow project at Standard.
 * v51: the SCENE carries each part's `bambuShape`, BambuStudio's own record of SVG artwork. From an
 *      older cache a part that is written anew would lose it. Same cache reasoning as v31.
 * v52: the SCENE carries each part's `meshSource`, where its file drew it. From an older cache a
 *      revised file would be lined up by its middle instead. Same cache reasoning as v31.
 */
export const THREE_MF_INDEX_PARSER_VERSION = 52

/**
 * Optional archive entries the index parser can use, passed by name rather than by position.
 *
 * Each is read by exactly one feature, so a caller that does not have (or want) one omits it
 * instead of threading a `null` through a growing positional tail.
 */
export interface ThreeMfIndexExtras {
  /** Raw `Metadata/filament_sequence.json`; only a sliced project has one. */
  filamentSequenceJson?: string | null
}

/** Per-plate metadata recovered from `model_settings.config` (labels + object/filament backfill). */
export interface ModelSettingsPlateMetadata {
  index: number
  name: string | null
  thumbnailFile: string | null
  /** Filament ids (extruders) consumed by the objects on this plate, used to back-fill plate
   * filaments for UNSLICED projects whose plates carry no slice_info filament metadata yet. */
  usedFilamentIds: number[]
  /** Objects (by Bambu `object_id`) placed on this plate, for slice-time object selection.
   * Each carries the `identify_id`s of its `model_instance`s on this plate (see
   * {@link BridgeLibraryThreeMfObject}). */
  objects: BridgeLibraryThreeMfObject[]
  /**
   * The plate's OWN `bed_type`, or null when it inherits the project-global `curr_bed_type`.
   * Distinct from the plate's effective type, which the caller resolves by falling back to the
   * global; keep the two apart or a save turns every inheriting plate into an override.
   */
  bedTypeOverride: string | null
  /** The plate's own `print_sequence`, or null when it inherits the global. */
  printSequence: 'by layer' | 'by object' | null
  /** Custom physical filament order for layer 1; null means automatic. */
  firstLayerFilamentSequence: number[] | null
  /** Custom physical filament orders for later layer ranges; null means automatic. */
  otherLayerFilamentSequences: PlateLayerFilamentSequence[] | null
  /** The plate's own `spiral_mode` (vase mode), or null when it inherits the global. */
  spiralMode: boolean | null
  /** Locked against arrange. Absent means unlocked; there is no global to inherit. */
  locked: boolean
}

/**
 * The project's support filament ids (`support_filament` / `support_interface_filament`), used as
 * the fallback when an object enables support but doesn't override which filament it uses. Whether a
 * given object actually uses support is read per-object, not from the project default: see
 * {@link parseModelSettingsObjectFilamentIds}.
 */
interface ModelSettingsSupportConfig {
  supportFilamentId: number | null
  supportInterfaceFilamentId: number | null
}

/**
 * Assemble the typed 3MF index from the already-extracted archive entries: the slice-info XML, the
 * project settings JSON, the model-settings plate metadata, the embedded plate thumbnails, and the
 * layer-based custom G-code sidecar (filament changes + pauses; null when the archive has none).
 *
 * `modelSettingsXml` is the RAW `model_settings.config` document, wanted only by the repair
 * inspection (object-level extruder bindings live there, not in the pre-parsed plate metadata).
 * Callers without it (printer-SD indexes) omit it and merely skip those checks.
 *
 * Further archive entries arrive through `extras` rather than as more positional arguments: this
 * signature is already at six, and the entries added from here on are read by ONE feature each,
 * so most call sites would be passing `null` through a growing tail to reach the one they want.
 */
export function buildThreeMfIndex(
  sliceInfoXml: string | null,
  projectSettingsJson: string | null,
  modelSettings: Map<number, string> | ModelSettingsPlateMetadata[] = new Map(),
  thumbnailPlateFiles: Map<number, string> = new Map(),
  customGcodeXml: string | null = null,
  modelSettingsXml: string | null = null,
  extras: ThreeMfIndexExtras = {}
): BridgeLibraryThreeMfIndex {
  const { filamentSequenceJson = null } = extras
  const modelSettingsPlates = Array.isArray(modelSettings)
    ? modelSettings
    : [...modelSettings.entries()].map(([index, name]) => ({
      index,
      name,
      thumbnailFile: null,
      usedFilamentIds: [],
      objects: [],
      // The name-only form predates per-plate settings and carries no metadata to read them from.
      bedTypeOverride: null,
      printSequence: null,
      firstLayerFilamentSequence: null,
      otherLayerFilamentSequences: null,
      spiralMode: null,
      locked: false
    }))
  const projectFilaments = projectSettingsJson ? parseProjectFilaments(projectSettingsJson) : []
  const parsedPlates = sliceInfoXml ? parseSliceInfo(sliceInfoXml) : []
  const knownFilamentIds = new Set(projectFilaments.map((filament) => filament.id))
  const plates = parsedPlates.length > 0
    ? parsedPlates
    : modelSettingsPlates.length > 0
      ? buildModelSettingsOnlyPlates(modelSettingsPlates, knownFilamentIds)
    : thumbnailPlateFiles.size > 0
      ? buildThumbnailOnlyPlates(thumbnailPlateFiles)
      : [defaultPlate()]
  const nozzleMap = nozzleManualExtruderMapping(projectSettingsJson, modelSettingsXml) ?? extractNozzleMapping(projectSettingsJson, sliceInfoXml)
  const compatiblePrinterModels = extractCompatiblePrinterModels(projectSettingsJson, sliceInfoXml)
  const bakedProfiles = extractBakedProfileNames(projectSettingsJson)
  const plateType = extractPlateType(projectSettingsJson)
  const projectNozzleSizes = extractProjectNozzleSizes(projectSettingsJson)
  const projectFilamentMap = new Map(projectFilaments.map((f) => [f.id, f]))
  // Whether a plate generates (manual/auto) support is only decided at slice time, so for
  // UNSLICED projects we can't scope the support material to specific plates. When support is
  // enabled project-wide we therefore surface its dedicated support filament(s) on every plate
  // (see the per-plate loop). Sliced projects carry the authoritative list in slice_info.
  const projectSupport = parseProjectDedicatedSupport(projectSettingsJson)
  // Project-level filaments designated as support material: the `support_filament` /
  // `support_interface_filament` process settings plus any filament flagged
  // `filament_is_support`. Surfaced so consumers (e.g. the editor's remove-guard) know a
  // material is in use as support even though no object's geometry references it directly.
  const projectSupportConfig = parseProjectSupportConfig(projectSettingsJson)
  const supportFilamentIds = [
    ...new Set(
      [
        projectSupportConfig.supportFilamentId,
        projectSupportConfig.supportInterfaceFilamentId,
        ...projectSupport.filamentIds
      ].filter((id): id is number => id != null && id > 0)
    )
  ].sort((left, right) => left - right)
  const featureFilamentIds = parseProjectFeatureFilamentIds(projectSettingsJson, projectFilaments.length)
  const usingSliceInfo = parsedPlates.length > 0

  for (const filament of projectFilaments) {
    filament.nozzleId = nozzleMap.get(filament.id) ?? null
  }

  const modelSettingsPlateMap = new Map(modelSettingsPlates.map((plate) => [plate.index, plate]))

  for (const plate of plates) {
    const metadata = modelSettingsPlateMap.get(plate.index)
    if (metadata?.name) plate.name = metadata.name
    if (metadata?.thumbnailFile && !plate.thumbnailFile) plate.thumbnailFile = metadata.thumbnailFile
    // Prefer model_settings objects over slice_info's: their ids are the model `object_id`
    // used everywhere downstream (scene instances, slice-time model_instance removal, and
    // per-object overrides), whereas slice_info lists objects by `identify_id`, a different
    // id space that wouldn't match the instances, breaking the per-object print toggle and
    // ghosting the whole model. Fall back to slice_info objects only when model_settings has none.
    if ((metadata?.objects.length ?? 0) > 0) {
      plate.objects = metadata!.objects
    }
    if (plate.filaments.length === 0 && (metadata?.usedFilamentIds.length ?? 0) > 0) {
      // Stale-ref filter as in buildModelSettingsOnlyPlates: see filterUsedFilamentIds.
      plate.filaments = filterUsedFilamentIds(metadata?.usedFilamentIds ?? [], knownFilamentIds).map((id) => ({
        id,
        filamentType: null,
        filamentName: null,
        color: null,
        usedGrams: null,
        usedMeters: null,
        nozzleId: null,
        nozzleDiameter: null,
        chamberTemperature: null
      }))
    }
    // Project-wide support: add the dedicated support material(s) to every unsliced plate so they
    // can be assigned/mapped, even though we can't tell pre-slice which plates actually use them.
    // Only filaments flagged `filament_is_support` are added, never the support-BASE color, so a
    // regular print colour never appears "used" on a plate whose geometry doesn't use it.
    // A wall or infill material chosen for the whole project prints on every plate with a model.
    const addedFilamentIds = usingSliceInfo ? [] : [
      ...(projectSupport.enabled ? projectSupport.filamentIds : []),
      ...(plate.objects.length > 0 ? featureFilamentIds : [])
    ]
    if (addedFilamentIds.length > 0) {
      for (const addedFilamentId of addedFilamentIds) {
        if (plate.filaments.some((filament) => filament.id === addedFilamentId)) continue
        plate.filaments.push({
          id: addedFilamentId,
          filamentType: null,
          filamentName: null,
          color: null,
          usedGrams: null,
          usedMeters: null,
          nozzleId: null,
          nozzleDiameter: null,
          chamberTemperature: null
        })
      }
      plate.filaments.sort((left, right) => left.id - right.id)
    }
    // The EFFECTIVE bed type: the plate's own `bed_type` where it states one, else the project's
    // `curr_bed_type`. That is the order the engine resolves in (`BambuStudio.cpp:6897` applies the
    // plate config over the project's), so it is what every chip and estimate should show. The
    // override itself rides alongside, because only the editor can tell inherit from same-value.
    plate.bedTypeOverride = metadata?.bedTypeOverride ?? null
    plate.plateType = plate.bedTypeOverride ?? plateType
    plate.printSequence = metadata?.printSequence ?? null
    plate.firstLayerFilamentSequence = metadata?.firstLayerFilamentSequence ?? null
    plate.otherLayerFilamentSequences = metadata?.otherLayerFilamentSequences ?? null
    plate.spiralMode = metadata?.spiralMode ?? null
    plate.locked = metadata?.locked ?? false
    // Unsliced plates have no slice_info nozzle metadata; show the project's configured
    // nozzle diameters instead so 3MFs get the same nozzle chips as sliced files.
    if (plate.nozzleSizes.length === 0 && projectNozzleSizes.length > 0) {
      plate.nozzleSizes = [...projectNozzleSizes]
    }
    // Baked layer G-code (filament changes / pauses), so pre-slice surfaces can show and
    // edit them without opening the archive again. Omitted (not []) when the sidecar has
    // no entries for the plate: absent and empty mean the same downstream.
    if (customGcodeXml) {
      const changes = parseCustomGcodeToolChanges(customGcodeXml, plate.index)
      if (changes.length > 0) plate.filamentChanges = changes.map(({ z, filamentId }) => ({ z, filamentId }))
      const pauses = parseCustomGcodePauses(customGcodeXml, plate.index)
      if (pauses.length > 0) plate.pauses = pauses
    }
    // The slicer's filament grouping, for the Filament Track Switch arrangement hint. Omitted
    // rather than defaulted to []: absent means "this plate was not sliced for a switch", which
    // the arrangement rule must be able to tell from "sliced, and everything is in one group".
    const optimalAssignment = parseOptimalAssignment(filamentSequenceJson, plate.index)
    if (optimalAssignment) plate.optimalAssignment = optimalAssignment
    const plateNozzleMap = extractNozzleMapping(projectSettingsJson, sliceInfoXml, plate.index)
    for (const filament of plate.filaments) {
      if (!filament.filamentName) {
        filament.filamentName = projectFilamentMap.get(filament.id)?.filamentName ?? null
      }
      filament.nozzleId = plateNozzleMap.get(filament.id) ?? null
      filament.chamberTemperature = projectFilamentMap.get(filament.id)?.chamberTemperature ?? null
    }
  }

  // Geometry-only 3MF: no Bambu project metadata at all: neither slice_info nor
  // model_settings produced a plate (the plates above are fabricated placeholders).
  // Such a file is a mesh container (a vanilla CAD export), not an openable project:
  // the editor's scene parse requires model_settings, so consumers route these files
  // down the STL/STEP mesh paths (preview, mesh thumbnail, import-into-project)
  // instead of the project editor. An editor "New 3MF" scaffold always writes
  // model_settings, so self-authored projects can never classify as geometry-only.
  const geometryOnly = parsedPlates.length === 0 && modelSettingsPlates.length === 0
  const objectExport = extractModelKindMarker(projectSettingsJson) === PRINTSTREAM_MODEL_KIND_OBJECT_EXPORT
  // The project's embedded settings contradict its own machine topology, which makes BambuStudio
  // read out of bounds and abort the slice (see flush-volumes-matrix.ts). Surfaced so the editor
  // and the slice dialog can offer a repair instead of letting the user hit an opaque CLI crash;
  // nothing repairs it automatically: the file is only rewritten when the user asks.
  // Two independent invariants, reported SEPARATELY. One boolean was not enough: the repair banner
  // has to tell the user what is actually wrong with THEIR file, and the two failures have nothing
  // in common from where they sit, one makes slicing fail, the other stops Bambu Studio opening
  // the project at all. `needsSettingsRepair` stays as the gate so existing callers are unaffected.
  // Which defects exist is owned by `repairs/`, this path only reports what it is told, so a new
  // repairable defect never edits the parser.
  const settingsRepairs = collectSettingsRepairs(projectSettingsJson, modelSettingsXml)
  const settingsRepairReasons = settingsRepairs.map((repair) => repair.reason)
  // The subset the Repair action would DECLINE, so a surface can withhold a button that cannot
  // work rather than writing a new version that changes nothing (issue #101). Carried alongside
  // the full list rather than replacing it: the reasons are what every existing caller reads.
  const unrepairableSettingsRepairReasons = settingsRepairs.filter((repair) => !repair.repairable).map((repair) => repair.reason)
  const needsSettingsRepair = settingsRepairReasons.length > 0
  // The Bambu Studio build that saved this project. BambuStudio REFUSES to open a project from a
  // newer version than the engine slicing it (major.minor only: see bambu-file-version.ts), so
  // the slice dialog needs this to warn before the user burns a job on an exit-232 refusal.
  const projectVersion = extractProjectVersion(projectSettingsJson)
  // Which kind of machine this was sliced for. A file sliced with a Filament Track Switch must not
  // be printed on a machine without one (and vice versa): BambuStudio refuses the mismatch
  // outright, so the print dialogs need this to say why before the printer does.
  const slicedWithFilamentTrackSwitch = extractSlicedWithFilamentTrackSwitch(projectSettingsJson)
  // How many nozzles the project's printer has. A single-nozzle file prints only on the right
  // nozzle of a dual-nozzle printer (see `filament-print-nozzle.ts`), so the print dialogs and
  // the dispatch guard need this to restrict the trays they accept.
  const projectExtruderCount = extractProjectExtruderCount(projectSettingsJson)
  const projectNozzleFlows = extractProjectNozzleFlows(projectSettingsJson)

  return { plates, projectFilaments, projectPlateType: plateType, filamentGroupingByHand: isFilamentGroupingByHand(modelSettingsXml, projectSettingsJson), compatiblePrinterModels, supportFilamentIds, ...(featureFilamentIds.length > 0 ? { featureFilamentIds } : {}), geometryOnly, objectExport, needsSettingsRepair, settingsRepairReasons, unrepairableSettingsRepairReasons, projectVersion, slicedWithFilamentTrackSwitch, projectExtruderCount, ...(projectNozzleFlows.length > 0 ? { projectNozzleFlows } : {}), ...bakedProfiles }
}

/**
 * `project_settings.config` key the editor's single-object export stamps on its output
 * (value {@link PRINTSTREAM_MODEL_KIND_OBJECT_EXPORT}). Such a file is a full Bambu
 * project by construction, that is what preserves the object's parts/materials/paint,
 * but it exists to be a reusable MODEL, so the library's default treatment is model-like
 * (preview on click) while project capabilities (slice/edit) stay reachable from menus.
 * BambuStudio tolerates the foreign key: its JSON config loader records unrecognized
 * keys and skips them (the same forward-compatibility path newer-Studio files rely on).
 * Writer counterpart: `applyModelKindMarker` in the API's `three-mf-scene-builder.ts`.
 */
export const PRINTSTREAM_MODEL_KIND_KEY = 'printstream_model_kind'
export const PRINTSTREAM_MODEL_KIND_OBJECT_EXPORT = 'object-export'

function extractModelKindMarker(projectSettingsJson: string | null): string | null {
  if (!projectSettingsJson) return null
  try {
    const parsed = JSON.parse(projectSettingsJson) as Record<string, unknown>
    const value = parsed?.[PRINTSTREAM_MODEL_KIND_KEY]
    return typeof value === 'string' ? value : null
  } catch {
    return null
  }
}

export function defaultPlate(): BridgeLibraryThreeMfPlate {
  return {
    index: 1,
    name: null,
    gcodeFile: 'Metadata/plate_1.gcode',
    pickFile: 'Metadata/pick_1.png',
    thumbnailFile: 'Metadata/plate_1.png',
    plateType: null,
    nozzleSizes: [],
    filaments: [],
    objects: []
  }
}

export function buildThumbnailOnlyPlates(thumbnailPlateFiles: Map<number, string>): BridgeLibraryThreeMfPlate[] {
  return [...thumbnailPlateFiles].map(([index, thumbnailFile]) => ({
    index,
    name: null,
    gcodeFile: `Metadata/plate_${index}.gcode`,
    pickFile: buildDefaultPickFilePath(index),
    thumbnailFile,
    plateType: null,
    nozzleSizes: [],
    filaments: [],
    objects: []
  }))
}

export function buildModelSettingsOnlyPlates(
  plates: ModelSettingsPlateMetadata[],
  projectFilamentIds: ReadonlySet<number> | null = null
): BridgeLibraryThreeMfPlate[] {
  return plates.map((plate) => ({
    index: plate.index,
    name: plate.name,
    gcodeFile: `Metadata/plate_${plate.index}.gcode`,
    pickFile: buildDefaultPickFilePath(plate.index),
    thumbnailFile: plate.thumbnailFile ?? `Metadata/plate_${plate.index}.png`,
    plateType: null,
    nozzleSizes: [],
    filaments: filterUsedFilamentIds(plate.usedFilamentIds, projectFilamentIds).map((id) => ({
      id,
      filamentType: null,
      filamentName: null,
      color: null,
      usedGrams: null,
      usedMeters: null,
      nozzleId: null,
      nozzleDiameter: null,
      chamberTemperature: null
    })),
    objects: plate.objects,
    bedTypeOverride: plate.bedTypeOverride,
    printSequence: plate.printSequence,
    spiralMode: plate.spiralMode,
    locked: plate.locked
  }))
}

/**
 * Drop object/part `extruder` references beyond the project's filament list. Such a ref is STALE
 * data, a save that removed materials without rewriting every reference (seen in production: a
 * 1-filament project whose part still said extruder 2). BambuStudio clamps them on load; surfacing
 * them here fabricates a filament, which flips every "multi-material" consumer (the editor renders
 * a prime tower on a single-filament plate). A file with no project filament list has nothing to
 * validate against, so refs pass through unchanged.
 */
function filterUsedFilamentIds(usedFilamentIds: number[], projectFilamentIds: ReadonlySet<number> | null): number[] {
  if (!projectFilamentIds || projectFilamentIds.size === 0) return usedFilamentIds
  return usedFilamentIds.filter((id) => projectFilamentIds.has(id))
}

export function buildDefaultPickFilePath(plateIndex: number): string {
  return `Metadata/pick_${plateIndex}.png`
}

/** The time a sliced filament spends loading and unloading, as a field to spread; empty when not recorded. */
function filamentChangeSeconds(attrs: Record<string, string>): { changeSeconds?: number } {
  const load = numOrNull(attrs.total_load_time)
  const unload = numOrNull(attrs.total_unload_time)
  return load == null && unload == null ? {} : { changeSeconds: (load ?? 0) + (unload ?? 0) }
}

/** The engine's names for a nozzle's flow, as `volume_type` spells them. `Hybrid` names no single one. */
const SLICED_NOZZLE_FLOWS: Record<string, PrinterNozzleFlow> = {
  'Standard': 'standard',
  'High Flow': 'high',
  'TPU High Flow': 'tpu-high',
  'TPU285': 'tpu-285',
  'E3D High Flow': 'e3d-high'
}

/** The flow of the nozzle a sliced filament prints with, as a field to spread; empty when not recorded. */
function slicedNozzleFlow(attrs: Record<string, string>): { nozzleFlow?: PrinterNozzleFlow } {
  const flow = SLICED_NOZZLE_FLOWS[attrs.volume_type ?? '']
  return flow ? { nozzleFlow: flow } : {}
}

/**
 * Whether a sliced filament is printed on its own (`directly_used`), as a field to spread. False
 * means the plate uses it only as a part of a mixed filament. Empty when the file does not say,
 * which every reader takes as true, as BambuStudio does.
 */
function slicedDirectUse(attrs: Record<string, string>): { directlyUsed?: boolean } {
  const value = attrs.directly_used
  return value == null || value === '' ? {} : { directlyUsed: value === 'true' || value === '1' }
}

/**
 * Whether the project's nozzle grouping was made by hand rather than worked out by the slicer.
 * BambuStudio records the mode on each plate, and the project carries one of its own. A hand-made
 * grouping is the only one worth carrying into the next slice: an automatic one is just the last
 * result, and the slicer works it out again.
 */
function isFilamentGroupingByHand(modelSettingsXml: string | null, projectSettingsJson: string | null): boolean {
  if (modelSettingsXml && modelSettingsCarriesManualFilamentMap(modelSettingsXml)) return true
  // The project's own mode counts beside the plates': a save here records a hand-made grouping
  // there (`applyFilamentGroupingOriginToProjectSettings`) while the plates keep what they said.
  try {
    return isHandMadeFilamentMapMode((JSON.parse(projectSettingsJson ?? '{}') as Record<string, unknown>).filament_map_mode)
  } catch {
    return false
  }
}

/**
 * The nozzle each filament of a "Nozzle Manual" project prints on, at the level a two-extruder
 * machine lets us keep it: the extruder. There `filament_nozzle_map` counts hotends of the rack, so
 * reading it as an extruder would send a material to a nozzle the printer does not have; the
 * project's `filament_map` names the extruder. Null for any other project.
 */
function nozzleManualExtruderMapping(projectSettingsJson: string | null, modelSettingsXml: string | null): Map<number, number> | null {
  let settings: Record<string, unknown>
  try {
    settings = JSON.parse(projectSettingsJson ?? '') as Record<string, unknown>
  } catch {
    return null
  }
  if (!settings || typeof settings !== 'object') return null
  const grouping = resolveNozzleManualGrouping(settings, modelSettingsXml)
  if (!grouping || !('keptByExtruder' in grouping)) return null

  const physicalExtruderMap = stringArray(settings.physical_extruder_map)
  const mapping = new Map<number, number>()
  grouping.keptByExtruder.forEach((extruder, slot) => {
    const target = numberAt(physicalExtruderMap, Number(extruder) - 1)
    if (target !== null) mapping.set(slot + 1, normalizeProjectNozzleTarget(target, physicalExtruderMap))
  })
  return mapping
}

/**
 * Parse Bambu Studio's `slice_info.config` XML. Format (excerpt):
 *
 *   <plate>
 *     <metadata key="index" value="1"/>
 *     <metadata key="thumbnail_file" value="Metadata/plate_1.png"/>
 *     <filament id="1" type="PLA" color="#ABCDEF" used_g="12.34" used_m="4.56"/>
 *     ...
 *   </plate>
 *
 * Implemented with a small regex pass. The file is tightly controlled
 * by Bambu Studio output and never user-edited, so a forgiving regex is
 * good enough and avoids pulling in an XML parser dep.
 */
function parseSliceInfo(xml: string): BridgeLibraryThreeMfPlate[] {
  const plates: BridgeLibraryThreeMfPlate[] = []
  const plateBlocks = xml.match(/<plate\b[^>]*>[\s\S]*?<\/plate>/g) ?? []
  for (const block of plateBlocks) {
    const meta = new Map<string, string>()
    for (const match of block.matchAll(/<metadata\s+key="([^"]+)"\s+value="([^"]*)"\s*\/>/g)) {
      const key = match[1]
      const value = match[2]
      if (key != null && value != null) meta.set(key, decodeXmlAttributeValue(value))
    }
    const filaments: BridgeLibraryThreeMfFilament[] = []
    // `[^>]*?` rather than `[^/>]*`: an attribute VALUE may legitimately contain a slash, and
    // excluding it from the attribute run makes the whole entry fail to match and vanish. Lazy so
    // the optional self-closing slash is still consumed by `\/?>` rather than by the run.
    for (const match of block.matchAll(/<filament\b([^>]*?)\/?>(?:<\/filament>)?/g)) {
      const attrs = parseAttrs(match[1] ?? '')
      filaments.push({
        id: parseInt(attrs.id ?? '0', 10) || filaments.length + 1,
        filamentType: attrs.type ?? null,
        filamentName: null,
        color: normalizeColor(attrs.color),
        nozzleId: null,
        nozzleDiameter: normalizeNozzleDiameter(attrs.nozzle_diameter),
        chamberTemperature: null,
        usedGrams: numOrNull(attrs.used_g),
        usedMeters: numOrNull(attrs.used_m),
        ...filamentChangeSeconds(attrs),
        ...slicedNozzleFlow(attrs),
        ...slicedDirectUse(attrs)
      })
    }
    const objects: BridgeLibraryThreeMfObject[] = []
    // Same slash rule as the filaments above, and it BITES here: object names routinely contain
    // one ("Bracket 1/2", "CHM 1/2"), and `[^/>]*` made every such entry fail to match, so the
    // object silently disappeared from the print picker and from skip resolution.
    for (const match of block.matchAll(/<object\b([^>]*?)\/?>(?:<\/object>)?/g)) {
      const attrs = parseAttrs(match[1] ?? '')
      const identifyIdValue = parseInt(attrs.identify_id ?? '', 10)
      const idValue = Number.isFinite(identifyIdValue) ? identifyIdValue : parseInt(attrs.id ?? '', 10)
      const name = attrs.name?.trim()
      if (!name) continue
      objects.push({
        id: Number.isFinite(idValue) ? idValue : objects.length + 1,
        name,
        // slice_info lists one entry per instance keyed by identify_id, so when that
        // attribute is present the entry's firmware skip handle is the id itself.
        identifyIds: Number.isFinite(identifyIdValue) ? [identifyIdValue] : [],
        // slice_info records what a past slice DID; per-object overrides live only in
        // model_settings, and its ids are a different space anyway (identify_id vs object_id).
        processOverrides: {}
      })
    }
    const indexValue = parseInt(meta.get('index') ?? '0', 10)
    const index = Number.isFinite(indexValue) && indexValue > 0 ? indexValue : plates.length + 1
    plates.push({
      index,
      name: meta.get('plater_name') || meta.get('name') || null,
      gcodeFile: meta.get('gcode_file') ?? `Metadata/plate_${index}.gcode`,
      pickFile: meta.get('pick_file') ?? buildDefaultPickFilePath(index),
      thumbnailFile: meta.get('thumbnail_file') ?? `Metadata/plate_${index}.png`,
      plateType: null,
      nozzleSizes: collectPlateNozzleSizes(meta.get('nozzle_diameters'), filaments),
      filaments,
      objects,
      prediction: numOrNull(meta.get('prediction')),
      weight: numOrNull(meta.get('weight')),
      ...plateTimelapseIssues(block)
    })
  }
  plates.sort((a, b) => a.index - b.index)
  return plates
}

/**
 * Parse `project_settings.config` (JSON) for the project's global filament
 * list. Bambu Studio writes parallel arrays, `filament_colour`,
 * `filament_type`, `filament_ids`, `filament_settings_id`, keyed by 0-based
 * index. We expose them as 1-based ids to match the references in
 * `slice_info.config`'s `<filament id="N" .../>` entries.
 */
export function parseProjectFilaments(json: string): BridgeLibraryThreeMfProjectFilament[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const record = parsed as Record<string, unknown>
  const colors = stringArray(record.filament_colour)
  const types = stringArray(record.filament_type)
  const names = stringArray(record.filament_settings_id)
  const chamberTemperatures = nullableNumberArray(record.chamber_temperatures)
  // Per-slot material CHARACTER, parallel '0'/'1' arrays alongside filament_type. Distinct from
  // the index's `supportFilamentIds`, which also folds in whichever slots the support_filament /
  // support_interface_filament settings currently point at: these flags describe the material
  // itself, so classification (see `support-recommendations.ts`) must read them, not that union.
  const supportFlags = stringArray(record.filament_is_support)
  const solubleFlags = stringArray(record.filament_soluble)
  // The slot's `filament_vendor`. Carried because a preset's BRAND is not derivable from its name:
  // Polymaker ships "PolyLite PLA", so a project preset minted without this field brands itself
  // "PolyLite PLA" where the installed preset of the very same name brands "Polymaker PolyLite PLA".
  // Any comparison between the two then fails to match a preset against itself, and only for
  // third-party vendors, since every Bambu preset name already begins with its brand.
  const vendors = stringArray(record.filament_vendor)
  // The slot's price per kilogram, BambuStudio's `filament_cost` ("Filament price. For statistics
  // only", sidetext "money/kg"). It carries NO currency, in the 3MF or in Studio, so a consumer
  // renders a bare number or supplies its own symbol; do not invent a currency field here.
  const costs = nullableNumberArray(record.filament_cost)
  const mixedFilaments = parseProjectMixedFilaments(record)
  const nozzleSizes = readProjectNozzleSizes(record)
  // Every parallel array counts toward the slot total, including the support/soluble
  // flags: omitting them truncated the filament list whenever they were the longest,
  // and those flags now drive preset filtering (`resolveDisplayFilamentType`).
  const length = Math.max(colors.length, types.length, names.length, chamberTemperatures.length, supportFlags.length, solubleFlags.length, vendors.length, costs.length, mixedFilaments.length)
  const out: BridgeLibraryThreeMfProjectFilament[] = []
  for (let i = 0; i < length; i++) {
    out.push({
      id: i + 1,
      filamentType: types[i] ?? null,
      filamentName: cleanFilamentName(names[i]) ?? null,
      // The slot's `filament_settings_id` VERBATIM, machine suffix and all. `filamentName` above is
      // a display value and is lossy in a way that destroys identity: it strips `@BBL...`, so a
      // built-in ("Bambu PLA Basic @BBL H2D") and a workspace preset inheriting it ("… - 55 degree
      // plate") both collapse to "Bambu PLA Basic". No installed preset is literally named that, so
      // binding a slot by the display name can never match exactly and always falls through to
      // ranked inference: where catalogue order decides between the two. This is the name
      // BambuStudio itself looks up (`PresetCollection::load_external_preset` ->
      // `find_preset_internal(original_name)`), so binding reads THIS field and display reads the
      // other. Null only when the 3MF names no preset for the slot.
      filamentPresetName: names[i]?.trim() || null,
      // Verbatim, NOT normalized: `normalizeFilamentVendorLabel` folds "Bambu Lab" to "Bambu" for
      // display, and this is the identity side. Consumers normalize when they render.
      filamentVendor: vendors[i]?.trim() || null,
      color: normalizeColor(colors[i]),
      ...colorOpacity(colors[i]),
      nozzleId: null,
      ...(nozzleSizes?.[i] ? { nozzleDiameter: nozzleSizes[i] } : {}),
      chamberTemperature: chamberTemperatures[i] ?? null,
      isSupport: configFlag(supportFlags[i]),
      isSoluble: configFlag(solubleFlags[i]),
      costPerKg: costs[i] ?? null,
      mixedFilament: mixedFilaments[i] ?? null
    })
  }
  return out
}

/** How solid a colour written as `#RRGGBBAA` is; nothing for an opaque one or one without alpha. */
function colorOpacity(value: string | undefined): { opacity?: number } {
  const alpha = /^#?[0-9a-f]{6}([0-9a-f]{2})$/i.exec(value?.trim() ?? '')?.[1]
  const opacity = alpha === undefined ? 1 : Number((Number.parseInt(alpha, 16) / 255).toFixed(2))
  return opacity < 1 ? { opacity } : {}
}

/**
 * Read one entry of a BambuStudio '0'/'1' flag array. Null (rather than false) when the slot is
 * absent, so consumers can tell "the project said no" from "the project never said", and fall
 * back to their own heuristics only in the latter case.
 */
function configFlag(value: string | undefined): boolean | null {
  if (value === undefined) return null
  return value === '1'
}

export function nullableNumberArray(value: unknown): Array<number | null> {
  return Array.isArray(value)
    ? value.map((entry) => {
      if (typeof entry === 'number' && Number.isFinite(entry)) return entry
      if (typeof entry === 'string') {
        const parsed = Number.parseFloat(entry)
        return Number.isFinite(parsed) ? parsed : null
      }
      return null
    })
    : []
}

export function extractPlateType(projectSettingsJson: string | null): string | null {
  if (!projectSettingsJson) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as Record<string, unknown>
  return typeof record.curr_bed_type === 'string'
    ? normalizePlateType(record.curr_bed_type)
    : null
}

/**
 * The Bambu Studio version stamped into `project_settings.config` (`version`, zero-padded like
 * `"02.08.00.50"`). Mirrors the `3D/3dmodel.model` `Application` metadata; project_settings is used
 * because the parser already receives it. Null when absent or unparseable: callers must treat that
 * as "unknown" and never as "compatible".
 */
export function extractProjectVersion(projectSettingsJson: string | null): string | null {
  if (!projectSettingsJson) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const raw = (parsed as Record<string, unknown>).version
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return /^\d+(\.\d+)*$/.test(trimmed) ? trimmed : null
}

/**
 * Was this project sliced for a machine with a Filament Track Switch
 * (`has_filament_switcher` in `project_settings.config`)?
 *
 * BambuStudio writes this from the connected printer's switch readiness and then refuses to print
 * a file whose value disagrees with the machine in front of it, because the two cases produce
 * different filament-to-extruder groupings and the baked tool changes assume one of them.
 *
 * An ABSENT key is `false`, not unknown: that is how BambuStudio's CLI defaults it
 * (`BambuStudio.cpp`), and it is how every project saved before the switch existed must read.
 */
export function extractSlicedWithFilamentTrackSwitch(projectSettingsJson: string | null): boolean {
  if (!projectSettingsJson) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return false
  }
  if (!parsed || typeof parsed !== 'object') return false
  const raw = (parsed as Record<string, unknown>).has_filament_switcher
  // BambuStudio serializes bools as `"1"`/`"0"` in some writers and as JSON true/false in others.
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'string') return raw.trim() === '1' || raw.trim().toLowerCase() === 'true'
  if (typeof raw === 'number') return raw === 1
  return false
}

/**
 * Extruders in the project's printer preset: the length of `nozzle_diameter`, one entry per
 * extruder. This is the count BambuStudio's print dialog reads as the task's extruder count
 * (`SelectMachineDialog::get_print_task_total_extruder_count`). Null when the project has no
 * settings or no such array, which callers must read as "unknown", never as one.
 */
export function extractProjectExtruderCount(projectSettingsJson: string | null): number | null {
  if (!projectSettingsJson) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const raw = (parsed as Record<string, unknown>).nozzle_diameter
  return Array.isArray(raw) && raw.length > 0 ? raw.length : null
}

/** The nozzle flows the project states ({@link readProjectNozzleFlows}); empty for unreadable settings. */
function extractProjectNozzleFlows(projectSettingsJson: string | null): ProjectNozzleFlow[] {
  if (!projectSettingsJson) return []
  try {
    return readProjectNozzleFlows(JSON.parse(projectSettingsJson) as Record<string, unknown>)
  } catch {
    return []
  }
}

/**
 * Project-level nozzle diameters (`nozzle_diameter`, one entry per extruder) from
 * project settings. Used to backfill plate nozzle sizes for UNSLICED projects, whose
 * plates carry no slice_info `nozzle_diameters` metadata yet.
 */
export function extractProjectNozzleSizes(projectSettingsJson: string | null): string[] {
  if (!projectSettingsJson) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const record = parsed as Record<string, unknown>
  const raw = Array.isArray(record.nozzle_diameter) ? record.nozzle_diameter : []
  const sizes = new Set<string>()
  for (const entry of raw) {
    const normalized = normalizeNozzleDiameter(typeof entry === 'string' || typeof entry === 'number' ? String(entry) : undefined)
    if (normalized) sizes.add(normalized)
  }
  return [...sizes]
}

/**
 * The presets a project NAMES, plus the system preset its process was derived from.
 *
 * `processProfileInherits` is `inherits_group[0]`, Bambu's slot for the process preset's parent, and
 * it is load-bearing rather than decorative: the ENGINE resolves the project's process compatibility
 * from that slot, never from `print_settings_id` and never from the project's own
 * `print_compatible_printers`. With no new process loaded it reads `process_full/<parent>.json` and
 * OVERWRITES the project's declared compatibility with that preset's `compatible_printers`
 * (`BambuStudio.cpp:2760-2776`, and again at `:2890-2906`), then refuses the slice when the target
 * machine is absent from it (`:2937-3004`, exit 239). So a project retargeted to another printer
 * while keeping its own process carries a parent for the OLD machine, and only this field makes that
 * visible before the engine refuses it. Empty means "the process IS a system preset", exactly as the
 * engine reads an empty slot, so it is reported as absent rather than as the leaf's own name.
 *
 * `printerProfileInherits` is the machine's twin: the machine slot of `inherits_group`, located by
 * filament count through `readMachineInheritsSlot` (on a correctly sized record that is the LAST
 * entry, which is where the engine reads it, `BambuStudio.cpp:1998-2008`). Non-empty means a CUSTOM printer, and the engine then judges every process by this parent
 * instead of the printer's own name (`:2330-2336`, `:2924-2944`). Empty means a system printer,
 * judged by its own name, so it is reported as absent.
 */
function extractBakedProfileNames(projectSettingsJson: string | null): {
  printerProfileName: string | null
  printerProfileInherits: string | null
  processProfileName: string | null
  processProfileInherits: string | null
} {
  const none = { printerProfileName: null, printerProfileInherits: null, processProfileName: null, processProfileInherits: null }
  if (!projectSettingsJson) return none

  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return none
  }
  if (!parsed || typeof parsed !== 'object') return none
  const record = parsed as Record<string, unknown>
  const inheritsGroup = Array.isArray(record.inherits_group) ? record.inherits_group : []
  return {
    printerProfileName: firstStringValue(record.printer_settings_id),
    printerProfileInherits: readMachineInheritsSlot(record),
    processProfileName: firstStringValue(record.print_settings_id) ?? firstStringValue(record.default_print_profile),
    // Slot 0 in every case, which no filament-count arithmetic can get wrong (the MACHINE slot is
    // the one that moves with the filament count: see `machinePresetSlotIndexFor`).
    processProfileInherits: firstStringValue(inheritsGroup[0])
  }
}

export function firstStringValue(value: unknown): string | null {
  const raw = Array.isArray(value) ? value[0] : value
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null
}

/**
 * The first finite number in a config value, or null.
 *
 * Sibling of {@link firstStringValue} and needed for the same reason: Bambu writes a scalar option
 * as a bare value in one place and a one-element array in another, and a project that has been
 * through the cloud preset API carries it as a STRING ("325"). A reader that accepts only one of
 * those shapes reports "unknown" for a value the file plainly states.
 */
export function firstFiniteNumber(value: unknown): number | null {
  const raw = Array.isArray(value) ? value[0] : value
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

function collectPlateNozzleSizes(metaValue: string | undefined, filaments: BridgeLibraryThreeMfFilament[]): string[] {
  const ordered: string[] = []
  const seen = new Set<string>()

  const push = (value: string | null) => {
    if (!value || seen.has(value)) return
    seen.add(value)
    ordered.push(value)
  }

  for (const match of (metaValue ?? '').match(/\d+(?:\.\d+)?/g) ?? []) {
    push(normalizeNozzleDiameter(match))
  }
  for (const filament of filaments) {
    push(filament.nozzleDiameter)
  }

  return ordered
}

/**
 * Resolve sliced nozzle groups within their plate, overriding the legacy project hints.
 * BambuStudio's bbs_3mf importer reads nozzle.extruder_id as one-based; group_id refers to
 * nozzle.id, NOT an index into physical_extruder_map. Multiple groups can feed one extruder.
 * Files without a nozzle table retain the older direct-group interpretation below.
 */
function extractNozzleMapping(
  projectSettingsJson: string | null,
  sliceInfoXml: string | null,
  plateIndex?: number
): Map<number, number> {
  const blocks = (sliceInfoXml?.match(/<plate\b[^>]*>[\s\S]*?<\/plate>/g) ?? [])
    .filter((block, ordinal) => {
      if (plateIndex == null) return true
      // Match parseSliceInfo's fallback for older records without an explicit plate index.
      const value = /<metadata\s+key="index"\s+value="([^"]*)"\s*\/>/.exec(block)?.[1]
      const index = Number.parseInt(value ?? '', 10)
      return (Number.isFinite(index) && index > 0 ? index : ordinal + 1) === plateIndex
    })
  const scopedXml = plateIndex == null || sliceInfoXml == null ? sliceInfoXml : blocks.join('\n')
  const mapping = extractLegacyNozzleMapping(projectSettingsJson, scopedXml)
  let physicalExtruderMap: string[]
  try {
    physicalExtruderMap = stringArray(JSON.parse(projectSettingsJson ?? '{}')?.physical_extruder_map)
  } catch {
    return mapping
  }
  if (physicalExtruderMap.length < 2) return mapping

  for (const block of blocks) {
    const nozzleElements = [...block.matchAll(/<nozzle\b([^>]*?)\/?>/g)]
    if (nozzleElements.length === 0) continue
    const targets = new Map<number, number>()
    for (const match of nozzleElements) {
      const attrs = parseAttrs(match[1] ?? '')
      const groupId = Number(attrs.id ?? NaN)
      const extruder = Number(attrs.extruder_id ?? NaN) - 1
      const target = numberAt(physicalExtruderMap, extruder)
      if (Number.isInteger(groupId) && groupId >= 0 && target !== null) {
        targets.set(groupId, normalizeProjectNozzleTarget(target, physicalExtruderMap))
      }
    }
    for (const match of block.matchAll(/<filament\b([^>]*?)\/?>/g)) {
      const attrs = parseAttrs(match[1] ?? '')
      const filamentId = Number(attrs.id ?? NaN)
      if (!Number.isInteger(filamentId) || filamentId <= 0 || attrs.group_id == null) continue
      const groups = attrs.group_id.split(',').map((id) => id.trim() === '' ? NaN : Number(id))
      const resolved = groups.map((id) => targets.get(id))
      const unique = new Set(resolved)
      // A missing group or a filament that switches between physical heads has no single
      // nozzle assignment. Never reinterpret its group id as an extruder index in that case.
      if (unique.size === 1 && resolved[0] != null) mapping.set(filamentId, resolved[0])
      else mapping.delete(filamentId)
    }
  }
  return mapping
}

/**
 * Extract per-filament nozzle assignments for dual-nozzle files.
 *
 * The slicer writes two useful hints into `project_settings.config`:
 * `physical_extruder_map` remaps slicer extruders to MQTT extruder ids,
 * while `filament_nozzle_map` is the user's saved preference. When
 * `slice_info.config` carries `group_id` on `<filament>` elements, that is
 * the stronger signal because it reflects the actual sliced assignment.
 */
function extractLegacyNozzleMapping(
  projectSettingsJson: string | null,
  sliceInfoXml: string | null
): Map<number, number> {
  if (!projectSettingsJson) return new Map()

  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return new Map()
  }
  if (!parsed || typeof parsed !== 'object') return new Map()

  const record = parsed as Record<string, unknown>
  const physicalExtruderMap = stringArray(record.physical_extruder_map)
  const normalizeTarget = (target: number) => normalizeProjectNozzleTarget(target, physicalExtruderMap)
  if (physicalExtruderMap.length <= 1) return new Map()
  const filamentNozzleMap = stringArray(record.filament_nozzle_map)
  const sliceFilamentIds = sliceInfoXml ? extractSliceFilamentIds(sliceInfoXml) : []
  const hasSliceFilamentAssignments = sliceFilamentIds.length > 0

  const mapping = new Map<number, number>()
  const activeExtruders = readExtruderNozzleStats(record).map((stats) =>
    stats
      .split('|')
      .map((entry) => entry.split('#')[1] ?? '')
      .some((count) => count !== '' && count !== '0')
  )

  if (activeExtruders.filter(Boolean).length === 1) {
    const activeIndex = activeExtruders.findIndex(Boolean)
    const target = numberAt(physicalExtruderMap, activeIndex)
    if (target !== null) {
      if (sliceFilamentIds.length > 0) {
        for (const filamentId of sliceFilamentIds) mapping.set(filamentId, normalizeTarget(target))
        return mapping
      }
      const fallbackLength = filamentNozzleMap.length
      for (let i = 0; i < fallbackLength; i++) mapping.set(i + 1, normalizeTarget(target))
      return mapping
    }
  }

  const mappingFromFilamentNozzleMap = new Map<number, number>()
  for (let i = 0; i < filamentNozzleMap.length; i++) {
    const filamentTarget = numberAt(filamentNozzleMap, i)
    const target = filamentTarget === null
      ? null
      : hasSliceFilamentAssignments
        ? numberAt(physicalExtruderMap, filamentTarget)
        : filamentTarget
    if (target !== null) mappingFromFilamentNozzleMap.set(i + 1, normalizeTarget(target))
  }

  if (sliceInfoXml) {
    for (const match of sliceInfoXml.matchAll(/<filament\b([^>]*?)\/?>(?:<\/filament>)?/g)) {
      const attrs = parseAttrs(match[1] ?? '')
      const filamentId = parseInt(attrs.id ?? '', 10)
      const groupId = parseInt(attrs.group_id ?? '', 10)
      const target = numberAt(physicalExtruderMap, groupId)
      if (Number.isFinite(filamentId) && filamentId > 0 && target !== null) {
        mapping.set(filamentId, normalizeTarget(target))
      }
    }
  }
  if (mapping.size > 0) {
    if (shouldPreferFilamentNozzleMap(physicalExtruderMap, mapping, mappingFromFilamentNozzleMap, sliceInfoXml)) {
      return mappingFromFilamentNozzleMap
    }
    // `slice_info` only lists the filaments its LAST SLICE used, so on a project sliced before a
    // material was added it is authoritative but incomplete. Keep its precedence for the filaments
    // it knows about, and fall back to `filament_nozzle_map` for the ones it predates: returning
    // it alone dropped those, so a nozzle the user picked and saved (correctly written to
    // `filament_nozzle_map`) read back as "no nozzle" forever, and the next save wrote that
    // nothing straight back into the file.
    //
    // Those fallback entries are read VERBATIM as runtime nozzle ids, not through
    // `physical_extruder_map`: a slot slice_info never covered was written by our own editor save
    // (`applyNozzleAssignmentToProjectSettings`), which stores the runtime id directly. The
    // remapping above applies to slots BambuStudio itself authored alongside slice_info.
    const merged = new Map(mapping)
    for (let i = 0; i < filamentNozzleMap.length; i++) {
      const filamentId = i + 1
      if (merged.has(filamentId)) continue
      const runtimeNozzleId = numberAt(filamentNozzleMap, i)
      if (runtimeNozzleId !== null) merged.set(filamentId, runtimeNozzleId)
    }
    return merged
  }

  if (mappingFromFilamentNozzleMap.size > 0) return mappingFromFilamentNozzleMap

  return new Map()
}

/**
 * BambuStudio dual-nozzle projects can encode identity `physical_extruder_map`
 * while filament assignments are emitted in left-to-right UI order. Convert
 * those targets into printer/runtime nozzle ids (right=0, left=1).
 */
function normalizeProjectNozzleTarget(target: number, physicalExtruderMap: string[]): number {
  if (target !== 0 && target !== 1) return target
  if (!usesUiOrderedDualNozzleTargets(physicalExtruderMap)) return target
  return target === 0 ? 1 : 0
}

function usesUiOrderedDualNozzleTargets(physicalExtruderMap: string[]): boolean {
  if (physicalExtruderMap.length !== 2) return false
  return numberAt(physicalExtruderMap, 0) === 0 && numberAt(physicalExtruderMap, 1) === 1
}

/**
 * The slicer-extruder index (a legacy `slice_info` `group_id` / `filament_nozzle_map` slot value)
 * that feeds runtime nozzle `nozzleId` (0 = right, 1 = left) on the project's machine. This is
 * the exact inverse of {@link normalizeProjectNozzleTarget}: it finds the extruder slot `g`
 * whose `physical_extruder_map[g]`, normalized, equals `nozzleId`, so a value written to
 * `group_id`/`filament_nozzle_map` round-trips back to `nozzleId` through `extractNozzleMapping`.
 * The writer that persists an editor nozzle change (`apps/api/src/lib/three-mf-scene-builder.ts`)
 * uses it to keep the read and write paths inverse-free mirrors. Returns null for single-nozzle
 * projects (`physical_extruder_map` shorter than 2) or when no extruder feeds that nozzle.
 * Modern slice_info nozzle-table ids are a separate space and must be resolved through that table.
 */
export function sliceExtruderForNozzleId(nozzleId: number, physicalExtruderMap: string[]): number | null {
  if (physicalExtruderMap.length < 2) return null
  for (let extruder = 0; extruder < physicalExtruderMap.length; extruder++) {
    const runtime = numberAt(physicalExtruderMap, extruder)
    if (runtime === null) continue
    if (normalizeProjectNozzleTarget(runtime, physicalExtruderMap) === nozzleId) return extruder
  }
  return null
}

function shouldPreferFilamentNozzleMap(
  physicalExtruderMap: string[],
  mappingFromSliceInfo: ReadonlyMap<number, number>,
  mappingFromFilamentNozzleMap: ReadonlyMap<number, number>,
  sliceInfoXml: string | null
): boolean {
  if (mappingFromFilamentNozzleMap.size === 0) return false
  if (!hasNonIdentityPhysicalExtruderMap(physicalExtruderMap)) return false
  if (sliceInfoHasConcreteFilamentUsage(sliceInfoXml)) return false

  for (const [filamentId, sliceTarget] of mappingFromSliceInfo.entries()) {
    const filamentTarget = mappingFromFilamentNozzleMap.get(filamentId)
    if (filamentTarget != null && filamentTarget !== sliceTarget) return true
  }
  return false
}

function hasNonIdentityPhysicalExtruderMap(physicalExtruderMap: string[]): boolean {
  for (let index = 0; index < physicalExtruderMap.length; index++) {
    const target = numberAt(physicalExtruderMap, index)
    if (target != null && target !== index) return true
  }
  return false
}

function sliceInfoHasConcreteFilamentUsage(sliceInfoXml: string | null): boolean {
  if (!sliceInfoXml) return false
  for (const match of sliceInfoXml.matchAll(/<filament\b([^>]*?)\/?>(?:<\/filament>)?/g)) {
    const attrs = parseAttrs(match[1] ?? '')
    if (
      attrs.used_g != null
      || attrs.used_m != null
      || attrs.used_for_object != null
      || attrs.used_for_support != null
      || attrs.tray_info_idx != null
    ) {
      return true
    }
  }
  return false
}

/**
 * The 1-based filament ids a `slice_info.config` record covers, ascending.
 *
 * `slice_info.config` describes a PREVIOUS slice: one `<filament>` entry per filament that slice
 * used. Callers writing a 3MF use this to check the record still describes the project's current
 * filament set: BambuStudio builds its per-plate nozzle grouping from these entries, so a record
 * covering a different set makes the engine derive a mismatched filament map (a SHORTER one is an
 * out-of-bounds read that aborts the slice; see docs/slicer-architecture.md).
 */
export function sliceRecordFilamentIds(xml: string): number[] {
  return extractSliceFilamentIds(xml)
}

function extractSliceFilamentIds(xml: string): number[] {
  const ids = new Set<number>()
  for (const match of xml.matchAll(/<filament\b([^>]*?)\/?>(?:<\/filament>)?/g)) {
    const attrs = parseAttrs(match[1] ?? '')
    const filamentId = parseInt(attrs.id ?? '', 10)
    if (Number.isFinite(filamentId) && filamentId > 0) ids.add(filamentId)
  }
  return Array.from(ids.values()).sort((left, right) => left - right)
}

function extractCompatiblePrinterModels(
  projectSettingsJson: string | null,
  sliceInfoXml: string | null
): PrinterModel[] {
  const models = new Set<PrinterModel>()

  if (projectSettingsJson) {
    let parsed: unknown
    try {
      parsed = JSON.parse(projectSettingsJson)
    } catch {
      parsed = null
    }
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      collectNormalizedModels(record.printer_model, models)
      collectNormalizedModels(record.printer_settings_id, models)
      collectNormalizedModels(record.compatible_printers, models)
      collectNormalizedModels(record.print_compatible_printers, models)
      collectNormalizedModels(record.models, models)
    }
  }

  if (sliceInfoXml) {
    for (const match of sliceInfoXml.matchAll(/<metadata\s+key="printer_model_id"\s+value="([^"]+)"\s*\/>/g)) {
      const normalized = normalizePrinterModelId(match[1])
      if (normalized) models.add(normalized)
    }
  }

  return Array.from(models)
}

/**
 * Collect normalized printer models out of a project-settings value (used both for the index's
 * `compatiblePrinterModels` and the scene reader's bed fallback). Exported for the scene reader.
 */
export function collectNormalizedModels(value: unknown, models: Set<PrinterModel>): void {
  if (typeof value === 'string') {
    for (const entry of parseSerializedModelValues(value)) {
      const normalized = normalizePrinterModelName(entry)
      if (normalized) models.add(normalized)
    }
    return
  }
  if (!Array.isArray(value)) return
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    for (const candidate of parseSerializedModelValues(entry)) {
      const normalized = normalizePrinterModelName(candidate)
      if (normalized) models.add(normalized)
    }
  }
}

/**
 * Longest printer-model value worth parsing. Real `printer_model` /
 * `compatible_printers` values are at most a few KB; the cap keeps the
 * forgiving regexes below from backtracking over a pathological entry.
 */
const SERIALIZED_MODEL_VALUE_LIMIT = 64 * 1024

function parseSerializedModelValues(value: string): string[] {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > SERIALIZED_MODEL_VALUE_LIMIT) return []

  const bracketedMatches = Array.from(trimmed.matchAll(/\[([^\]]+)\]/g), (match) => match[1]?.trim() ?? '')
    .filter(Boolean)
    .map((entry) => entry.replace(/\+\+.*$/, '').trim())
    .filter(Boolean)
  if (bracketedMatches.length > 0) return bracketedMatches

  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        return parsed.filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.trim()).filter(Boolean)
      }
    } catch {
      // Fall through to delimiter-based parsing.
    }
  }

  return trimmed
    .split(/[;\n,]+/)
    .map((entry) => entry.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
}

function normalizePrinterModelId(value: string | undefined): PrinterModel | null {
  if (!value) return null
  const key = value.trim().toUpperCase()
  const mapped: Partial<Record<string, PrinterModel>> = {
    C11: 'X1C',
    C13: 'X1E',
    N6: 'X2D',
    P1S: 'P1S',
    P2S: 'P2S',
    P1P: 'P1P',
    A11: 'A1',
    N1: 'A1',
    A12: 'A1mini',
    A04: 'A1mini',
    N2S: 'A1mini',
    N9: 'A2L',
    O1D: 'H2D',
    'BL-D001': 'H2D',
    H2DPRO: 'H2DPRO',
    O1C: 'H2C',
    O1C2: 'H2C',
    H2S: 'H2S',
    N10: 'H3C',
    'N10-V2': 'H3C',
    N11: 'P3C',
    'N11-V2': 'P3C'
  }
  return mapped[key] ?? null
}

/** Normalize a free-form printer model string into a known {@link PrinterModel}. Exported for the scene reader. */
export function normalizePrinterModelName(value: string | undefined): PrinterModel | null {
  if (!value) return null
  const canonical = value
    .replace(/^#\s*/, '')
    .replace(/@BBL\b.*$/i, '')
    .replace(/\b\d+(?:\.\d+)?\s*NOZZLE\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()

  if (!canonical) return null
  if (canonical.includes('X1E')) return 'X1E'
  if (canonical.includes('X1 CARBON') || canonical.includes('X1C')) return 'X1C'
  // The plain X1, AFTER its two suffixed siblings and on a token boundary so "X1C"/"X1E"/"X2D"
  // can never reach it. Without this branch a genuine X1 project's `printer_model`
  // ("Bambu Lab X1") normalized to null, the index reported no compatible model at all, and the
  // slice/editor target fell back to the first machine in the catalogue, an A1.
  if (/(^|[^A-Z0-9])X1($|[^A-Z0-9])/.test(canonical)) return 'X1'
  if (canonical.includes('X2D')) return 'X2D'
  if (canonical.includes('P1S')) return 'P1S'
  if (canonical.includes('P2S')) return 'P2S'
  if (canonical.includes('P1P')) return 'P1P'
  if (canonical.includes('A2L')) return 'A2L'
  // A1 mini MUST be tested before A1: "BAMBU LAB A1 MINI" contains " A1 " and would
  // otherwise classify as A1, which made the slice dialog auto-match A1 filament
  // profiles against the project's A1-mini machine profile and fail the CLI (#28).
  if (canonical.includes('A1 MINI') || canonical.includes('A1MINI')) return 'A1mini'
  if (/(^|[^A-Z0-9])A1($|[^A-Z0-9])/.test(canonical)) return 'A1'
  if (canonical.includes('H2C')) return 'H2C'
  if (canonical.includes('H3C')) return 'H3C'
  if (canonical.includes('P3C')) return 'P3C'
  if (canonical.includes('H2D PRO') || canonical.includes('H2DPRO')) return 'H2DPRO'
  if (canonical.includes('H2S')) return 'H2S'
  if (canonical.includes('H2D')) return 'H2D'
  return normalizePrinterModelId(canonical)
}

/**
 * Inner bodies of every `<tag ...>...</tag>` element, located with indexOf
 * scans so an adversarial (unclosed / repeated) uploaded document stays
 * linear instead of triggering regex backtracking.
 */
function extractTagBlocks(xml: string, tag: string): string[] {
  const open = `<${tag}`
  const close = `</${tag}>`
  const out: string[] = []
  let cursor = 0
  while (true) {
    const start = xml.indexOf(open, cursor)
    if (start < 0) break
    const afterName = xml.charAt(start + open.length)
    if (afterName !== '' && afterName !== '>' && afterName !== '/' && !/\s/.test(afterName)) {
      cursor = start + open.length
      continue
    }
    const openEnd = xml.indexOf('>', start + open.length)
    if (openEnd < 0) break
    const end = xml.indexOf(close, openEnd + 1)
    if (end < 0) break
    out.push(xml.slice(openEnd + 1, end))
    cursor = end + close.length
  }
  return out
}

/**
 * Parse Bambu Studio's `model_settings.config` for per-plate labels and the
 * object filament ids that still matter when `slice_info.config` is absent.
 */
export function parseModelSettingsPlates(xml: string, projectSettingsJson: string | null = null): ModelSettingsPlateMetadata[] {
  const supportConfig = parseProjectSupportConfig(projectSettingsJson)
  const objectExtrudersById = parseModelSettingsObjectFilamentIds(xml, supportConfig)
  const objectNamesById = parseModelSettingsObjectNames(xml)
  const objectOverridesById = parseModelSettingsObjectProcessOverrides(xml)
  const out: ModelSettingsPlateMetadata[] = []
  const plateBlocks = xml.match(/<plate\b[^>]*>[\s\S]*?<\/plate>/g) ?? []
  for (const block of plateBlocks) {
    const meta = new Map<string, string>()
    for (const match of block.matchAll(/<metadata\s+key="([^"]+)"\s+value="([^"]*)"\s*\/>/g)) {
      const key = match[1]
      const value = match[2]
      if (key != null && value != null) meta.set(key, decodeXmlAttributeValue(value))
    }
    const id = parseInt(meta.get('plater_id') ?? '0', 10)
    if (!Number.isFinite(id) || id <= 0) continue
    const name = meta.get('plater_name')?.trim() ?? ''
    const usedFilamentIds = new Set<number>()
    const objects: BridgeLibraryThreeMfObject[] = []
    const objectsById = new Map<number, BridgeLibraryThreeMfObject>()
    for (const instanceBody of extractTagBlocks(block, 'model_instance')) {
      const objectId = Number.parseInt(instanceBody.match(/<metadata\s+key="object_id"\s+value="(\d+)"\s*\/>/)?.[1] ?? '', 10)
      if (!Number.isInteger(objectId) || objectId <= 0) continue
      for (const extruderId of objectExtrudersById.get(objectId) ?? []) {
        if (extruderId > 0) usedFilamentIds.add(extruderId)
      }
      // One entry per object (object_id), even when it has multiple instances on the plate;
      // slice-time selection operates at object granularity. Every instance's identify_id
      // (the per-instance handle firmware `skip_objects` keys on) is collected onto the
      // object's entry so consumers can map object -> skip handles without re-reading the file.
      let object = objectsById.get(objectId)
      if (!object) {
        object = {
          id: objectId,
          name: objectNamesById.get(objectId) ?? `Object ${objectId}`,
          identifyIds: [],
          processOverrides: objectOverridesById.get(objectId) ?? {}
        }
        objectsById.set(objectId, object)
        objects.push(object)
      }
      const identifyId = Number.parseInt(instanceBody.match(/<metadata\s+key="identify_id"\s+value="(\d+)"\s*\/>/)?.[1] ?? '', 10)
      if (Number.isInteger(identifyId) && !object.identifyIds.includes(identifyId)) {
        object.identifyIds.push(identifyId)
      }
    }
    out.push({
      index: id,
      name: name || null,
      thumbnailFile: meta.get('thumbnail_file') ?? null,
      usedFilamentIds: [...usedFilamentIds].sort((left, right) => left - right),
      objects,
      bedTypeOverride: canonicalCurrBedType(meta.get('bed_type')),
      printSequence: parsePlatePrintSequence(meta.get('print_sequence')),
      firstLayerFilamentSequence: parseFirstLayerFilamentSequence(meta.get('first_layer_print_sequence')),
      otherLayerFilamentSequences: parseOtherLayerFilamentSequences(
        meta.get('other_layers_print_sequence'),
        meta.get('other_layers_print_sequence_nums')
      ),
      spiralMode: parsePlateBoolean(meta.get('spiral_mode')),
      locked: parsePlateBoolean(meta.get('locked')) === true
    })
  }
  return out.sort((left, right) => left.index - right.index)
}

/**
 * A plate's boolean metadata, in EITHER spelling.
 *
 * BambuStudio writes both as `true`/`false`: `std::boolalpha` is inserted at the `locked` line
 * (`bbs_3mf.cpp:8334`), it is a STICKY stream flag, `noboolalpha` appears nowhere in the file, and
 * its reader extracts with boolalpha too (`:4621`, `:4652`), so its own files round-trip. We write
 * the same spelling. `1`/`0` is accepted defensively rather than because Studio emits it: these are
 * plain XML attributes that a script or a hand edit can easily leave in the other form, and reading
 * one as "absent" would silently downgrade a plate to inheriting.
 *
 * Null for absent or unrecognised, which every caller must read as "inherits the global" rather
 * than as false.
 */
function parsePlateBoolean(value: string | undefined): boolean | null {
  const normalized = value?.trim().toLowerCase()
  if (normalized === 'true' || normalized === '1') return true
  if (normalized === 'false' || normalized === '0') return false
  return null
}

/** A plate's own `print_sequence`, or null when absent or not one of the engine's two enum names. */
function parsePlatePrintSequence(value: string | undefined): 'by layer' | 'by object' | null {
  const normalized = value?.trim().toLowerCase()
  return normalized === 'by layer' || normalized === 'by object' ? normalized : null
}

/**
 * Map each `<object id="N">` in `model_settings.config` to its display name (the object's own
 * `name` metadata, which precedes any `<part>` names in the block).
 */
function parseModelSettingsObjectNames(xml: string): Map<number, string> {
  const names = new Map<number, string>()
  for (const block of xml.match(/<object\b[^>]*>[\s\S]*?<\/object>/g) ?? []) {
    const objectId = Number.parseInt(parseAttrs(block.match(/^<object\b([^>]*)>/)?.[1] ?? '').id ?? '', 10)
    if (!Number.isInteger(objectId) || objectId <= 0) continue
    const name = readModelSettingsMetadataString(block, 'name')
    if (name) names.set(objectId, name)
  }
  return names
}

/**
 * Per-object PROCESS overrides by object id, for surfaces that never load the scene.
 *
 * The prepare-print dialog works off this index, so without it that dialog seeded an EMPTY
 * override map: the object's baked settings were invisible there, and -- worse -- editing one
 * setting sent a map saying the object had only that one, which the slice-time transform takes as
 * authoritative and so dropped the rest from the slice.
 */
function parseModelSettingsObjectProcessOverrides(xml: string): Map<number, Record<string, string>> {
  const overridesById = new Map<number, Record<string, string>>()
  for (const block of xml.match(/<object\b[^>]*>[\s\S]*?<\/object>/g) ?? []) {
    const objectId = Number.parseInt(parseAttrs(block.match(/^<object\b([^>]*)>/)?.[1] ?? '').id ?? '', 10)
    if (!Number.isInteger(objectId) || objectId <= 0) continue
    const overrides = readObjectProcessOverridesFromHead(objectHeadOf(block))
    if (Object.keys(overrides).length > 0) overridesById.set(objectId, overrides)
  }
  return overridesById
}

function parseModelSettingsObjectFilamentIds(
  xml: string,
  projectSupportConfig: ModelSettingsSupportConfig
): Map<number, number[]> {
  const objectExtrudersById = new Map<number, number[]>()
  const objectBlocks = xml.match(/<object\b[^>]*>[\s\S]*?<\/object>/g) ?? []
  for (const block of objectBlocks) {
    const attrs = parseAttrs(block.match(/^<object\b([^>]*)>/)?.[1] ?? '')
    const objectId = Number.parseInt(attrs.id ?? '', 10)
    if (!Number.isInteger(objectId) || objectId <= 0) continue
    const extruderIds = new Set<number>()
    for (const match of block.matchAll(/<metadata\s+key="extruder"\s+value="(\d+)"\s*\/>/g)) {
      const extruderId = Number.parseInt(match[1] ?? '', 10)
      if (Number.isInteger(extruderId) && extruderId > 0) extruderIds.add(extruderId)
    }

    // Support filaments are a global process setting, not per-object geometry. Inferring them
    // from the project-wide `enable_support` default would attribute the support material to
    // EVERY object: flooding every plate's "used filaments" with it even when a plate's
    // geometry never triggers support. So we only attribute support filaments to an object that
    // carries its OWN `enable_support` opt-in. (Once a project is sliced, slice_info.config gives
    // the authoritative per-plate filament list and supersedes this estimate entirely.)
    const enableSupport = readModelSettingsMetadataInt(block, 'enable_support')
    if (enableSupport != null && enableSupport > 0) {
      const supportFilamentId = readModelSettingsMetadataInt(block, 'support_filament')
      const supportInterfaceFilamentId = readModelSettingsMetadataInt(block, 'support_interface_filament')
      const supportFilamentIds = [
        supportFilamentId ?? projectSupportConfig.supportFilamentId,
        supportInterfaceFilamentId ?? projectSupportConfig.supportInterfaceFilamentId
      ]
      for (const filamentId of supportFilamentIds) {
        if (filamentId != null && filamentId > 0) extruderIds.add(filamentId)
      }
    }

    if (extruderIds.size > 0) objectExtrudersById.set(objectId, [...extruderIds].sort((left, right) => left - right))
  }
  return objectExtrudersById
}

/**
 * Materials the whole project prints its walls or infill with, which BambuStudio allows since 2.9.1.
 * A number past the material list means none, as it does there.
 */
function parseProjectFeatureFilamentIds(projectSettingsJson: string | null, filamentCount: number): number[] {
  if (!projectSettingsJson) return []
  try {
    const record = withoutIgnoredFeatureMaterials((JSON.parse(projectSettingsJson) ?? {}) as Record<string, unknown>)
    const ids = FEATURE_MATERIAL_KEYS
      .map((key) => positiveConfigIntValue(record[key]))
      .filter((id): id is number => id != null && id <= filamentCount)
    return [...new Set(ids)].sort((left, right) => left - right)
  } catch {
    return []
  }
}

function parseProjectSupportConfig(projectSettingsJson: string | null): ModelSettingsSupportConfig {
  const empty: ModelSettingsSupportConfig = {
    supportFilamentId: null,
    supportInterfaceFilamentId: null
  }
  if (!projectSettingsJson) return empty

  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return empty
  }
  if (!parsed || typeof parsed !== 'object') return empty

  const record = parsed as Record<string, unknown>
  return {
    supportFilamentId: positiveConfigIntValue(record.support_filament),
    supportInterfaceFilamentId: positiveConfigIntValue(record.support_interface_filament)
  }
}

/**
 * The project's support state for the per-plate filament estimate: whether support is enabled
 * project-wide (`enable_support`) and which filaments are dedicated support materials
 * (`filament_is_support`, a parallel `'0'`/`'1'` array of 1-based filament ids). Only dedicated
 * support materials are surfaced across plates: the support-base color is a regular print colour
 * and is left to the geometry to claim.
 */
function parseProjectDedicatedSupport(projectSettingsJson: string | null): { enabled: boolean; filamentIds: number[] } {
  const none = { enabled: false, filamentIds: [] as number[] }
  if (!projectSettingsJson) return none

  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return none
  }
  if (!parsed || typeof parsed !== 'object') return none

  const record = parsed as Record<string, unknown>
  const enabled = (configIntValue(record.enable_support) ?? 0) > 0
  const filamentIds = stringArray(record.filament_is_support)
    .map((flag, index) => (flag === '1' ? index + 1 : null))
    .filter((id): id is number => id != null)
  return { enabled, filamentIds }
}

/** Read an integer `<metadata key="..." value="..."/>` from a model-settings block. Exported for the scene reader. */
export function readModelSettingsMetadataInt(block: string, key: string): number | null {
  const match = new RegExp(`<metadata\\s+key="${key}"\\s+value="([^"]*)"\\s*\\/>`).exec(block)
  return match ? parseIntegerValue(match[1] ?? null) : null
}

/** Read a string `<metadata key="..." value="..."/>` from a model-settings block. Exported for the scene reader. */
export function readModelSettingsMetadataString(block: string, key: string): string | null {
  const match = new RegExp(`<metadata\\s+key="${key}"\\s+value="([^"]*)"\\s*\\/>`).exec(block)
  return match ? decodeXmlAttributeValue(match[1] ?? '').trim() || null : null
}

function positiveConfigIntValue(value: unknown): number | null {
  const parsed = configIntValue(value)
  return parsed != null && parsed > 0 ? parsed : null
}

function configIntValue(value: unknown): number | null {
  const raw = Array.isArray(value) ? value[0] : value
  return parseIntegerValue(raw)
}

export function parseIntegerValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value !== 'string') return null
  const parsed = Number.parseInt(value.trim(), 10)
  return Number.isInteger(parsed) ? parsed : null
}

export function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => (typeof entry === 'string' ? entry : ''))
}

function numberAt(values: string[], index: number): number | null {
  if (!Number.isInteger(index) || index < 0 || index >= values.length) return null
  const parsed = Number(values[index])
  return Number.isFinite(parsed) ? parsed : null
}

/** Parse an XML attribute string into a record. Exported for the scene reader. */
/** Archive entry BambuStudio uses for layer-based custom gcode (filament changes etc.). */
export const CUSTOM_GCODE_PER_LAYER_ENTRY = 'Metadata/custom_gcode_per_layer.xml'

/**
 * Archive entry holding the slicer's per-plate filament grouping, written only by a slice.
 *
 * Shape: `{ "plate_1": { "sequence": [...], "nozzle_sequence": [...], "optimal_assignment": [...] } }`.
 */
export const FILAMENT_SEQUENCE_ENTRY = 'Metadata/filament_sequence.json'

/**
 * One plate's `optimal_assignment`: the slicer's group id per filament, positionally.
 *
 * Returns null for anything that is not a usable array of integers, including a plate the file
 * does not mention. Null and an empty array are different downstream ("not sliced for a switch"
 * versus "sliced, and the grouping is empty"), so this must not default to `[]`.
 */
function parseOptimalAssignment(json: string | null, plateIndex: number): number[] | null {
  if (!json) return null
  try {
    const parsed: unknown = JSON.parse(json)
    if (!parsed || typeof parsed !== 'object') return null
    const plate = (parsed as Record<string, unknown>)[`plate_${plateIndex}`]
    if (!plate || typeof plate !== 'object') return null
    const assignment = (plate as Record<string, unknown>).optimal_assignment
    if (!Array.isArray(assignment)) return null
    const groups = assignment.filter((value): value is number => Number.isInteger(value))
    // A partial parse would silently shift every later filament's group by one, so an array that
    // is not entirely integers is treated as unreadable rather than salvaged.
    return groups.length === assignment.length ? groups : null
  } catch {
    return null
  }
}

/**
 * Iterate one plate's `<layer .../>` attribute sets from `custom_gcode_per_layer.xml`,
 * in stored order. Shared by the ToolChange and PausePrint parsers below.
 */
function* iterateCustomGcodePlateLayers(text: string | null, plateIndex: number): Generator<Record<string, string>> {
  if (!text) return
  for (const plateMatch of text.matchAll(/<plate>([\s\S]*?)<\/plate>/g)) {
    const block = plateMatch[1] ?? ''
    const id = Number.parseInt(parseAttrs(/<plate_info\b([^>]*)\/>/.exec(block)?.[1] ?? '').id ?? '', 10)
    if (id !== plateIndex) continue
    for (const layerMatch of block.matchAll(/<layer\b([^>]*)\/>/g)) {
      yield parseAttrs(layerMatch[1] ?? '')
    }
  }
}

/**
 * Parse one plate's ToolChange entries (type="2") from `custom_gcode_per_layer.xml`:
 * `{ z, filamentId, color }` per change, ordered as stored. Other entry types are
 * intentionally skipped: pauses have their own parser below.
 */
export function parseCustomGcodeToolChanges(
  text: string | null,
  plateIndex: number
): Array<{ z: number; filamentId: number; color: string | null }> {
  const out: Array<{ z: number; filamentId: number; color: string | null }> = []
  for (const attrs of iterateCustomGcodePlateLayers(text, plateIndex)) {
    if (attrs.type !== '2') continue
    const z = Number.parseFloat(attrs.top_z ?? '')
    const filamentId = Number.parseInt(attrs.extruder ?? '', 10)
    if (!Number.isFinite(z) || !Number.isInteger(filamentId) || filamentId <= 0) continue
    out.push({ z, filamentId, color: attrs.color?.trim() || null })
  }
  return out
}

/**
 * Parse one plate's PausePrint entries (type="1") from `custom_gcode_per_layer.xml`:
 * `{ z }` per pause (the paused layer's top_z), ordered as stored.
 */
export function parseCustomGcodePauses(text: string | null, plateIndex: number): Array<{ z: number }> {
  const out: Array<{ z: number }> = []
  for (const attrs of iterateCustomGcodePlateLayers(text, plateIndex)) {
    if (attrs.type !== '1') continue
    const z = Number.parseFloat(attrs.top_z ?? '')
    if (!Number.isFinite(z) || z <= 0) continue
    out.push({ z })
  }
  return out
}

export function parseAttrs(input: string): Record<string, string> {
  const out: Record<string, string> = {}
  // The lookbehind pins each attempt to the start of a name run, keeping the
  // scan linear on malformed input instead of retrying inside long name runs.
  for (const match of input.matchAll(/(?<![\w:-])([\w:-]+)="([^"]*)"/g)) {
    const key = match[1]
    const value = match[2]
    if (key != null && value != null) out[key] = decodeXmlAttributeValue(value)
  }
  return out
}

function numOrNull(value: string | undefined): number | null {
  if (value == null) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * Clean up a filament preset name: strip any trailing `@BBL ...` machine
 * qualifier that Bambu Studio appends internally.
 */
function cleanFilamentName(value: string | undefined): string | null {
  if (!value) return null
  // No leading `\s*`: the qualifier match runs to end-of-string, so the final
  // trim removes the same whitespace without the quadratic backtracking.
  const trimmed = value.trim()
    .replace(/@BBL\b.*$/i, '')
    .trim()
  return trimmed || null
}

function normalizePlateType(value: string | null | undefined): string | null {
  if (!value) return null
  const normalized = value.trim().replace(/\s+/g, ' ')
  return normalized || null
}

function normalizeNozzleDiameter(value: string | null | undefined): string | null {
  if (!value) return null
  const numeric = Number.parseFloat(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return null
  return numeric.toString()
}

/** Normalize a colour string to `#RRGGBB` (or null when not a hex colour). Exported for the scene reader. */
export function normalizeColor(value: string | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (/^#?[0-9a-f]{6}([0-9a-f]{2})?$/i.test(trimmed)) {
    const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
    return `#${hex.slice(0, 6).toUpperCase()}`
  }
  return null
}
