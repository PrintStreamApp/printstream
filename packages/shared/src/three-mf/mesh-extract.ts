/**
 * Geometry-only extraction of a 3MF's printed meshes into a staged-import mesh
 * (BambuStudio's "load geometry only"), so a 3MF can be added to an open editor project, or
 * swapped in via Replace, exactly like an STL/STEP import.
 *
 * Shared because both hosts import geometry and must agree on what a file contributes: the api
 * reads an upload through yauzl, and the browser reads a file the user picked for the public 3MF
 * editor, where nothing is uploaded. Only the byte source differs, so it is injected as a
 * {@link ThreeMfImportSource} and everything else, plate choice, component recursion, transform
 * composition, re-centring, part naming, lives here once. Keep it Node-free (no `node:` imports,
 * no Buffer): a change here lands on both surfaces at once.
 *
 * Contract: the extracted geometry is the file's FIRST non-empty plate, one part per placed part
 * (multi-instance objects contribute one part per copy), keeping the parts' as-authored arrangement
 * but re-centred as a group on the XY origin at Z=0 (see {@link recentreParts}), so the editor can
 * place the import like any STL/STEP. Helper volumes (negative/modifier/support blocker/enforcer)
 * ARE carried, each keeping its `subtype`, because BambuStudio's "Import Object"
 * (`LoadType::LoadGeometry` -> `LoadStrategy::LoadModel`) loads a 3MF's ModelObjects whole and its
 * importer applies every volume's type unconditionally (`bbs_3mf.cpp`: `volume->set_type(...)`),
 * only the CONFIG is dropped. They are deliberately excluded from the MERGED mesh and from the
 * re-centring, though: those drive bounds, the thumbnail, and where the import rests, and an aid
 * must not print, shift the model, or lift it off the bed. Project-level data (materials, paint,
 * settings, plates beyond the first) is deliberately dropped: this is a geometry import, not a
 * project merge. With `objectId`, only that object's first instance is extracted, in object-local
 * coordinates (the Replace flow keeps the target's placement).
 *
 * Vanilla 3MFs (no Bambu `Metadata/model_settings.config`) fall back to a root-model parse: every
 * build item is extracted with its build transform, named from the `<object name>` attribute.
 * Meshes keep their source indexing (3MF is already an indexed format), so no weld pass is needed:
 * unlike STL/STEP parsing. A vanilla file's triangle colours come along as the corner-colour
 * sidecar (`mesh-3mf-colors.ts`), so the editor can map them to materials like an OBJ's; a Bambu
 * project's colours are its materials and paint, which a geometry import drops on purpose.
 *
 * Counterparts: `apps/api/src/lib/three-mf-mesh-extract.ts` (Node ZIP I/O) and
 * `apps/web/src/plugins/model-studio/lib/localImportStore.ts` (in-tab archive).
 */
import { LocalizedError, text } from '../messages/localized-text.js'
import { isNonRenderableThreeMfPartSubtype } from '../three-mf-part-subtype.js'
import { MAX_IMPORT_TRIANGLES } from './mesh-stl.js'
import { composeThreeMfTransforms, parseRootBuildItemTransforms, parseRootModelComponents } from './scene-parser.js'
import type { ThreeMfScene } from './scene-parser.js'
import type { ImportedMesh, ImportedMeshPart } from './imported-mesh.js'
import type { MeshPoint } from './mesh-source.js'
import { threeMfModelUnitFactor } from './model-unit.js'
import { hasThreeMfColors, parseThreeMfColorGroups, readThreeMfMeshColors, type ThreeMfColorGroups } from './mesh-3mf-colors.js'

/** Guards against a malicious/degenerate component graph (self-referential objects). */
const MAX_COMPONENT_DEPTH = 8

const IDENTITY_TRANSFORM: readonly number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]

/**
 * A user-facing refusal: the file carries nothing importable, or more than the caller allows.
 *
 * Its own class so each host maps it to its own transport, the api to a 400, the browser to the
 * import toast, without either having to pattern-match a message. A `LocalizedError`, so it carries
 * its catalog text for each host to show in its user's language (see `ModelImportError`).
 */
export class ThreeMfImportError extends LocalizedError {}

/**
 * How the extractor reads the archive. Both methods may throw for a file with no Bambu metadata;
 * that is how the vanilla fallback is detected, so do NOT swallow parse failures into empty results.
 */
export interface ThreeMfImportSource {
  /**
   * UTF-8 text of a ZIP entry, or null when the entry is ABSENT.
   *
   * Null means "not in this archive" and nothing else: the extractor skips those (a dangling
   * `<component>` reference must not fail a whole import). A corrupt archive, an unreadable file, or
   * an over-size entry must THROW: reporting those as absent turns "this file is broken" into "this
   * 3MF contains no importable model geometry".
   */
  readEntryText(entryPath: string): Promise<string | null>
  /** Plate numbers present in the file, in file order. */
  readPlateIndexes(): Promise<number[]>
  /** One plate's parsed scene. */
  readScene(plateIndex: number): Promise<ThreeMfScene>
}

interface ExtractedPartSource {
  entryPath: string
  objectId: number
  /** Transform into the import's shared space (baked into the vertices). */
  transform: readonly number[]
  name: string | null
  /** Raw 3MF subtype for a helper volume; null for printed geometry. */
  subtype: string | null
  /** Coordinates of the component mesh's origin in the file it was first loaded from, or null. */
  sourceOffset: MeshPoint | null
}

/**
 * Extract a 3MF's printed geometry as a staged-import mesh. Throws {@link ThreeMfImportError} with
 * a user-facing message when the file holds no importable geometry or exceeds the import triangle
 * cap. `objectId` narrows the extraction to one object (Bambu object id).
 */
export async function extractThreeMfImportMesh(
  source: ThreeMfImportSource,
  options?: {
    objectId?: number
    /** False for a caller that only wants the shape (a preview): the colours are then never read. */
    sourceColors?: boolean
  }
): Promise<ImportedMesh> {
  const { sources, isVanilla } = await resolvePartSources(source, options?.objectId)
  if (sources.length === 0) {
    throw new ThreeMfImportError(options?.objectId != null
      ? text('editor.import.three-mf-object-not-found')
      : text('editor.import.three-mf-no-geometry'))
  }

  // A foreign 3MF may declare its coordinate space in inches, metres or microns. BambuStudio
  // honours the attribute and always writes `millimeter` itself, so this is 1 for every Bambu
  // project and only bites on CAD exports, which arrive 25.4x too small when it is ignored.
  // Applied to the FINAL positions rather than threaded through component resolution because the
  // factor scales the whole coordinate space, transforms and translations included.
  const unitFactor = threeMfModelUnitFactor(await source.readEntryText('3D/3dmodel.model') ?? '')

  const entryXmlCache = new Map<string, string>()
  const colorGroups = isVanilla && options?.sourceColors !== false
    ? await readVanillaColorGroups(source, sources, entryXmlCache)
    : null
  const context: MeshExtractContext = { source, entryXmlCache, colorGroups, hasColor: false }
  const parts: ImportedMeshPart[] = []
  const nameCounts = new Map<string, number>()
  let totalTriangles = 0
  for (const partSource of sources) {
    const mesh = await extractComponentMesh(context, partSource.entryPath, partSource.objectId, partSource.transform, 0)
    if (!mesh || mesh.indices.length === 0) continue
    totalTriangles += mesh.indices.length / 3
    if (totalTriangles > MAX_IMPORT_TRIANGLES) {
      throw new ThreeMfImportError(text('editor.import.three-mf-too-many-triangles'))
    }
    const base = partSource.name?.trim() || `Part ${parts.length + 1}`
    const count = (nameCounts.get(base) ?? 0) + 1
    nameCounts.set(base, count)
    mesh.sourceOffset = extractedMeshOffset(partSource, unitFactor)
    parts.push({ name: count === 1 ? base : `${base} (${count})`, mesh, subtype: partSource.subtype })
  }
  if (parts.length === 0) {
    throw new ThreeMfImportError(text('editor.import.three-mf-no-geometry'))
  }
  // Colour groups that no face uses are not colours of this model: BambuStudio offers its colour
  // dialog only when a face resolves to one (`standard_3mf_to_textured_meshes`), and so do we.
  const placed = recentreParts(scaleParts(parts, unitFactor))
  return mergeParts(colorGroups && !context.hasColor ? placed.map(withoutSourceColors) : placed)
}

/** A part as plain geometry, for a file whose colour resources nothing refers to. */
function withoutSourceColors(part: ImportedMeshPart): ImportedMeshPart {
  const { triangleCornerColors: _colors, sourceColorMode: _mode, ...mesh } = part.mesh
  return { ...part, mesh }
}

/**
 * Where the shared space's origin was in the file a component's mesh came from, in mm. Null when that
 * file is not known, and when the part is turned or scaled in the 3MF: its vertices no longer run
 * along the file's axes then, so no single offset describes them.
 */
function extractedMeshOffset({ sourceOffset, transform }: ExtractedPartSource, unitFactor: number): MeshPoint | null {
  const isMovedOnly = IDENTITY_TRANSFORM.slice(0, 9).every((value, index) => Math.abs((transform[index] ?? 0) - value) < 1e-6)
  if (!sourceOffset || !isMovedOnly) return null
  return {
    x: sourceOffset.x - (transform[9] ?? 0) * unitFactor,
    y: sourceOffset.y - (transform[10] ?? 0) * unitFactor,
    z: sourceOffset.z - (transform[11] ?? 0) * unitFactor
  }
}

/** Convert every part's positions to millimetres; a no-op at the 1.0 every Bambu project declares. */
function scaleParts(parts: ImportedMeshPart[], factor: number): ImportedMeshPart[] {
  if (factor === 1) return parts
  return parts.map((part) => ({
    ...part,
    mesh: {
      ...part.mesh,
      positions: part.mesh.positions.map((value) => value * factor),
      bounds: {
        min: { x: part.mesh.bounds.min.x * factor, y: part.mesh.bounds.min.y * factor, z: part.mesh.bounds.min.z * factor },
        max: { x: part.mesh.bounds.max.x * factor, y: part.mesh.bounds.max.y * factor, z: part.mesh.bounds.max.z * factor }
      }
    }
  }))
}

/**
 * Translate every part by ONE shared offset so the import's PRINTED footprint is centred on the XY
 * origin and rests on Z=0, preserving the parts' relative arrangement. The extracted meshes
 * otherwise carry the source file's plate-absolute coordinates, and the editor places an import by
 * its instance position assuming near-origin mesh coordinates (like a typical STL/STEP), without
 * this the import lands plate-offset-plus-spot, off the bed.
 *
 * The offset is measured from the printed geometry ALONE, then applied to every part including the
 * helper volumes (they must keep their position relative to the model they act on). Letting a
 * blocker into the measurement would shift the model sideways and, worse, a volume floating above
 * the part would set min-z and leave the model hovering off the bed.
 */
function recentreParts(parts: ImportedMeshPart[]): ImportedMeshPart[] {
  const printed = parts.filter((part) => !isNonRenderableThreeMfPartSubtype(part.subtype ?? null))
  const measured = printed.length > 0 ? printed : parts
  const merged = measured.length === 1 ? measured[0]!.mesh : mergeMeshes(measured.map((part) => part.mesh))
  const offsetX = (merged.bounds.min.x + merged.bounds.max.x) / 2
  const offsetY = (merged.bounds.min.y + merged.bounds.max.y) / 2
  const offsetZ = merged.bounds.min.z
  if (offsetX === 0 && offsetY === 0 && offsetZ === 0) return parts
  return parts.map((part) => {
    const positions = part.mesh.positions
    for (let i = 0; i + 2 < positions.length; i += 3) {
      positions[i]! -= offsetX
      positions[i + 1]! -= offsetY
      positions[i + 2]! -= offsetZ
    }
    const known = part.mesh.sourceOffset
    const sourceOffset = known ? { x: known.x + offsetX, y: known.y + offsetY, z: known.z + offsetZ } : null
    return { ...part, mesh: { ...part.mesh, bounds: computeBounds(positions), sourceOffset } }
  })
}

/**
 * Resolve which (entryPath, objectId, transform) tuples make up the import. Prefers the Bambu-aware
 * scene parse (plate assignment + part subtypes); falls back to a plain root-model build parse for
 * vanilla 3MFs without Bambu metadata.
 */
async function resolvePartSources(
  source: ThreeMfImportSource,
  objectId?: number
): Promise<{ sources: ExtractedPartSource[]; isVanilla: boolean }> {
  try {
    return { sources: await resolveSceneSources(source, objectId), isVanilla: false }
  } catch {
    // Missing/foreign Metadata (a vanilla 3MF): fall back to the root model's own build items.
    // A real read failure (corrupt ZIP) resurfaces from the fallback's own read, which is why a
    // source must throw for those and reserve `null` for a genuinely ABSENT entry. Swallowing them
    // into null reports a broken archive as "no importable model geometry".
    return { sources: await resolveVanillaSources(source, objectId), isVanilla: true }
  }
}

/**
 * The colour groups of a vanilla 3MF, or null when it has no colours to map.
 *
 * A file that already carries Bambu-style colour paint (an OrcaSlicer export, for one) is left
 * alone as BambuStudio leaves it: its colours are paint that a geometry import does not take over.
 */
async function readVanillaColorGroups(
  source: ThreeMfImportSource,
  sources: readonly ExtractedPartSource[],
  entryXmlCache: Map<string, string>
): Promise<ThreeMfColorGroups | null> {
  const xmls: string[] = []
  for (const entryPath of new Set(['3D/3dmodel.model', ...sources.map((part) => part.entryPath)])) {
    const xml = entryXmlCache.get(entryPath) ?? await source.readEntryText(entryPath)
    if (xml == null) continue
    entryXmlCache.set(entryPath, xml)
    xmls.push(xml)
  }
  if (xmls.some((xml) => /\spaint_color="/.test(xml))) return null
  const groups = parseThreeMfColorGroups(xmls)
  return hasThreeMfColors(groups) ? groups : null
}

async function resolveSceneSources(source: ThreeMfImportSource, objectId?: number): Promise<ExtractedPartSource[]> {
  const plateIndexes = await source.readPlateIndexes()
  for (const plateIndex of plateIndexes.length > 0 ? plateIndexes : [1]) {
    const scene = await source.readScene(plateIndex)
    if (objectId != null) {
      // Object-scoped (the Replace flow): the object's first instance, object-local, only the
      // component transforms apply, so the caller controls final placement.
      const instance = scene.instances.find((entry) => entry.objectId === objectId)
      if (!instance) continue
      return instance.parts.map((part) => ({
        entryPath: part.entryPath,
        objectId: part.componentObjectId,
        transform: part.transform,
        name: instance.name,
        subtype: part.subtype,
        sourceOffset: part.meshSource?.offset ?? null
      }))
    }
    // Whole-file: the first plate that has PRINTABLE parts, at plate-local placements. Helper
    // volumes ride along but can't qualify a plate on their own, a plate holding only aids has
    // nothing to import.
    const parts = scene.parts.map((part) => ({
      entryPath: part.entryPath,
      objectId: part.objectId,
      transform: part.transform,
      name: part.name,
      subtype: part.subtype,
      sourceOffset: part.meshSource?.offset ?? null
    }))
    if (parts.some((part) => !isNonRenderableThreeMfPartSubtype(part.subtype))) return parts
  }
  return []
}

async function resolveVanillaSources(source: ThreeMfImportSource, objectId?: number): Promise<ExtractedPartSource[]> {
  const rootXml = await source.readEntryText('3D/3dmodel.model')
  if (rootXml == null) return []
  const componentsByObjectId = parseRootModelComponents(rootXml)
  const buildTransforms = parseRootBuildItemTransforms(rootXml)
  const namesByObjectId = parseRootObjectNames(rootXml)

  const sources: ExtractedPartSource[] = []
  const pushObject = (rootObjectId: number, placement: readonly number[] | null) => {
    for (const component of componentsByObjectId.get(rootObjectId) ?? []) {
      sources.push({
        entryPath: component.entryPath,
        objectId: component.objectId,
        transform: placement ? composeThreeMfTransforms(placement, component.transform) : component.transform,
        name: namesByObjectId.get(rootObjectId) ?? null,
        // A vanilla (non-Bambu) 3MF has no volume types at all, everything is printed geometry.
        subtype: null,
        // Its meshes have the coordinates their own file gave them.
        sourceOffset: { x: 0, y: 0, z: 0 }
      })
    }
  }
  if (objectId != null) {
    // Object-local, mirroring the scene path's Replace semantics.
    if (componentsByObjectId.has(objectId)) pushObject(objectId, null)
    return sources
  }
  for (const [rootObjectId, transforms] of buildTransforms) {
    for (const transform of transforms) pushObject(rootObjectId, transform)
  }
  // A build-less (or empty-build) file still has geometry worth importing: fall back to every
  // mesh-bearing object at its authored coordinates.
  if (sources.length === 0) {
    for (const rootObjectId of componentsByObjectId.keys()) pushObject(rootObjectId, IDENTITY_TRANSFORM)
  }
  return sources
}

/** `<object id>` → `name` attribute from a model entry (vanilla 3MFs name objects inline). */
function parseRootObjectNames(xml: string): Map<number, string> {
  const out = new Map<number, string>()
  for (const match of xml.matchAll(/<object\b([^>]*)>/g)) {
    const attrs = match[1] ?? ''
    const id = Number.parseInt(/\bid="(\d+)"/.exec(attrs)?.[1] ?? '', 10)
    const name = /\bname="([^"]*)"/.exec(attrs)?.[1]
    if (Number.isInteger(id) && id > 0 && name) out.set(id, decodeXmlEntities(name))
  }
  return out
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

interface MeshExtractContext {
  source: ThreeMfImportSource
  entryXmlCache: Map<string, string>
  /** Set for a vanilla file with colours; every mesh then carries its triangle-corner colours. */
  colorGroups: ThreeMfColorGroups | null
  /** Set once any face of any mesh resolves to a colour of the file rather than the grey default. */
  hasColor: boolean
}

/**
 * Read one object's mesh from a model entry, recursing through `<component>` references (a sub-entry
 * object may itself be an assembly) and baking `transform` into the vertices. Returns null when the
 * object cannot be found: the part is skipped rather than failing the whole import, matching how
 * the scene renderer tolerates dangling references.
 */
async function extractComponentMesh(
  context: MeshExtractContext,
  entryPath: string,
  objectId: number,
  transform: readonly number[],
  depth: number
): Promise<ImportedMesh | null> {
  const { source, entryXmlCache, colorGroups } = context
  if (depth > MAX_COMPONENT_DEPTH) return null
  let xml = entryXmlCache.get(entryPath)
  if (xml == null) {
    const entryText = await source.readEntryText(entryPath)
    if (entryText == null) return null
    xml = entryText
    entryXmlCache.set(entryPath, xml)
  }
  const found = findObjectBlock(xml, objectId)
  if (!found) return null
  const { block } = found

  const meshXml = /<mesh\b[^>]*>[\s\S]*?<\/mesh>/.exec(block)?.[0]
  if (meshXml) {
    const mesh = parseMeshXml(meshXml, transform, colorGroups ? { groups: colorGroups, objectAttrs: found.attrs } : null)
    if (mesh?.hasColor) context.hasColor = true
    return mesh?.mesh ?? null
  }

  // No inline mesh: resolve the object's own components (nested assembly).
  const collected: ImportedMesh[] = []
  for (const match of block.matchAll(/<component\b([^>]*)\/>/g)) {
    const attrs = match[1] ?? ''
    const childEntry = (/(?:\bp:path|\bpath)="([^"]*)"/.exec(attrs)?.[1] ?? '').replace(/^\/+/, '') || entryPath
    const childId = Number.parseInt(/\bobjectid="(\d+)"/.exec(attrs)?.[1] ?? '', 10)
    if (!Number.isInteger(childId) || childId <= 0) continue
    const childTransformAttr = /\btransform="([^"]*)"/.exec(attrs)?.[1]
    const childTransform = childTransformAttr ? parseTransformNumbers(childTransformAttr) : null
    const composed = childTransform ? composeThreeMfTransforms(transform, childTransform) : [...transform]
    const child = await extractComponentMesh(context, childEntry, childId, composed, depth + 1)
    if (child) collected.push(child)
  }
  if (collected.length === 0) return null
  if (collected.length === 1) return collected[0]!
  return mergeMeshes(collected)
}

/** Locate the `<object id="N">…</object>` block for exactly `objectId`. */
function findObjectBlock(xml: string, objectId: number): { attrs: string; block: string } | null {
  for (const match of xml.matchAll(/<object\b([^>]*)>[\s\S]*?<\/object>/g)) {
    const id = Number.parseInt(/\bid="(\d+)"/.exec(match[1] ?? '')?.[1] ?? '', 10)
    if (id === objectId) return { attrs: match[1] ?? '', block: match[0] }
  }
  return null
}

function parseTransformNumbers(value: string): number[] | null {
  const numbers = value.trim().split(/\s+/).map((part) => Number.parseFloat(part))
  if (numbers.length !== 12 || numbers.some((entry) => !Number.isFinite(entry))) return null
  return numbers
}

const VERTEX_TAG_PATTERN = /<vertex\s+x="([^"]*)"\s+y="([^"]*)"\s+z="([^"]*)"\s*\/>/g
const TRIANGLE_TAG_PATTERN = /<triangle\b([^>]*)\/>/g

/**
 * Parse a `<mesh>` block's vertices/triangles, baking `transform` into the positions.
 *
 * @param colors When set, each kept triangle's corner colours are read into the sidecar.
 */
function parseMeshXml(
  meshXml: string,
  transform: readonly number[],
  colors: { groups: ThreeMfColorGroups; objectAttrs: string } | null
): { mesh: ImportedMesh; hasColor: boolean } | null {
  const verticesXml = /<vertices>([\s\S]*?)<\/vertices>/.exec(meshXml)?.[1]
  const trianglesXml = /<triangles>([\s\S]*?)<\/triangles>/.exec(meshXml)?.[1]
  if (verticesXml == null || trianglesXml == null) return null

  const [t0, t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11] = [
    transform[0] ?? 1, transform[1] ?? 0, transform[2] ?? 0,
    transform[3] ?? 0, transform[4] ?? 1, transform[5] ?? 0,
    transform[6] ?? 0, transform[7] ?? 0, transform[8] ?? 1,
    transform[9] ?? 0, transform[10] ?? 0, transform[11] ?? 0
  ]
  const positions: number[] = []
  VERTEX_TAG_PATTERN.lastIndex = 0
  let vertexMatch: RegExpExecArray | null
  while ((vertexMatch = VERTEX_TAG_PATTERN.exec(verticesXml)) !== null) {
    const x = Number.parseFloat(vertexMatch[1] ?? '')
    const y = Number.parseFloat(vertexMatch[2] ?? '')
    const z = Number.parseFloat(vertexMatch[3] ?? '')
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    // 12-element 3MF transform: column-major 3x3 basis then translation.
    positions.push(
      t0 * x + t3 * y + t6 * z + t9,
      t1 * x + t4 * y + t7 * z + t10,
      t2 * x + t5 * y + t8 * z + t11
    )
  }
  const vertexCount = positions.length / 3
  if (vertexCount === 0) return null

  const indices: number[] = []
  // Only a mesh whose triangles name properties needs their attribute text kept for the colours.
  const hasTriangleProperties = colors !== null && /\sp(?:id|1)="/.test(trianglesXml)
  const coloredAttrs: string[] = []
  TRIANGLE_TAG_PATTERN.lastIndex = 0
  let triangleMatch: RegExpExecArray | null
  while ((triangleMatch = TRIANGLE_TAG_PATTERN.exec(trianglesXml)) !== null) {
    const attrs = triangleMatch[1] ?? ''
    const v1 = Number.parseInt(/\bv1="(\d+)"/.exec(attrs)?.[1] ?? '', 10)
    const v2 = Number.parseInt(/\bv2="(\d+)"/.exec(attrs)?.[1] ?? '', 10)
    const v3 = Number.parseInt(/\bv3="(\d+)"/.exec(attrs)?.[1] ?? '', 10)
    if (![v1, v2, v3].every((index) => Number.isInteger(index) && index >= 0 && index < vertexCount)) continue
    indices.push(v1, v2, v3)
    if (hasTriangleProperties) coloredAttrs.push(attrs)
  }
  if (indices.length === 0) return null
  const geometry = { positions, indices, bounds: computeBounds(positions) }
  if (!colors) return { mesh: geometry, hasColor: false }

  const meshColors = readThreeMfMeshColors(
    colors.groups, indices.length / 3, hasTriangleProperties ? coloredAttrs : null, colors.objectAttrs
  )
  return {
    mesh: { ...geometry, triangleCornerColors: meshColors.bytes, sourceColorMode: 'material' as const },
    hasColor: meshColors.hasColor
  }
}

function computeBounds(positions: number[]): ImportedMesh['bounds'] {
  const min = { x: Infinity, y: Infinity, z: Infinity }
  const max = { x: -Infinity, y: -Infinity, z: -Infinity }
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i]!
    const y = positions[i + 1]!
    const z = positions[i + 2]!
    if (x < min.x) min.x = x
    if (y < min.y) min.y = y
    if (z < min.z) min.z = z
    if (x > max.x) max.x = x
    if (y > max.y) max.y = y
    if (z > max.z) max.z = z
  }
  return { min, max }
}

function mergeMeshes(meshes: ImportedMesh[]): ImportedMesh {
  const positions: number[] = []
  const indices: number[] = []
  // Colours are read for every mesh of a file or for none, so one mesh answers for them all.
  const isColored = meshes[0]?.triangleCornerColors != null
  const triangleCornerColors = new Uint8Array(isColored ? meshes.reduce((sum, mesh) => sum + mesh.indices.length, 0) * 4 : 0)
  for (const mesh of meshes) {
    const offset = positions.length / 3
    if (mesh.triangleCornerColors) triangleCornerColors.set(mesh.triangleCornerColors, indices.length * 4)
    // Element-wise (not spread): spreading a multi-million-entry array overflows the stack.
    for (const position of mesh.positions) positions.push(position)
    for (const index of mesh.indices) indices.push(index + offset)
  }
  return {
    positions,
    indices,
    bounds: computeBounds(positions),
    ...(isColored ? { triangleCornerColors, sourceColorMode: 'material' as const } : {})
  }
}

/**
 * Fold the parts into the staged import's shape: a merged mesh plus (when there is more than one
 * solid) the per-part list the editor renders and the bake writes as `<component>` parts.
 *
 * The merged mesh is PRINTED geometry only, it feeds bounds, the triangle count, the thumbnail,
 * and the single-solid render path, none of which may show or be inflated by an aid. A lone printed
 * solid therefore still keeps a parts list whenever a helper volume rides with it; collapsing to the
 * bare merged mesh (the single-part shortcut) would drop the aid entirely.
 */
function mergeParts(parts: ImportedMeshPart[]): ImportedMesh {
  if (parts.length === 1) return parts[0]!.mesh
  const printed = parts.filter((part) => !isNonRenderableThreeMfPartSubtype(part.subtype ?? null))
  const measured = printed.length > 0 ? printed : parts
  const merged = measured.length === 1 ? measured[0]!.mesh : mergeMeshes(measured.map((part) => part.mesh))
  // Several meshes from several places in their files have no one offset; each part states its own.
  return { ...merged, parts, sourceOffset: measured.length === 1 ? merged.sourceOffset : null }
}
