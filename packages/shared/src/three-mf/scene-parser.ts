/**
 * 3MF (Bambu flavor) scene parser: the pure entry-strings→plated-scene core.
 *
 * Sibling of `index-parser.ts` and split for the same reason: the parse is pure string/JSON/regex
 * work, so it belongs next to the index parser where every consumer can reach it, while each app
 * keeps its own ZIP I/O and caching. Consumers today:
 *  - `apps/api/src/lib/three-mf-reader.ts` (`readSceneManifest`): Node ZIP I/O + an LRU cache.
 *  - `apps/web` public 3MF editor: unzips in the browser so the file never leaves the machine.
 *
 * Where the index parser answers "what plates and filaments does this project have", this answers
 * "where does every object sit on plate N": the flattened render list (`parts`), the editable
 * per-object grouping (`instances`), the bed and its unprintable zones, and the prime tower.
 *
 * Deliberately Node-free: no `node:` imports, no Buffer, no DOM. Feed it the five already-unzipped
 * entries listed on {@link ThreeMfSceneEntries}.
 *
 * Coordinates: `parts[].transform` and `instances[].transform` are PLATE-LOCAL: the 3MF's
 * build-item transform with the plate-grid origin removed, so a viewer/editor manipulates objects
 * relative to the plate centre. The arrangement writer (`three-mf-scene-builder.ts`) re-adds that
 * origin at save/slice time; the two must stay inverses of each other.
 */
import { purgeLayerHeight } from './nozzle-sizes.js'
import { isProcessSettingKey } from '../process-settings.js'
import { objectHeadOf, readObjectProcessOverridesFromHead } from './object-overrides.js'
import {
  isNonRenderableThreeMfPartSubtype,
  threeMfPartSubtypeCarriesFilament
} from '../three-mf-part-subtype.js'
import { parseTextInfo, type TextInfo } from './text-info.js'
import { readMeshSource, type MeshSource } from './mesh-source.js'
import { escapeRegExp } from './xml-write.js'
import {
  BAMBU_SHAPE_ELEMENT,
  LEGACY_SHAPE_ELEMENT,
  PRINTSTREAM_SVG_ELEMENT,
  parseBambuStudioShape,
  parseSvgPartRecord,
  svgPartRecordFromBambuShape,
  canWriteBambuStudioShape,
  type BambuStudioShape,
  type SvgPartRecord
} from './svg-shape.js'
import type { PrinterModel } from '../printer.js'
import { parseBrimEarPoints } from './brim-ear-points.js'
import { parseLayerConfigRanges, type ThreeMfHeightRange } from './layer-config-ranges.js'
import { parseLayerHeightProfiles } from './layer-height-profile.js'
import { parseCutInformation, type ParsedCutObject } from './cut-information.js'
import {
  collectNormalizedModels,
  decodeXmlAttributeValue,
  extractPlateType,
  firstFiniteNumber,
  firstStringValue,
  normalizePrinterModelName,
  nullableNumberArray,
  parseAttrs,
  parseCustomGcodePauses,
  parseCustomGcodeToolChanges,
  parseProjectFilaments,
  readModelSettingsMetadataInt,
  readModelSettingsMetadataString,
  stringArray
} from './index-parser.js'

/**
 * The already-unzipped 3MF entries the scene parse needs. Only `rootModelXml` and
 * `modelSettingsXml` are required: the rest degrade to sensible defaults (generic bed, no brim
 * ears, no layer G-code), which is what lets a vanilla CAD-exported 3MF still render.
 */
// Built ONCE: the `<part>` walk below runs per volume in a parse that already profiles in seconds on
// a large project, and `new RegExp` inside it recompiles the same pattern for every volume in the
// file. Neither pattern is stateful (no `g` flag), so one instance is safely shared.
const PRINTSTREAM_SVG_RE = new RegExp(`<${PRINTSTREAM_SVG_ELEMENT}\\b[^>]*/>`)
const BAMBU_SHAPE_RE = new RegExp(
  `<(?:${BAMBU_SHAPE_ELEMENT}|${escapeRegExp(LEGACY_SHAPE_ELEMENT)})\\b[^>]*/>`
)

export interface ThreeMfSceneEntries {
  /** `3D/3dmodel.model`: object components, build items, and their transforms. */
  rootModelXml: string
  /** `Metadata/model_settings.config`: plates, instances, per-object/part metadata. */
  modelSettingsXml: string
  /** `Metadata/project_settings.config`: filament palette, bed, prime tower. */
  projectSettingsJson?: string | null
  /** `Metadata/brim_ear_points.txt`: manual brim ears. */
  brimEarPointsText?: string | null
  /**
   * `Metadata/cut_information.xml`, so a cut REOPENS as a cut.
   *
   * Without it the editor knows which volumes are connectors only for the session that made them:
   * a saved project comes back with its halves as ordinary objects and its connectors as ordinary
   * solids, which is exactly the trap the text tool fell into -- a record written correctly and
   * read by nobody, whose only symptom is a feature that works until you reopen the file.
   */
  cutInformationXml?: string | null
  /** `Metadata/layer_config_ranges.xml`: per-object height range modifiers. */
  layerConfigRangesXml?: string | null
  /** `Metadata/layer_heights_profile.txt`: per-object variable layer height. */
  layerHeightsProfileText?: string | null
  /** `Metadata/custom_gcode_per_layer.xml`: layer filament changes and pauses. */
  customGcodeText?: string | null
}

export interface ThreeMfSceneBed {
  minX: number
  maxX: number
  minY: number
  maxY: number
  plateType: string | null
  /**
   * The printer this bed was placed for (slice-dialog target, else the file's own model); null
   * for the generic fallback bed. Surfaced to viewers so they can fetch its 3D plate mesh.
   */
  printerModel: PrinterModel | null
  /** Unprintable zones (bed coords), as closed polygons, from `bed_exclude_area`. */
  excludeAreas: ThreeMfExcludeZone[]
  /**
   * Usable Z, in mm: the machine's `printable_height`. NULL when nothing states it, which callers
   * must treat as "unknown" rather than as unlimited -- a height-aware check that silently passes
   * on a missing value is the failure it exists to prevent.
   */
  maxZ: number | null
}

/** An unprintable / single-nozzle zone with an optional Bambu-style label. */
export interface ThreeMfExcludeZone {
  polygon: Array<{ x: number; y: number }>
  label: string | null
}

export interface ThreeMfScenePart {
  entryPath: string
  objectId: number
  transform: number[]
  name: string | null
  sourceFile: string | null
  filamentId: number | null
  filamentName: string | null
  color: string | null
  /** Raw part subtype (support_blocker/support_enforcer/modifier_part/...) or null for a normal part. */
  subtype: string | null
  /** Which file the mesh came from, for a geometry import of this project. */
  meshSource?: MeshSource
}

export interface ThreeMfSceneInstancePart {
  entryPath: string
  componentObjectId: number
  transform: number[]
  subtype: string | null
  /** Per-part PROCESS overrides saved in the 3MF, so the editor can re-seed its per-part gear. */
  processOverrides?: Record<string, string>
  /** What a TEXT part was typed from, so the editor reopens it editable instead of as geometry. */
  textInfo?: TextInfo
  /** What an SVG part was extruded from, so the editor reopens it editable instead of as geometry. */
  svgPart?: SvgPartRecord
  /** BambuStudio's own record of the same artwork, for a part that has to be written anew. */
  bambuShape?: BambuStudioShape
  /** Which file the mesh came from, to line a revised one up with it. */
  meshSource?: MeshSource
  /**
   * True when `cut_information.xml` names this volume as a cut connector.
   *
   * BambuStudio excludes these from an object's volume rows entirely and shows one "Cut connectors"
   * row instead (`can_add_volumes_to_object`), so a half with a body and one peg reads as a single
   * row rather than as a multi-part object.
   */
  cutConnector?: boolean
}

export interface ThreeMfSceneInstance {
  objectId: number
  instanceId: number
  name: string | null
  /** Plate-local placement (12-element), with the plate-grid origin removed. */
  transform: number[]
  filamentId: number | null
  filamentName: string | null
  color: string | null
  /** BambuStudio "Printable" flag from the build `<item printable>`; omitted when printable. */
  printable?: boolean
  /** Manual brim ears (object-local mm + radius), parsed from brim_ear_points.txt. */
  brimEars?: Array<{ x: number; y: number; z: number; radius: number }>
  /**
   * The cut group this object belongs to, from `cut_information.xml`, or absent when it is not part
   * of a cut. Two objects sharing a value are the two halves of one cut.
   */
  cutId?: number
  /**
   * Height range modifiers (object-space Z bands + their setting overrides), parsed from
   * layer_config_ranges.xml. Object-level, so every instance of the object reports the same set.
   */
  heightRanges?: ThreeMfHeightRange[]
  /**
   * Variable layer height profile (alternating z/height, object space), from
   * layer_heights_profile.txt. OVERRIDES `heightRanges`' layer heights at slice time.
   */
  layerHeightProfile?: number[]
  /** Per-object PROCESS overrides (object-level model_settings metadata), keyed by setting key. */
  processOverrides?: Record<string, string>
  parts: ThreeMfSceneInstancePart[]
}

/**
 * Inputs to BambuStudio's prepare-mode wipe-tower footprint estimate. The rendered
 * footprint is derived from these plus the plate's filament count and tallest object
 * (known only once the scene is built), so the actual size is computed on the client.
 */
export interface ThreeMfPrimeTowerSizing {
  wipeVolume: number
  layerHeight: number
  infillGap: number
  ribWall: boolean
  ribWidth: number
  extraRibLength: number
  brimWidth?: number
  extruderCount: number
  needWipeTower: boolean
  /**
   * Vase mode. BambuStudio suppresses the prime tower entirely in spiral mode unless a forcing
   * condition (wrapping detection / smooth timelapse) applies: see `Print::has_wipe_tower`, whose
   * final term is `!spiral_mode && filament_diameter.size() > 1`.
   */
  spiralMode: boolean
  /** Material one hotend or extruder change pushes out, in mm3. */
  changeVolume?: number
  /** Whether every material has a hotend of its own, so each change purges (H3C, P3C). */
  changesHotends?: boolean
  hasWrappingDetection?: boolean
  hasSmoothTimelapse?: boolean
}

/** Prime/wipe tower footprint (plate-local bed coords) when the plate prints one. */
export interface ThreeMfPrimeTower {
  x: number
  y: number
  width: number
  sizing: ThreeMfPrimeTowerSizing
}

export interface ThreeMfScene {
  plateIndex: number
  plateName: string | null
  bed: ThreeMfSceneBed
  parts: ThreeMfScenePart[]
  /** Per-instance grouping with editable plate-local placements (consumed by the 3D editor). */
  instances: ThreeMfSceneInstance[]
  /** Prime tower for this plate, or null when prime tower is disabled. */
  primeTower: ThreeMfPrimeTower | null
  /** Layer-based filament changes for this plate (custom_gcode_per_layer ToolChanges). */
  filamentChanges?: Array<{ z: number; filamentId: number; color: string | null }>
  /** Layer pauses for this plate (custom_gcode_per_layer PausePrint entries). */
  pauses?: Array<{ z: number }>
  /** Project filament palette (1-based ids), for rendering colour paint in previews. */
  projectFilaments?: Array<{ id: number; color: string | null }>
  /**
   * The machine's per-extruder layer-height band, mm, from `project_settings.config`. Null when the
   * project does not state one, which callers must treat as "use BambuStudio's default rule"
   * (0.07 min, 0.75 x nozzle max) rather than as unlimited: authoring a layer OUTSIDE the real band
   * makes the engine discard an entire layer-height profile rather than clamp it
   * (`PrintObject.cpp:3327-3338`).
   */
  layerHeightLimits: { min: number; max: number } | null
}

interface ThreeMfSceneBedPlacement {
  bed: ThreeMfSceneBed
  centerX: number
  centerY: number
  width: number
  depth: number
}

export interface ThreeMfRootComponent {
  entryPath: string
  objectId: number
  transform: number[]
}

interface ThreeMfModelSettingsPlateInstance {
  objectId: number
  instanceId: number
}

interface ThreeMfModelSettingsPartMetadata {
  id: number
  name: string | null
  sourceFile: string | null
  extruderId: number | null
  subtype: string | null
  /** Per-part PROCESS overrides (part-level `<metadata>` minus structural keys), for re-hydration. */
  processOverrides?: Record<string, string>
  /** What a TEXT part was typed from, so the editor can reopen it for editing rather than rebuild. */
  textInfo?: TextInfo
  /** What an SVG part was extruded from, so the editor can reopen it rather than rebuild. */
  svgPart?: SvgPartRecord
  /** BambuStudio's own record of the same artwork. */
  bambuShape?: BambuStudioShape
  /** Which file the mesh came from, to line a revised one up with it. */
  meshSource?: MeshSource
}

interface ThreeMfModelSettingsPlateScene {
  index: number
  name: string | null
  instances: ThreeMfModelSettingsPlateInstance[]
  filamentMaps: number[]
}

const IDENTITY_THREE_MF_TRANSFORM = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] as const
export const LOGICAL_PART_PLATE_GAP = 1 / 5
const RAW_SCENE_BED_DIMENSIONS_BY_PRINTER_MODEL: Partial<Record<PrinterModel, { width: number; depth: number; height: number }>> = {
  // `height` is each model's `printable_height`, resolved through BambuStudio's profile
  // inheritance (most models never state it themselves and take 250 from `fdm_machine_common`;
  // the H2 family takes 325 from `fdm_bbl_3dp_002_common`). It is the Z half of the print volume,
  // and without it a "does this fit the printer?" question can only be answered about the bed.
  X1: { width: 256, depth: 256, height: 250 },
  X1C: { width: 256, depth: 256, height: 250 },
  X1E: { width: 256, depth: 256, height: 250 },
  P1S: { width: 256, depth: 256, height: 250 },
  P2S: { width: 256, depth: 256, height: 256 },
  P1P: { width: 256, depth: 256, height: 250 },
  A1: { width: 256, depth: 256, height: 256 },
  A1mini: { width: 180, depth: 180, height: 180 },
  A2L: { width: 330, depth: 320, height: 325 },
  // Bed sizes from BambuStudio's per-model `printable_area`. The dual-nozzle models also
  // have per-extruder reach below: the bed width MUST match the extruder union or a
  // phantom unreachable strip appears past the last nozzle-only zone.
  X2D: { width: 256, depth: 256, height: 261 },
  H2D: { width: 350, depth: 320, height: 325 },
  H2DPRO: { width: 350, depth: 320, height: 325 },
  H2C: { width: 330, depth: 320, height: 325 },
  H2S: { width: 340, depth: 320, height: 340 },
  H3C: { width: 330, depth: 320, height: 325 },
  P3C: { width: 256, depth: 256, height: 260 }
}

/**
 * Per-model unprintable zone (bed coords), used when the 3MF references a machine
 * profile instead of embedding `bed_exclude_area`. Values mirror BambuStudio's
 * machine profiles: the X1/P1 series have an 18x28 mm exclusion in the front-left
 * corner. Other models have no static exclusion (dual-nozzle edges are dynamic).
 */
const BBL_FRONT_LEFT_EXCLUDE_AREA: ReadonlyArray<{ x: number; y: number }> = [
  { x: 0, y: 0 }, { x: 18, y: 0 }, { x: 18, y: 28 }, { x: 0, y: 28 }
]
const BBL_FALLBACK_BED_EXCLUDE_AREA_BY_MODEL: Partial<Record<PrinterModel, ReadonlyArray<{ x: number; y: number }>>> = {
  X1: BBL_FRONT_LEFT_EXCLUDE_AREA,
  X1C: BBL_FRONT_LEFT_EXCLUDE_AREA,
  X1E: BBL_FRONT_LEFT_EXCLUDE_AREA,
  P1S: BBL_FRONT_LEFT_EXCLUDE_AREA,
  P1P: BBL_FRONT_LEFT_EXCLUDE_AREA
}

/**
 * Per-extruder reachable areas (bed coords) for dual-nozzle Bambu machines, used to
 * derive the "Left/Right nozzle only" zones when the 3MF references the machine
 * profile instead of embedding `extruder_printable_area`. Index 0 = left nozzle,
 * index 1 = right nozzle. Mirrors BambuStudio's machine profiles.
 */
const BBL_FALLBACK_EXTRUDER_PRINTABLE_AREA_BY_MODEL: Partial<Record<PrinterModel, ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>>> = {
  H2D: [
    [{ x: 0, y: 0 }, { x: 325, y: 0 }, { x: 325, y: 320 }, { x: 0, y: 320 }],
    [{ x: 25, y: 0 }, { x: 350, y: 0 }, { x: 350, y: 320 }, { x: 25, y: 320 }]
  ],
  H2DPRO: [
    [{ x: 0, y: 0 }, { x: 325, y: 0 }, { x: 325, y: 320 }, { x: 0, y: 320 }],
    [{ x: 25, y: 0 }, { x: 350, y: 0 }, { x: 350, y: 320 }, { x: 25, y: 320 }]
  ],
  // H2C reaches x=325 on the first nozzle and x=330 on the second (narrower than
  // H2D's 350), per BambuStudio's "Bambu Lab H2C 0.4 nozzle" machine profile.
  H2C: [
    [{ x: 0, y: 0 }, { x: 325, y: 0 }, { x: 325, y: 320 }, { x: 0, y: 320 }],
    [{ x: 25, y: 0 }, { x: 330, y: 0 }, { x: 330, y: 320 }, { x: 25, y: 320 }]
  ],
  X2D: [
    [{ x: 0, y: 0 }, { x: 256, y: 0 }, { x: 256, y: 256 }, { x: 0, y: 256 }],
    [{ x: 20.5, y: 0 }, { x: 256, y: 0 }, { x: 256, y: 256 }, { x: 20.5, y: 256 }]
  ]
}

/**
 * The labels of the dual-nozzle "nozzle only" zones, as Bambu's machine profiles name them. They
 * are data, not display text: code matches on these raw values, and a client shows its own
 * catalog label for each known value (the web's `excludeZoneDisplayLabel`).
 */
export const LEFT_NOZZLE_ONLY_ZONE_LABEL = 'Left nozzle only area'
export const RIGHT_NOZZLE_ONLY_ZONE_LABEL = 'Right nozzle only area'

const NOZZLE_ONLY_ZONE_LABELS = [LEFT_NOZZLE_ONLY_ZONE_LABEL, RIGHT_NOZZLE_ONLY_ZONE_LABEL]


/**
 * Build the plated scene for `plateIndex`, falling back to the project's first plate when that
 * index is absent.
 *
 * @param overrideModel Render the scene against this printer's bed instead of the project's own
 *   (the slice dialog's target). Null/undefined keeps the project's model.
 * @throws when the 3MF carries no plated scene metadata at all, there is no meaningful empty
 *   scene to return, and callers surface this as "this file cannot be opened in the editor".
 */
export function buildSceneManifest(
  entries: ThreeMfSceneEntries,
  plateIndex: number,
  overrideModel?: PrinterModel | null
): ThreeMfScene {
  const { rootModelXml, modelSettingsXml } = entries
  const projectSettingsJson = entries.projectSettingsJson ?? null
  const brimEarPointsText = entries.brimEarPointsText ?? null
  const layerConfigRangesXml = entries.layerConfigRangesXml ?? null
  const layerHeightsProfileText = entries.layerHeightsProfileText ?? null
  const customGcodeText = entries.customGcodeText ?? null
  const cutInformationXml = entries.cutInformationXml ?? null

  const rootComponentsByObjectId = parseRootModelComponents(rootModelXml)
  const brimEarsByObjectId = parseBrimEarPoints(brimEarPointsText, rootModelXml)
  const heightRangesByObjectId = parseLayerConfigRanges(layerConfigRangesXml, rootModelXml)
  const layerProfilesByObjectId = parseLayerHeightProfiles(layerHeightsProfileText, rootModelXml)
  // Keyed by BUILD ORDINAL, like every other ordinal sidecar, so it is resolved through the same
  // order the writers use rather than through 3MF object ids.
  const cutInfoByOrdinal = parseCutInformation(cutInformationXml)
  const cutInfoByObjectId = new Map<number, ParsedCutObject>()
  parseRootModelObjectIdOrder(rootModelXml).forEach((objectId, index) => {
    const entry = cutInfoByOrdinal.get(index + 1)
    if (entry && !cutInfoByObjectId.has(objectId)) cutInfoByObjectId.set(objectId, entry)
  })
  const rootBuildTransformsByObjectId = parseRootBuildItemTransforms(rootModelXml)
  const rootBuildPrintableByObjectId = parseRootBuildItemPrintable(rootModelXml)
  const modelSettingsScene = parseModelSettingsScene(modelSettingsXml)
  const plate = modelSettingsScene.plates.find((entry) => entry.index === plateIndex) ?? modelSettingsScene.plates[0] ?? null
  if (!plate) throw new Error('This 3MF does not include any plated scene metadata.')

  const projectFilaments = projectSettingsJson ? parseProjectFilaments(projectSettingsJson) : []
  const projectFilamentsById = new Map(projectFilaments.map((filament) => [filament.id, filament]))
  const plateType = extractPlateType(projectSettingsJson)
  const sourceBed = extractSceneBed(projectSettingsJson, plateType)
  const displayedBed = overrideModel
    ? extractSceneBed(projectSettingsJson, plateType, overrideModel)
    : sourceBed
  const plateInstances = resolvePlateInstances(modelSettingsScene.plates, plate.index)
  // Build-item offsets belong to the SOURCE project's multi-plate grid. Decoding them with an
  // override printer's bed stride increasingly misplaces later plates (plate 2 by one X stride,
  // then later rows by Y strides). Remove the source origin first, then translate the resulting
  // plate-local placement by the bed-centre delta so centred arrangements stay centred.
  const plateOrigin = resolveProjectPlateOrigin(
    plateInstances,
    rootBuildTransformsByObjectId,
    sourceBed.bed,
    sourceBed.width,
    sourceBed.depth
  )
  const bedShift = {
    x: (displayedBed.bed.minX + displayedBed.bed.maxX - sourceBed.bed.minX - sourceBed.bed.maxX) / 2,
    y: (displayedBed.bed.minY + displayedBed.bed.maxY - sourceBed.bed.minY - sourceBed.bed.maxY) / 2
  }

  const parts: ThreeMfScenePart[] = []
  const instances: ThreeMfSceneInstance[] = []
  for (const platedInstance of plateInstances) {
    const components = rootComponentsByObjectId.get(platedInstance.objectId) ?? []
    const buildTransforms = rootBuildTransformsByObjectId.get(platedInstance.objectId) ?? []
    const buildTransform = buildTransforms[platedInstance.instanceId] ?? buildTransforms[0] ?? IDENTITY_THREE_MF_TRANSFORM
    const buildPrintable = rootBuildPrintableByObjectId.get(platedInstance.objectId) ?? []
    const printable = buildPrintable[platedInstance.instanceId] ?? buildPrintable[0] ?? true
    const partMetadata = modelSettingsScene.partsByObjectId.get(platedInstance.objectId) ?? new Map<number, ThreeMfModelSettingsPartMetadata>()

    // Plate-local placement: the build-item transform with the plate-grid origin removed, so the
    // editor manipulates objects relative to the plate centre. The inverse (re-adding the origin)
    // is applied by the arrangement writer at slice time.
    const placement = [...buildTransform]
    placement[9] = (placement[9] ?? 0) - plateOrigin.x + bedShift.x
    placement[10] = (placement[10] ?? 0) - plateOrigin.y + bedShift.y

    const instanceParts: ThreeMfSceneInstancePart[] = []
    // Connector volumes are named by ORDINAL among this object's components, which is the position
    // in this very loop -- so it is counted here rather than looked up afterwards.
    const cutConnectorVolumeIds = cutInfoByObjectId.get(platedInstance.objectId)?.connectorVolumeIds
    let volumeOrdinal = -1
    let instanceName: string | null = null
    // Filament of each printed (non-helper) part, in part order; null = the part carries
    // no extruder metadata of its own (it inherits the object default).
    const printedPartFilamentIds: Array<number | null> = []
    for (const component of components) {
      volumeOrdinal++
      const metadata = partMetadata.get(component.objectId) ?? null
      const subtype = metadata?.subtype ?? null
      // Helper volumes are rendered (translucently) too, so keep them, but they never define
      // the instance's name/material. Only a modifier among them carries a filament of its own
      // (it can change the material printed inside its region); a support blocker/enforcer or
      // negative volume has none, and must not inherit one.
      const isHelper = isNonRenderableThreeMfPartSubtype(subtype)
      const filamentId = threeMfPartSubtypeCarriesFilament(subtype)
        ? mapSceneExtruderToFilamentId(metadata?.extruderId ?? null, plate.filamentMaps)
        : null
      const filament = filamentId != null ? projectFilamentsById.get(filamentId) ?? null : null
      const transform = composeThreeMfTransforms(buildTransform, component.transform)
      transform[9] = (transform[9] ?? 0) - plateOrigin.x + bedShift.x
      transform[10] = (transform[10] ?? 0) - plateOrigin.y + bedShift.y
      parts.push({
        entryPath: component.entryPath,
        objectId: component.objectId,
        transform,
        name: metadata?.name ?? null,
        sourceFile: metadata?.sourceFile ?? null,
        filamentId,
        filamentName: filament?.filamentName ?? null,
        color: filament?.color ?? null,
        subtype,
        ...(metadata?.meshSource ? { meshSource: metadata.meshSource } : {})
      })
      instanceParts.push({
        entryPath: component.entryPath,
        componentObjectId: component.objectId,
        transform: [...component.transform],
        subtype,
        ...(metadata?.processOverrides ? { processOverrides: metadata.processOverrides } : {}),
        ...(metadata?.textInfo ? { textInfo: metadata.textInfo } : {}),
        ...(metadata?.svgPart ? { svgPart: metadata.svgPart } : {}),
        ...(metadata?.bambuShape ? { bambuShape: metadata.bambuShape } : {}),
        ...(metadata?.meshSource ? { meshSource: metadata.meshSource } : {}),
        ...(cutConnectorVolumeIds?.has(volumeOrdinal) ? { cutConnector: true } : {})
      })
      if (isHelper) continue
      if (instanceName == null) instanceName = metadata?.name ?? null
      printedPartFilamentIds.push(filamentId)
    }
    // Instance-level filament: only when EVERY printed part carries the same explicit
    // filament (single-part objects, uniformly-assigned assemblies, and objects whose
    // parts all inherit an object-level extruder: part metadata inherits that above).
    // Picking the first non-null part here mislabeled partially-assigned objects: the
    // editor seeds an unassigned part's filament from the instance, so after reassigning
    // SOME parts and saving, a reload painted the untouched parts with the reassigned
    // sibling's filament, and the next save baked that onto every part.
    const firstPrintedFilamentId = printedPartFilamentIds[0] ?? null
    const instanceFilamentId = firstPrintedFilamentId != null
      && printedPartFilamentIds.every((id) => id === firstPrintedFilamentId)
      ? firstPrintedFilamentId
      : null
    const instanceFilament = instanceFilamentId != null ? projectFilamentsById.get(instanceFilamentId) ?? null : null

    if (instanceParts.length > 0) {
      // The instance's display name is the OBJECT's name (what a rename writes); fall back to the
      // first part's name only when the object carries none (some generic 3MFs).
      const objectName = modelSettingsScene.objectNamesById.get(platedInstance.objectId) ?? null
      const processOverrides = modelSettingsScene.objectProcessOverridesById.get(platedInstance.objectId)
      instances.push({
        objectId: platedInstance.objectId,
        instanceId: platedInstance.instanceId,
        name: objectName ?? instanceName,
        ...(processOverrides ? { processOverrides } : {}),
        transform: placement,
        filamentId: instanceFilamentId,
        filamentName: instanceFilament?.filamentName ?? null,
        color: instanceFilament?.color ?? null,
        // Only carry when skipped; omitted means printable (keeps the scene DTO lean).
        ...(printable ? {} : { printable: false }),
        ...(brimEarsByObjectId.has(platedInstance.objectId)
          ? { brimEars: brimEarsByObjectId.get(platedInstance.objectId)!.map((ear) => ({ ...ear })) }
          : {}),
        ...(cutInfoByObjectId.has(platedInstance.objectId)
          ? { cutId: cutInfoByObjectId.get(platedInstance.objectId)!.cutId }
          : {}),
        ...(heightRangesByObjectId.has(platedInstance.objectId)
          ? {
              heightRanges: heightRangesByObjectId.get(platedInstance.objectId)!
                .map((range) => ({ ...range, settings: { ...range.settings } }))
            }
          : {}),
        ...(layerProfilesByObjectId.has(platedInstance.objectId)
          ? { layerHeightProfile: [...layerProfilesByObjectId.get(platedInstance.objectId)!] }
          : {}),
        parts: instanceParts
      })
    }
  }

  const filamentChanges = parseCustomGcodeToolChanges(customGcodeText, plate.index)
  const pauses = parseCustomGcodePauses(customGcodeText, plate.index)
  const primeTower = parsePrimeTower(projectSettingsJson, plate.index, sourceBed.bed)
  const scene: ThreeMfScene = {
    plateIndex: plate.index,
    plateName: plate.name,
    bed: displayedBed.bed,
    parts,
    instances,
    primeTower: primeTower
      ? { ...primeTower, x: primeTower.x + bedShift.x, y: primeTower.y + bedShift.y }
      : null,
    ...(filamentChanges.length > 0 ? { filamentChanges } : {}),
    ...(pauses.length > 0 ? { pauses } : {}),
    ...(projectFilaments.length > 0
      ? { projectFilaments: projectFilaments.map((filament) => ({ id: filament.id, color: filament.color ?? null })) }
      : {}),
    layerHeightLimits: parseLayerHeightLimits(projectSettingsJson)
  }

  return scene
}

/** How far BambuStudio keeps a tower it places itself from the edge of the bed, in mm. */
export const PRIME_TOWER_EDGE_MARGIN = 15

/** BambuStudio's own corner for a printer that names none (`WIPE_TOWER_DEFAULT_X_POS` / `_Y_POS`), in mm. */
const DEFAULT_TOWER_CORNER = { x: 165, y: 250 }

/**
 * The corner a tower gets in a project that has not placed one: where its printer wants it, such as
 * front right on an H3C and back left on an A1, or BambuStudio's default when the project does not
 * say, as none did before BambuStudio 2.8.3.
 *
 * The setting is a fraction of the bed per axis, and the bed is the project's own `printable_area`,
 * which is measured from the same corner as the tower's position. Either corner is pulled in from the
 * edge of a bed the project states: both can be past it. A tower is drawn from its lower left corner
 * and its real size is only known once the plate is built, so `width` stands in for both sides here.
 *
 * @param fallback The bed to measure from when the project states none; an unknown printer's starts below zero.
 */
function unplacedTowerCorner(
  record: Record<string, unknown>,
  width: number,
  fallback: { minX: number; minY: number }
): { x: number; y: number } {
  const bed = parseBedExcludeAreas(record.printable_area).flat()
  if (bed.length === 0) {
    return { x: fallback.minX + DEFAULT_TOWER_CORNER.x, y: fallback.minY + DEFAULT_TOWER_CORNER.y }
  }

  const wanted = /^\s*(\d*\.?\d+)\s*[x,]\s*(\d*\.?\d+)\s*$/.exec(String([record.default_wipe_tower_pos].flat()[0] ?? ''))
  const place = (fraction: string | undefined, distance: number, positions: number[]) => {
    const min = Math.min(...positions)
    const max = Math.max(...positions)
    const lowest = min + PRIME_TOWER_EDGE_MARGIN
    const highest = Math.max(lowest, max - PRIME_TOWER_EDGE_MARGIN - width)
    const corner = fraction === undefined ? min + distance : min + Number(fraction) * (max - min)
    return Math.min(highest, Math.max(lowest, corner))
  }
  return {
    x: place(wanted?.[1], DEFAULT_TOWER_CORNER.x, bed.map((point) => point.x)),
    y: place(wanted?.[2], DEFAULT_TOWER_CORNER.y, bed.map((point) => point.y))
  }
}

/**
 * The plate's prime tower, or null for a project that has none.
 *
 * A project that does not say, such as a new one whose printer is still to be chosen, gets one: every
 * Bambu process turns the tower on, and the editor only shows it from the second material. Without it
 * the choice of a printer switched on a tower nobody could see, saved without a position, which the
 * engine then put where an H2D's right nozzle cannot reach.
 *
 * @param bed The bed to measure from when the project states none; an unknown printer's starts below zero.
 */
function parsePrimeTower(
  projectSettingsJson: string | null,
  plateIndex: number,
  bed: { minX: number; minY: number }
): ThreeMfPrimeTower | null {
  if (!projectSettingsJson) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as Record<string, unknown>
  if (record.enable_prime_tower !== undefined && !parseConfigBoolean(record.enable_prime_tower)) return null
  const index = Math.max(0, plateIndex - 1)
  const xs = nullableNumberArray(record.wipe_tower_x)
  const ys = nullableNumberArray(record.wipe_tower_y)
  const width = parseConfigNumber(record.prime_tower_width) ?? 35
  // Never hard against the left edge: 15/220 once put the tower inside a dual-nozzle machine's
  // left-nozzle-only strip (an H2D's shared area starts at x=25), so a project that never positioned
  // its tower opened unprintable, and saving baked that in. See `lib/primeTowerReach.ts` for why the
  // tower, unlike an object, may never sit in such a strip.
  const unplaced = unplacedTowerCorner(record, width, bed)
  const x = xs[index] ?? xs[0] ?? unplaced.x
  const y = ys[index] ?? ys[0] ?? unplaced.y
  return { x, y, width, sizing: parsePrimeTowerSizing(record) }
}

/**
 * Pull the config inputs BambuStudio's `estimate_wipe_tower_size` consumes. Defaults match
 * BambuStudio's `PrintConfig` so a 3MF that omits a key still sizes like Bambu's prepare view.
 */
function parsePrimeTowerSizing(record: Record<string, unknown>): ThreeMfPrimeTowerSizing {
  // wipe_volume = max of the per-filament prime volumes; "Saving" mode forces every slot to 15.
  const savingMode = isPrimeVolumeSavingMode(record.prime_volume_mode)
  const primeVolumes = nullableNumberArray(record.filament_prime_volume).filter((value): value is number => value != null)
  const wipeVolume = savingMode ? 15 : (primeVolumes.length > 0 ? Math.max(...primeVolumes) : 45)
  const layerHeight = purgeLayerHeight(record, parseConfigNumber(record.layer_height) ?? 0.2)
  const infillGap = (parseConfigNumber(record.prime_tower_infill_gap) ?? 150) / 100
  const ribWall = record.prime_tower_rib_wall == null ? true : parseConfigBoolean(record.prime_tower_rib_wall)
  const ribWidth = parseConfigNumber(record.prime_tower_rib_width) ?? 8
  const extraRibLength = parseConfigNumber(record.prime_tower_extra_rib_length) ?? 0
  const brimWidth = parseConfigNumber(record.prime_tower_brim_width) ?? 3
  // Number of physical extruders: nozzle_diameter is one entry per nozzle (2 ⇒ dual-nozzle).
  const extruderCount = Math.max(1, nullableNumberArray(record.nozzle_diameter).length || 1)
  const wrapping = parseConfigBoolean(record.enable_wrapping_detection)
  // Stored as BambuStudio's number for it: 0 is traditional, 1 is smooth.
  const isSmoothTimelapse = String([record.timelapse_type].flat()[0] ?? '') === '1'
  const needWipeTower = wrapping || isSmoothTimelapse
  const spiralMode = parseConfigBoolean(record.spiral_mode)
  // What one change of hotend or extruder pushes out, on the printers that ram before changing.
  const largest = (value: unknown) => Math.max(0, ...nullableNumberArray(value).filter((entry): entry is number => entry != null))
  const filamentDiameter = largest(record.filament_diameter) || 1.75
  const changeVolume = largest(record.filament_change_length) * Math.PI * filamentDiameter ** 2 / 4
  return {
    wipeVolume, layerHeight, infillGap, ribWall, ribWidth, extraRibLength, brimWidth, extruderCount, needWipeTower, spiralMode,
    changeVolume,
    changesHotends: parseConfigBoolean(record.handle_hotend_as_extruder),
    hasWrappingDetection: wrapping,
    hasSmoothTimelapse: isSmoothTimelapse
  }
}

/** BambuStudio's `prime_volume_mode` enum: "Saving" (or its index 1) halves purge to a flat 15. */
function isPrimeVolumeSavingMode(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().toLowerCase() === 'saving' || value.trim() === '1'
  if (typeof value === 'number') return value === 1
  if (Array.isArray(value)) return isPrimeVolumeSavingMode(value[0])
  return false
}

/** Parse a Bambu config boolean which may be a real boolean or a "0"/"1" string. */
function parseConfigBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') return value === '1' || value.toLowerCase() === 'true'
  if (Array.isArray(value)) return parseConfigBoolean(value[0])
  return false
}

/** Parse a Bambu config number which may be a number or numeric string (or [string]). */
function parseConfigNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  if (Array.isArray(value)) return parseConfigNumber(value[0])
  return null
}

export function parseRootModelComponents(xml: string): Map<number, ThreeMfRootComponent[]> {
  const out = new Map<number, ThreeMfRootComponent[]>()
  const objectBlocks = xml.match(/<object\b[^>]*>[\s\S]*?<\/object>/g) ?? []
  for (const block of objectBlocks) {
    const objectAttrs = parseAttrs(block.match(/^<object\b([^>]*)>/)?.[1] ?? '')
    const rootObjectId = Number.parseInt(objectAttrs.id ?? '', 10)
    if (!Number.isInteger(rootObjectId) || rootObjectId <= 0) continue

    const components: ThreeMfRootComponent[] = []
    for (const match of block.matchAll(/<component\b([^>]*)\/>/g)) {
      const attrs = parseAttrs(match[1] ?? '')
      // No p:path means a same-file component (generic 3MF assemblies, and the part
      // volumes the editor adds): the referenced object lives in the root model entry.
      const entryPath = (attrs['p:path'] ?? attrs.path ?? '').replace(/^\/+/, '') || '3D/3dmodel.model'
      const objectId = Number.parseInt(attrs.objectid ?? '', 10)
      // A part with no transform, or one that cannot be read, sits at its mesh's own origin, as in
      // BambuStudio. Leaving it out would also renumber every part after it, which edits address by place.
      const transform = parseThreeMfTransform(attrs.transform) ?? [...IDENTITY_THREE_MF_TRANSFORM]
      if (!Number.isInteger(objectId) || objectId <= 0) continue
      components.push({ entryPath, objectId, transform })
    }

    // Objects that carry their mesh inline (no sub-model components), including the imported meshes
    // the editor injects, are treated as a single self-referential component so the scene reader and
    // the web geometry loader pick them up from the root model entry.
    if (components.length === 0 && /<mesh\b/.test(block)) {
      components.push({ entryPath: '3D/3dmodel.model', objectId: rootObjectId, transform: [...IDENTITY_THREE_MF_TRANSFORM] })
    }

    if (components.length > 0) out.set(rootObjectId, components)
  }
  return out
}

/**
 * The placed root objects in BambuStudio's own list order: the order each object is FIRST
 * referenced by a `<build><item>`, which is the 1-based ordinal space every object-positional
 * sidecar uses (`brim_ear_points.txt`, `layer_config_ranges.xml`, `layer_heights_profile.txt`,
 * `cut_information.xml`) and the order its object list displays.
 *
 * **It is build order, NOT `<object>` resource order.** The importer parks every `<object>`
 * resource in a MAP (`m_current_objects`) and creates the `ModelObject` only when a build item
 * names it -- `_create_object_instance` takes `object_index = m_model->objects.size()` before
 * `add_object()` (`bbs_3mf.cpp:4361`), and a later item for the same id only adds an instance.
 * The sidecars are then resolved by `object.second + 1`, i.e. that index (`bbs_3mf.cpp:2206-2215`),
 * and `ObjectList::reload_all_plates` walks the same vector. Resource order reaches none of it.
 *
 * The two coincide in a file BambuStudio just wrote, because its exporter emits resources, ids and
 * build items in one walk over `model.objects` -- which is why reading resource order looked right
 * for so long. They diverge as soon as a session reorders, and real projects carry the divergence:
 * measured on a 137-object customer project, resource order put the brim ear on "Side gear peg"
 * while BambuStudio put it on "Cam 1", confirmed by round-tripping the file through the 2.7.1 CLI.
 *
 * An item naming an id with no root `<object>` resource is skipped, mirroring the importer, which
 * fails that lookup and refuses the file rather than creating an object.
 */
export function parseRootModelObjectIdOrder(xml: string): number[] {
  const resourceIds = new Set<number>()
  for (const match of xml.matchAll(/<object\b([^>]*)>/g)) {
    const id = Number.parseInt(parseAttrs(match[1] ?? '').id ?? '', 10)
    if (Number.isInteger(id) && id > 0) resourceIds.add(id)
  }
  const ids: number[] = []
  const seen = new Set<number>()
  const buildBlock = xml.match(/<build\b[^>]*>[\s\S]*?<\/build>/)?.[0] ?? ''
  for (const item of buildBlock.matchAll(/<item\b([^>]*?)\/?>/g)) {
    const id = Number.parseInt(parseAttrs(item[1] ?? '').objectid ?? '', 10)
    if (!Number.isInteger(id) || id <= 0 || seen.has(id) || !resourceIds.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/**
 * The machine's layer-height band from `project_settings.config`. Both keys are per-extruder
 * arrays; the first entry is taken, matching how the engine narrows the band across extruders.
 * Null when the project states neither, so the caller applies BambuStudio's default rule instead
 * of assuming a band the machine does not have.
 */
export function parseLayerHeightLimits(projectSettingsJson: string | null | undefined): { min: number; max: number } | null {
  if (!projectSettingsJson) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as Record<string, unknown>
  const min = firstFiniteNumber(record.min_layer_height)
  const max = firstFiniteNumber(record.max_layer_height)
  // A zero or missing max is BambuStudio's "derive it from the nozzle" sentinel, not a real limit,
  // so the whole band is reported as unknown and the caller applies the default rule.
  if (min == null || max == null || min <= 0 || max <= min) return null
  return { min, max }
}

/**
 * Per-object build-item transforms (one entry per placed instance, in build order), so
 * `map.get(objectId)![instanceId]` is that instance's placement. Also used by the 3MF
 * geometry-import extractor to place a vanilla (no Bambu metadata) file's objects.
 */
export function parseRootBuildItemTransforms(xml: string): Map<number, number[][]> {
  const out = new Map<number, number[][]>()
  const buildBlock = xml.match(/<build\b[^>]*>[\s\S]*?<\/build>/)?.[0] ?? ''
  for (const match of buildBlock.matchAll(/<item\b([^>]*)\/?>(?:<\/item>)?/g)) {
    const attrs = parseAttrs(match[1] ?? '')
    const objectId = Number.parseInt(attrs.objectid ?? '', 10)
    if (!Number.isInteger(objectId) || objectId <= 0) continue
    const transform = parseThreeMfTransform(attrs.transform) ?? [...IDENTITY_THREE_MF_TRANSFORM]
    const entries = out.get(objectId) ?? []
    entries.push(transform)
    out.set(objectId, entries)
  }
  return out
}

/**
 * Per-object, per-occurrence `printable` flags from the root build `<item>`s, in the same
 * order as {@link parseRootBuildItemTransforms} so they index by `instanceId`. `printable="0"`
 * is BambuStudio's "Printable" toggle (greyed, excluded from slice); any other/absent value
 * means printable.
 */
export function parseRootBuildItemPrintable(xml: string): Map<number, boolean[]> {
  const out = new Map<number, boolean[]>()
  const buildBlock = xml.match(/<build\b[^>]*>[\s\S]*?<\/build>/)?.[0] ?? ''
  for (const match of buildBlock.matchAll(/<item\b([^>]*)\/?>(?:<\/item>)?/g)) {
    const attrs = parseAttrs(match[1] ?? '')
    const objectId = Number.parseInt(attrs.objectid ?? '', 10)
    if (!Number.isInteger(objectId) || objectId <= 0) continue
    const entries = out.get(objectId) ?? []
    entries.push(attrs.printable !== '0')
    out.set(objectId, entries)
  }
  return out
}

export function parseModelSettingsScene(xml: string): {
  plates: ThreeMfModelSettingsPlateScene[]
  partsByObjectId: Map<number, Map<number, ThreeMfModelSettingsPartMetadata>>
  /** Object-level display name per object id (what a rename writes; the instance's name). */
  objectNamesById: Map<number, string>
  objectProcessOverridesById: Map<number, Record<string, string>>
} {
  const plates: ThreeMfModelSettingsPlateScene[] = []
  const partsByObjectId = new Map<number, Map<number, ThreeMfModelSettingsPartMetadata>>()
  const objectNamesById = new Map<number, string>()
  const objectProcessOverridesById = new Map<number, Record<string, string>>()

  const objectBlocks = xml.match(/<object\b[^>]*>[\s\S]*?<\/object>/g) ?? []
  for (const block of objectBlocks) {
    const objectAttrs = parseAttrs(block.match(/^<object\b([^>]*)>/)?.[1] ?? '')
    const objectId = Number.parseInt(objectAttrs.id ?? '', 10)
    if (!Number.isInteger(objectId) || objectId <= 0) continue

    // Object-level metadata lives BEFORE the first `<part>`; scanning the whole block would
    // misread a PART's name/extruder as the object's. That leak made an extruder-less part
    // inherit its sibling's reassigned extruder (via the `?? objectExtruderId` below), so a
    // partially-reassigned object reopened, and re-saved, with every part on one material.
    const objectHead = objectHeadOf(block)
    const objectName = readModelSettingsMetadataString(objectHead, 'name')
    if (objectName != null) objectNamesById.set(objectId, objectName)
    const objectExtruderId = readModelSettingsMetadataInt(objectHead, 'extruder')

    // Per-object PROCESS overrides are object-level `<metadata>` too: the editor re-seeds them
    // into its per-object gear on reopen. Shared with the index parser (and with the WRITER it has
    // to round-trip against) so the three cannot disagree about what counts as an override.
    const overrides = readObjectProcessOverridesFromHead(objectHead)
    if (Object.keys(overrides).length > 0) objectProcessOverridesById.set(objectId, overrides)
    const partMap = new Map<number, ThreeMfModelSettingsPartMetadata>()
    for (const match of block.matchAll(/<part\b([^>]*)>[\s\S]*?<\/part>/g)) {
      const partBlock = match[0]
      const partAttrs = parseAttrs(match[1] ?? '')
      const partId = Number.parseInt(partAttrs.id ?? '', 10)
      if (!Number.isInteger(partId) || partId <= 0) continue
      const partOverrides: Record<string, string> = {}
      for (const meta of partBlock.matchAll(/<metadata\s+key="([^"]+)"\s+value="([^"]*)"\s*\/>/g)) {
        const key = meta[1]
        const value = meta[2]
        // Allowlist real process settings only (see the object-head read above).
        if (key == null || value == null || !isProcessSettingKey(key)) continue
        partOverrides[key] = decodeXmlAttributeValue(value)
      }
      // Only a printed part inherits the object's extruder when it declares none of its own.
      // BambuStudio seeds a helper volume's extruder to 0 ("default"), and a modifier that
      // reads its object's material instead would silently claim a filament the user never
      // assigned to that region.
      const subtype = readThreeMfPartSubtype(partBlock, partAttrs)
      const ownExtruderId = readModelSettingsMetadataInt(partBlock, 'extruder')
      const textInfoMatch = /<text_info\b[^>]*\/>/.exec(partBlock)
      const textInfo = textInfoMatch ? parseTextInfo(textInfoMatch[0]) : null
      // Ours first, Studio's as a fallback. A part of a SPLIT svg import deliberately carries no
      // `<BambuStudioShape/>` (that element describes a whole artwork, so N of them would each claim
      // to be the entire logo), so our own record is the only one that can describe every part we
      // write. But a file EMBOSSED IN BAMBUSTUDIO carries only Studio's, and reading just ours made
      // those reopen here as anonymous solids, which is the same defect from the other direction.
      //
      // Studio's record is one volume per artwork, so it converts to a whole-artwork piece index.
      // `depth` is its extrusion; the WIDTH is not recoverable from it (the shapes are re-derived
      // from the svg bytes and scaled by `scale`, which is relative to nanosvg's own extents), so it
      // is left at 0 for the reopen path to resolve once it has parsed the artwork.
      const svgMatch = PRINTSTREAM_SVG_RE.exec(partBlock)
      const bambuMatch = BAMBU_SHAPE_RE.exec(partBlock)
      const bambuShape = bambuMatch ? parseBambuStudioShape(bambuMatch[0]) : null
      const svgPart = svgMatch
        ? parseSvgPartRecord(svgMatch[0])
        : bambuShape
          ? svgPartRecordFromBambuShape(bambuShape)
          : null
      const meshSource = readMeshSource(partBlock)
      partMap.set(partId, {
        id: partId,
        name: readModelSettingsMetadataString(partBlock, 'name') ?? objectName,
        sourceFile: readModelSettingsMetadataString(partBlock, 'source_file'),
        extruderId: ownExtruderId ?? (isNonRenderableThreeMfPartSubtype(subtype) ? null : objectExtruderId),
        subtype,
        ...(Object.keys(partOverrides).length > 0 ? { processOverrides: partOverrides } : {}),
        ...(textInfo ? { textInfo } : {}),
        ...(svgPart ? { svgPart } : {}),
        ...(svgPart && bambuShape && canWriteBambuStudioShape(bambuShape) ? { bambuShape } : {}),
        ...(meshSource ? { meshSource } : {})
      })
    }
    if (partMap.size > 0) partsByObjectId.set(objectId, partMap)
  }

  const plateBlocks = xml.match(/<plate\b[^>]*>[\s\S]*?<\/plate>/g) ?? []
  for (const block of plateBlocks) {
    const meta = new Map<string, string>()
    for (const match of block.matchAll(/<metadata\s+key="([^"]+)"\s+value="([^"]*)"\s*\/>/g)) {
      const key = match[1]
      const value = match[2]
      if (key != null && value != null) meta.set(key, decodeXmlAttributeValue(value))
    }
    const index = Number.parseInt(meta.get('plater_id') ?? '', 10)
    if (!Number.isInteger(index) || index <= 0) continue
    const instances = Array.from(block.matchAll(/<model_instance\b[^>]*>([\s\S]*?)<\/model_instance>/g), (match) => {
      const modelInstanceBlock = match[1] ?? ''
      const objectId = Number.parseInt(readModelSettingsMetadataString(modelInstanceBlock, 'object_id') ?? '', 10)
      const instanceId = Number.parseInt(readModelSettingsMetadataString(modelInstanceBlock, 'instance_id') ?? '0', 10)
      return {
        objectId,
        instanceId: Number.isInteger(instanceId) && instanceId >= 0 ? instanceId : 0
      }
    }).filter((entry) => Number.isInteger(entry.objectId) && entry.objectId > 0)
    plates.push({
      index,
      name: meta.get('plater_name')?.trim() || null,
      instances,
      filamentMaps: parseSceneFilamentMaps(meta.get('filament_maps'))
    })
  }

  plates.sort((left, right) => left.index - right.index)
  return { plates, partsByObjectId, objectNamesById, objectProcessOverridesById }
}

export function extractSceneBed(
  projectSettingsJson: string | null,
  plateType: string | null,
  overrideModel?: PrinterModel | null
): ThreeMfSceneBedPlacement {
  const fallback = createSceneBedPlacement(-128, 128, -128, 128, plateType)
  // When the user has chosen a target printer in the slice dialog, show that
  // printer's bed + unprintable zones instead of the file's embedded machine.
  if (overrideModel) {
    const overrideBed = bedPlacementForPrinterModel(overrideModel, plateType)
    if (overrideBed) return overrideBed
  }
  if (!projectSettingsJson) return fallback

  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return fallback
  }
  if (!parsed || typeof parsed !== 'object') return fallback

  const record = parsed as Record<string, unknown>
  const fallbackModel = extractSceneFallbackPrinterModel(record)
  // The PROJECT's own `printable_height` wins over the per-model table: a project retargeted or
  // hand-edited states the machine it was actually built for, and the table is only a stand-in for
  // a file that references a machine profile instead of embedding one.
  const maxZ = firstFiniteNumber(record.printable_height)
    ?? (fallbackModel ? RAW_SCENE_BED_DIMENSIONS_BY_PRINTER_MODEL[fallbackModel]?.height ?? null : null)

  // Unprintable corner zone (bed_exclude_area), with the per-model fallback.
  const excludeAreas: ThreeMfExcludeZone[] = parseBedExcludeAreas(record.bed_exclude_area)
    .map((polygon) => ({ polygon, label: null }))
  if (excludeAreas.length === 0 && fallbackModel) {
    const fallbackArea = BBL_FALLBACK_BED_EXCLUDE_AREA_BY_MODEL[fallbackModel]
    if (fallbackArea) excludeAreas.push({ polygon: fallbackArea.map((point) => ({ ...point })), label: null })
  }

  // Per-extruder reachable areas: used for the bed extent and the "nozzle only" zones.
  let extruderAreas = parseExtruderPrintableAreas(record.extruder_printable_area)
  if (extruderAreas.length === 0 && fallbackModel) {
    const fallbackAreas = BBL_FALLBACK_EXTRUDER_PRINTABLE_AREA_BY_MODEL[fallbackModel]
    if (fallbackAreas) extruderAreas = fallbackAreas.map((polygon) => polygon.map((point) => ({ ...point })))
  }
  excludeAreas.push(...computeNozzleOnlyZones(extruderAreas))

  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const polygon of extruderAreas) {
    for (const point of polygon) {
      minX = Math.min(minX, point.x)
      maxX = Math.max(maxX, point.x)
      minY = Math.min(minY, point.y)
      maxY = Math.max(maxY, point.y)
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
    const rawDimensions = fallbackModel ? RAW_SCENE_BED_DIMENSIONS_BY_PRINTER_MODEL[fallbackModel] : null
    if (rawDimensions) {
      return createSceneBedPlacement(0, rawDimensions.width, 0, rawDimensions.depth, plateType, excludeAreas, fallbackModel, maxZ)
    }
    return createSceneBedPlacement(-128, 128, -128, 128, plateType, excludeAreas, fallbackModel, maxZ)
  }

  return createSceneBedPlacement(minX, maxX, minY, maxY, plateType, excludeAreas, fallbackModel, maxZ)
}

/**
 * Parse Bambu/Orca `bed_exclude_area` into closed polygons of bed-coordinate points.
 * Each array entry may be a single `"<x>x<y>"` point or a comma-joined list of them.
 */
function parseBedExcludeAreas(value: unknown): Array<Array<{ x: number; y: number }>> {
  const points: Array<{ x: number; y: number }> = []
  for (const entry of stringArray(value)) {
    for (const point of entry.split(',')) {
      const match = /^\s*(-?\d+(?:\.\d+)?)x(-?\d+(?:\.\d+)?)\s*$/i.exec(point)
      if (!match) continue
      const x = Number.parseFloat(match[1] ?? '')
      const y = Number.parseFloat(match[2] ?? '')
      if (Number.isFinite(x) && Number.isFinite(y)) points.push({ x, y })
    }
  }
  // Reject placeholder/zero-area polygons (e.g. ["0x0","0x0",...]) so the per-model
  // fallback can apply instead of a non-rendering degenerate zone.
  return points.length >= 3 && polygonArea(points) >= 1 ? [points] : []
}

/** Absolute shoelace area of a polygon. */
function polygonArea(points: Array<{ x: number; y: number }>): number {
  let area = 0
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    if (a && b) area += a.x * b.y - b.x * a.y
  }
  return Math.abs(area) / 2
}

/** Parse `extruder_printable_area` (one comma-joined polygon string per extruder). */
function parseExtruderPrintableAreas(value: unknown): Array<Array<{ x: number; y: number }>> {
  const polygons: Array<Array<{ x: number; y: number }>> = []
  for (const entry of stringArray(value)) {
    const points: Array<{ x: number; y: number }> = []
    for (const point of entry.split(',')) {
      const match = /^\s*(-?\d+(?:\.\d+)?)x(-?\d+(?:\.\d+)?)\s*$/i.exec(point)
      if (!match) continue
      const x = Number.parseFloat(match[1] ?? '')
      const y = Number.parseFloat(match[2] ?? '')
      if (Number.isFinite(x) && Number.isFinite(y)) points.push({ x, y })
    }
    if (points.length >= 3) polygons.push(points)
  }
  return polygons
}

/**
 * Derive the "Left/Right nozzle only" zones for a dual-nozzle machine: the parts of
 * each extruder's (axis-aligned) reachable rectangle that the other extruder cannot
 * reach. Only the two-extruder case is handled (the Bambu dual-nozzle layout).
 */
function computeNozzleOnlyZones(extruderAreas: Array<Array<{ x: number; y: number }>>): ThreeMfExcludeZone[] {
  if (extruderAreas.length !== 2) return []
  const boxes = extruderAreas.map((polygon) => {
    const xs = polygon.map((point) => point.x)
    const ys = polygon.map((point) => point.y)
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }
  })
  const zones: ThreeMfExcludeZone[] = []
  for (let i = 0; i < 2; i += 1) {
    const self = boxes[i]
    const other = boxes[1 - i]
    if (!self || !other) continue
    const strips: Array<{ x0: number; x1: number }> = []
    if (self.minX < other.minX) strips.push({ x0: self.minX, x1: Math.min(self.maxX, other.minX) })
    if (self.maxX > other.maxX) strips.push({ x0: Math.max(self.minX, other.maxX), x1: self.maxX })
    for (const strip of strips) {
      if (strip.x1 - strip.x0 < 0.5) continue
      zones.push({
        polygon: [
          { x: strip.x0, y: self.minY },
          { x: strip.x1, y: self.minY },
          { x: strip.x1, y: self.maxY },
          { x: strip.x0, y: self.maxY }
        ],
        label: NOZZLE_ONLY_ZONE_LABELS[i] ?? null
      })
    }
  }
  return zones
}

/**
 * Build a bed placement for a specific printer model from the per-model tables
 * (dimensions, X1/P1 corner exclusion, and dual-nozzle "nozzle only" zones). Used
 * when the slice dialog targets a printer different from the file's embedded one.
 * Returns null for models without known dimensions.
 */
function bedPlacementForPrinterModel(model: PrinterModel, plateType: string | null): ThreeMfSceneBedPlacement | null {
  const dimensions = RAW_SCENE_BED_DIMENSIONS_BY_PRINTER_MODEL[model]
  if (!dimensions) return null
  const excludeAreas: ThreeMfExcludeZone[] = []
  const corner = BBL_FALLBACK_BED_EXCLUDE_AREA_BY_MODEL[model]
  if (corner) excludeAreas.push({ polygon: corner.map((point) => ({ ...point })), label: null })
  const extruders = BBL_FALLBACK_EXTRUDER_PRINTABLE_AREA_BY_MODEL[model]
  if (extruders) excludeAreas.push(...computeNozzleOnlyZones(extruders.map((polygon) => polygon.map((point) => ({ ...point })))))
  return createSceneBedPlacement(0, dimensions.width, 0, dimensions.depth, plateType, excludeAreas, model, dimensions.height)
}

function createSceneBedPlacement(
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  plateType: string | null,
  excludeAreas: ThreeMfExcludeZone[] = [],
  /** The printer this bed belongs to; null for the generic fallback. Carried to viewers so they
      can request its 3D plate mesh. */
  printerModel: PrinterModel | null = null,
  /** Usable Z; null when neither the project nor the model table states one. */
  maxZ: number | null = null
): ThreeMfSceneBedPlacement {
  return {
    bed: {
      minX,
      maxX,
      minY,
      maxY,
      plateType,
      printerModel,
      excludeAreas,
      maxZ
    },
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
    width: maxX - minX,
    depth: maxY - minY
  }
}

function extractSceneFallbackPrinterModel(record: Record<string, unknown>): PrinterModel | null {
  const models = new Set<PrinterModel>()
  collectNormalizedModels(record.printer_model, models)
  collectNormalizedModels(record.printer_settings_id, models)
  collectNormalizedModels(record.compatible_printers, models)
  collectNormalizedModels(record.print_compatible_printers, models)
  collectNormalizedModels(record.models, models)
  if (models.size > 0) return models.values().next().value ?? null

  const machineStartGcode = firstStringValue(record.machine_start_gcode)
  const machineMatch = machineStartGcode ? /machine:\s*([^\s=]+)/i.exec(machineStartGcode) : null
  return normalizePrinterModelName(machineMatch?.[1])
}

function resolvePlateInstances(
  plates: ThreeMfModelSettingsPlateScene[],
  targetPlateIndex: number
): ThreeMfModelSettingsPlateInstance[] {
  const plateIndex = plates.findIndex((entry) => entry.index === targetPlateIndex)
  if (plateIndex <= 0) return plates[plateIndex]?.instances ?? plates[0]?.instances ?? []

  const previousKeys = new Set((plates[plateIndex - 1]?.instances ?? []).map((entry) => `${entry.objectId}:${entry.instanceId}`))
  const current = plates[plateIndex]?.instances ?? []
  const delta = current.filter((entry) => !previousKeys.has(`${entry.objectId}:${entry.instanceId}`))
  return delta.length > 0 ? delta : current
}

function resolveProjectPlateOrigin(
  instances: ThreeMfModelSettingsPlateInstance[],
  buildTransformsByObjectId: Map<number, number[][]>,
  bed: ThreeMfSceneBed,
  plateWidth: number,
  plateDepth: number
): { x: number; y: number } {
  const strideX = plateWidth * (1 + LOGICAL_PART_PLATE_GAP)
  const strideY = plateDepth * (1 + LOGICAL_PART_PLATE_GAP)
  const placements = instances.map((instance) => {
    const buildTransforms = buildTransformsByObjectId.get(instance.objectId) ?? []
    const buildTransform = buildTransforms[instance.instanceId] ?? buildTransforms[0] ?? IDENTITY_THREE_MF_TRANSFORM
    return {
      x: buildTransform[9] ?? 0,
      y: buildTransform[10] ?? 0
    }
  })

  const maxColumn = Math.max(0, ...placements.map((placement) => Math.ceil((placement.x - bed.minX) / strideX)))
  const maxRow = Math.max(0, ...placements.map((placement) => Math.ceil((bed.maxY - placement.y) / strideY)))

  let originX = 0
  for (let col = 0; col <= maxColumn; col += 1) {
    const candidateX = col * strideX
    if (placements.every((placement) => placement.x - candidateX >= bed.minX - 1e-3 && placement.x - candidateX <= bed.maxX + 1e-3)) {
      originX = candidateX
      break
    }
  }

  let originY = 0
  for (let row = 0; row <= maxRow; row += 1) {
    const candidateY = -row * strideY
    if (placements.every((placement) => placement.y - candidateY >= bed.minY - 1e-3 && placement.y - candidateY <= bed.maxY + 1e-3)) {
      originY = candidateY
      break
    }
  }

  return { x: originX, y: originY }
}

function mapSceneExtruderToFilamentId(extruderId: number | null, filamentMaps: number[]): number | null {
  if (extruderId == null || !Number.isInteger(extruderId) || extruderId <= 0) return null
  if (!hasOneToOneSceneFilamentMap(filamentMaps)) return extruderId
  const mapped = filamentMaps[extruderId - 1]
  if (typeof mapped === 'number' && Number.isInteger(mapped) && mapped > 0) return mapped
  return extruderId
}

function hasOneToOneSceneFilamentMap(filamentMaps: number[]): boolean {
  const normalized = filamentMaps.filter((entry) => Number.isInteger(entry) && entry > 0)
  if (normalized.length === 0) return false
  return new Set(normalized).size === normalized.length
}

/**
 * BambuStudio's per-plate `filament_maps`: a space-separated, POSITIONAL list
 * mapping extruder slot -> filament id, read by index in
 * {@link mapSceneExtruderToFilamentId} and inverted by index in the scene
 * builder's `buildFilamentToExtruderMap`.
 *
 * An unparseable token becomes `0` (which both readers already treat as "no
 * mapping") rather than being filtered out: dropping it would shift every later
 * slot one position left, so each part after the bad entry would resolve to the
 * WRONG filament, and the editor would then write that wrong slot back into
 * `model_settings.config` on save. A silent wrong-material save is far worse than
 * an ignored entry.
 */
function parseSceneFilamentMaps(value: string | undefined): number[] {
  if (!value) return []
  return value
    .trim()
    .split(/\s+/)
    .map((entry) => {
      const parsed = Number.parseInt(entry, 10)
      return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0
    })
}

function parseThreeMfTransform(value: string | undefined): number[] | null {
  if (!value) return null
  const numbers = value
    .trim()
    .split(/\s+/)
    .map((entry) => Number.parseFloat(entry))
  return numbers.length === 12 && numbers.every((entry) => Number.isFinite(entry))
    ? numbers
    : null
}

/** Compose two 12-element 3MF transforms (column-major 3x3 basis + translation): parent ∘ child. */
export function composeThreeMfTransforms(parent: readonly number[], child: readonly number[]): number[] {
  const a00 = parent[0] ?? 1
  const a10 = parent[1] ?? 0
  const a20 = parent[2] ?? 0
  const a01 = parent[3] ?? 0
  const a11 = parent[4] ?? 1
  const a21 = parent[5] ?? 0
  const a02 = parent[6] ?? 0
  const a12 = parent[7] ?? 0
  const a22 = parent[8] ?? 1
  const atx = parent[9] ?? 0
  const aty = parent[10] ?? 0
  const atz = parent[11] ?? 0

  const b00 = child[0] ?? 1
  const b10 = child[1] ?? 0
  const b20 = child[2] ?? 0
  const b01 = child[3] ?? 0
  const b11 = child[4] ?? 1
  const b21 = child[5] ?? 0
  const b02 = child[6] ?? 0
  const b12 = child[7] ?? 0
  const b22 = child[8] ?? 1
  const btx = child[9] ?? 0
  const bty = child[10] ?? 0
  const btz = child[11] ?? 0

  return [
    a00 * b00 + a01 * b10 + a02 * b20,
    a10 * b00 + a11 * b10 + a12 * b20,
    a20 * b00 + a21 * b10 + a22 * b20,
    a00 * b01 + a01 * b11 + a02 * b21,
    a10 * b01 + a11 * b11 + a12 * b21,
    a20 * b01 + a21 * b11 + a22 * b21,
    a00 * b02 + a01 * b12 + a02 * b22,
    a10 * b02 + a11 * b12 + a12 * b22,
    a20 * b02 + a21 * b12 + a22 * b22,
    a00 * btx + a01 * bty + a02 * btz + atx,
    a10 * btx + a11 * bty + a12 * btz + aty,
    a20 * btx + a21 * bty + a22 * btz + atz
  ]
}

function readThreeMfPartSubtype(partBlock: string, partAttrs: Record<string, string>): string | null {
  return partAttrs.subtype?.trim() || readModelSettingsMetadataString(partBlock, 'volume_type') || null
}
