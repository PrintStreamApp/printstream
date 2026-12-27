/**
 * Where a part's mesh came from: the model file, and where the part's own origin was in that file.
 *
 * An imported mesh is moved to sit on its own middle, so on its own it no longer says where its file
 * drew it. That place is what lines a revised file up with the part it replaces: a tab added on one
 * side must grow out of that side, not shift the whole part half a tab over. BambuStudio keeps the
 * same record as `ModelVolume::source` and writes it as `source_*` metadata of the `<part>`
 * (`bbs_3mf.cpp:8771`), so a file saved here can be continued there and the other way around.
 *
 * It is a fact about the mesh's coordinates. Whatever moves a mesh's origin has to move the record
 * with it ({@link shiftedMeshSource}), and whatever makes a new shape has to drop it.
 */
import { decodeXmlAttributeValue, escapeXmlAttribute } from './xml-write.js'

export interface MeshPoint {
  x: number
  y: number
  z: number
}

export interface MeshSource {
  /** Name of the file. BambuStudio reads the offset back from a save only when there is one. */
  file: string
  /** Coordinates in that file, in mm, of the mesh's own origin. */
  offset: MeshPoint
}

/** The longest file name kept. BambuStudio can be set to save whole paths, hence more than a name's 255. */
export const MAX_MESH_SOURCE_FILE_LENGTH = 1024

/** The record after the mesh's origin moved to `shift`, given in the mesh's old coordinates. */
export function shiftedMeshSource(source: MeshSource, shift: MeshPoint): MeshSource {
  const { offset } = source
  return { ...source, offset: { x: offset.x + shift.x, y: offset.y + shift.y, z: offset.z + shift.z } }
}

/**
 * Read the record of one `<part>` block, or null when it has none that can be relied on.
 *
 * A part converted from inches or metres states its offset in the file's unit while its mesh is in
 * mm, so the two cannot be compared.
 */
export function readMeshSource(partXml: string): MeshSource | null {
  const values = new Map<string, string>()
  for (const match of partXml.matchAll(/<metadata\s+key="(source_[a-z_]+)"\s+value="([^"]*)"\s*\/>/g)) {
    values.set(match[1]!, decodeXmlAttributeValue(match[2]!))
  }
  if (values.get('source_in_inches') === '1' || values.get('source_in_meters') === '1') return null

  const file = values.get('source_file')?.trim()
  const [x, y, z] = ['x', 'y', 'z'].map((axis) => Number.parseFloat(values.get(`source_offset_${axis}`) ?? ''))
  if (!file || file.length > MAX_MESH_SOURCE_FILE_LENGTH) return null
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
  return { file, offset: { x: x!, y: y!, z: z! } }
}

/** The record as `<metadata>` lines for a `<part>`, without indentation. Empty when there is none. */
export function meshSourceMetadata(source: MeshSource | undefined): string[] {
  if (!source) return []
  const entries: Array<[string, string]> = [
    ['source_file', source.file],
    ['source_offset_x', formatOffset(source.offset.x)],
    ['source_offset_y', formatOffset(source.offset.y)],
    ['source_offset_z', formatOffset(source.offset.z)]
  ]
  return entries.map(([key, value]) => `<metadata key="${key}" value="${escapeXmlAttribute(value)}"/>`)
}

/** To a millionth of a mm, which also keeps an exponent and a negative zero out of the file. */
function formatOffset(value: number): string {
  return String(Number(value.toFixed(6)) || 0)
}
