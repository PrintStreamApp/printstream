/**
 * `Metadata/brim_ear_points.txt`: the brim ears a user placed by hand.
 *
 * Everywhere else in PrintStream an ear's position is in the OBJECT's own coordinates, as the root
 * model writes them. The file is not always in those. When an object has one part, BambuStudio
 * moves the object's origin to the middle of that part as it loads (`bbs_3mf.cpp`, "If instances
 * contain a single volume, the volume offset should be 0,0,0"), and reads the ears from there.
 * Studio's own meshes are already centred, so it never notices. Ours are not: an ear at the foot of
 * a 20 mm box then counts as 10 mm up, and `make_brim_ears` leaves out every ear above the bed.
 * So an ear is written from that middle, and this module is the only place that converts.
 *
 * The header records each origin it wrote from (`origins=<ordinal>:<x>,<y>,<z>;...`), so the file
 * reads back without its meshes, and a file saved before this, which has none, still opens with
 * its ears where they were placed. The engines read the header with `std::stoi`, which stops at the
 * space after the version. The version stays 0 (four numbers an ear) because every engine reads it.
 */
import type { SceneEditObjectBrimEars } from '../slicing.js'
import { parseAttrs } from './index-parser.js'
import { parseRootModelComponents, parseRootModelObjectIdOrder, type ThreeMfRootComponent } from './scene-parser.js'
import { parseTextInfo } from './text-info.js'

/** Archive entry BambuStudio/Orca use for manual brim ears. */
export const BRIM_EAR_POINTS_ENTRY = 'Metadata/brim_ear_points.txt'

/** The header BambuStudio puts on the file, whose number says how many values an ear has. */
const VERSION_PREFIX = 'brim_points_format_version='

/** The only vertex shape BambuStudio and PrintStream write. */
const VERTEX_TAG_PATTERN = /<vertex\s+x="([^"]*)"\s+y="([^"]*)"\s+z="([^"]*)"\s*\/>/g

export interface BrimEarOrigin { x: number; y: number; z: number }

type BrimEarsByObjectId = Map<number, Array<BrimEarOrigin & { radius: number }>>

const NO_SHIFT: BrimEarOrigin = { x: 0, y: 0, z: 0 }

/** Move a point by a 3MF transform (row-vector convention, translation in the last three numbers). */
function transformPoint(point: BrimEarOrigin, matrix: readonly number[]): BrimEarOrigin {
  const axis = (column: number): number =>
    point.x * matrix[column]! + point.y * matrix[3 + column]! + point.z * matrix[6 + column]! + matrix[9 + column]!
  return { x: axis(0), y: axis(1), z: axis(2) }
}

/** The number in the header, or 0 when the file has none. */
function formatVersion(header: string | undefined): number {
  return Number.parseInt(header?.slice(VERSION_PREFIX.length) ?? '0', 10)
}

/** Whether the ears may name the part they sit on, which only BambuStudio's own format does. */
export function brimEarsNameParts(text: string): boolean {
  return text.startsWith(VERSION_PREFIX) && formatVersion(text.split('\n', 1)[0]) >= 1
}

/** Read the origins {@link serializeBrimEarPoints} recorded, keyed by object ordinal. */
function parseOrigins(header: string | undefined): Map<number, BrimEarOrigin> {
  const origins = new Map<number, BrimEarOrigin>()
  const recorded = /\borigins=(\S+)/.exec(header ?? '')?.[1] ?? ''
  for (const entry of recorded.split(';')) {
    const [ordinal, position = ''] = entry.split(':')
    const [x, y, z] = position.split(',').map(Number.parseFloat)
    if (![x, y, z].every(Number.isFinite)) continue
    origins.set(Number.parseInt(ordinal ?? '', 10), { x: x!, y: y!, z: z! })
  }
  return origins
}

/**
 * Parse the file (`object_id=<1-based ordinal>|<ear> <ear> ...` per line) into a map keyed by the
 * ROOT 3MF object id, in object coordinates.
 *
 * An ear is `x y z radius` in format 0 and `x y z radius part` in format 1, which BambuStudio
 * writes. A part of zero or more means the position is in that part's own coordinates, so it is
 * moved into the object's here; -1 means it already is.
 */
export function parseBrimEarPoints(text: string | null, rootModelXml: string): BrimEarsByObjectId {
  const out: BrimEarsByObjectId = new Map()
  if (!text) return out
  const orderedObjectIds = parseRootModelObjectIdOrder(rootModelXml)
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  const header = lines[0]?.startsWith(VERSION_PREFIX) ? lines.shift() : undefined
  const valuesPerEar = formatVersion(header) >= 1 ? 5 : 4
  const origins = parseOrigins(header)
  const componentsByObjectId = parseRootModelComponents(rootModelXml)

  for (const line of lines) {
    const match = /^object_id=(\d+)\|(.*)$/.exec(line)
    if (!match) continue
    const ordinal = Number.parseInt(match[1] ?? '', 10)
    const objectId = orderedObjectIds[ordinal - 1]
    if (!objectId) continue

    const origin = origins.get(ordinal) ?? NO_SHIFT
    const values = (match[2] ?? '').split(/\s+/).map((value) => Number.parseFloat(value))
    const points: Array<BrimEarOrigin & { radius: number }> = []
    for (let i = 0; i + 3 < values.length; i += valuesPerEar) {
      const [x, y, z, radius] = [values[i]!, values[i + 1]!, values[i + 2]!, values[i + 3]!]
      if (![x, y, z, radius].every((value) => Number.isFinite(value))) continue
      const partIndex = valuesPerEar === 5 ? values[i + 4] ?? -1 : -1
      const partTransform = componentsByObjectId.get(objectId)?.[partIndex]?.transform
      const position = partTransform
        ? transformPoint({ x, y, z }, partTransform)
        : { x: x + origin.x, y: y + origin.y, z: z + origin.z }
      points.push({ ...position, radius })
    }
    if (points.length > 0) out.set(objectId, points)
  }
  return out
}

/** The middle of one mesh object's box in its own coordinates, or null when the entry has no such mesh. */
function meshCentre(modelXml: string, objectId: number): BrimEarOrigin | null {
  for (const match of modelXml.matchAll(/<object\b([^>]*)>/g)) {
    if (Number.parseInt(parseAttrs(match[1] ?? '').id ?? '', 10) !== objectId) continue
    const end = modelXml.indexOf('</object>', match.index)
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (const vertex of modelXml.slice(match.index, end < 0 ? undefined : end).matchAll(VERTEX_TAG_PATTERN)) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = Number.parseFloat(vertex[axis + 1]!)
        min[axis] = Math.min(min[axis]!, value)
        max[axis] = Math.max(max[axis]!, value)
      }
    }
    const [x, y, z] = min.map((value, axis) => (value + max[axis]!) / 2)
    return [x, y, z].every(Number.isFinite) ? { x: x!, y: y!, z: z! } : null
  }
  return null
}

/** Whether an object is a text. BambuStudio leaves a text's mesh where it is (`is_text`), so its origin stays too. */
function isTextObject(modelSettingsXml: string, objectId: number): boolean {
  const block = new RegExp(`<object\\s[^>]*\\bid="${objectId}"[^>]*>[\\s\\S]*?</object>`).exec(modelSettingsXml)?.[0] ?? ''
  const record = /<text_info\b[^>]*>/.exec(block)?.[0]
  return record !== undefined && Boolean(parseTextInfo(record)?.text)
}

/** Where a bake's origins come from: the documents it writes and the meshes they point at. */
export interface BrimEarOriginSource {
  modelXml: string
  modelSettingsXml: string
  /** The text of a sub-model entry, or undefined when it is not at hand. */
  subModelXml: (entryPath: string) => string | undefined
  /** The middle of a mesh this bake replaces, which the entry's text does not show yet. */
  replacedMeshCentre?: (component: ThreeMfRootComponent) => BrimEarOrigin | undefined
}

/**
 * Where BambuStudio will put an object's origin, in the coordinates the root model gives it. Zero for
 * an object of several parts, for a text, and when the mesh is not at hand.
 */
export function brimEarOrigin(source: BrimEarOriginSource, objectId: number): BrimEarOrigin {
  const components = parseRootModelComponents(source.modelXml).get(objectId) ?? []
  const [part] = components
  if (!part || components.length > 1 || isTextObject(source.modelSettingsXml, objectId)) return NO_SHIFT

  const entryXml = part.entryPath === '3D/3dmodel.model' ? source.modelXml : source.subModelXml(part.entryPath)
  const centre = source.replacedMeshCentre?.(part) ?? (entryXml ? meshCentre(entryXml, part.objectId) : null)
  return centre ? transformPoint(centre, part.transform) : NO_SHIFT
}

/**
 * Serialize ears given in object coordinates: a header, then one `object_id=<1-based root-object
 * ordinal>|x y z r ...` line per object with ears. Returns '' when nothing serializes, which clears
 * the file.
 *
 * @param originOf where BambuStudio will put the object's origin ({@link brimEarOrigin}).
 */
export function serializeBrimEarPoints(
  brimEars: readonly SceneEditObjectBrimEars[],
  modelXml: string,
  originOf: (objectId: number) => BrimEarOrigin = () => NO_SHIFT
): string {
  const ordinalByObjectId = new Map<number, number>()
  parseRootModelObjectIdOrder(modelXml).forEach((id, index) => {
    if (!ordinalByObjectId.has(id)) ordinalByObjectId.set(id, index + 1)
  })

  const lines: string[] = []
  const origins: string[] = []
  for (const entry of brimEars) {
    const ordinal = ordinalByObjectId.get(entry.objectId)
    if (!ordinal || entry.points.length === 0) continue
    const origin = originOf(entry.objectId)
    const points = entry.points
      .map((point) => [point.x - origin.x, point.y - origin.y, point.z - origin.z, point.radius].map((value) => value.toFixed(6)).join(' '))
      .join(' ')
    lines.push(`object_id=${ordinal}|${points}`)
    if (origin.x !== 0 || origin.y !== 0 || origin.z !== 0) {
      origins.push(`${ordinal}:${[origin.x, origin.y, origin.z].map((value) => value.toFixed(6)).join(',')}`)
    }
  }
  if (lines.length === 0) return ''
  const recorded = origins.length > 0 ? ` origins=${origins.join(';')}` : ''
  return `${VERSION_PREFIX}0${recorded}\n${lines.join('\n')}\n`
}
