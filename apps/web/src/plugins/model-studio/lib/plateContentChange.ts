/**
 * Which plates look different in two states of the project, for redrawing their thumbnails.
 *
 * Compares values, not object identity: undo restores a copy of the whole scene, in which every
 * record is new although most plates are as they were. Only what a thumbnail shows counts: the
 * bed, the models on the plate, and the session edits that change an object's geometry or colours.
 * A plate's name, settings and prime tower are not drawn on its tile.
 */
import { deepEqual } from '@printstream/shared'
import { addedPartHostId, addedPartPaintKey, effectiveAddedParts, type EditorPlate, type EditorState } from './editorModel'

/** The session maps that change how an object looks. Keyed by host id, or by `<host id>:<part>`. */
const DRAWN_OBJECT_EDITS = [
  'removedParts', 'partMeshReplacements', 'partTypeChanges', 'colorPaint', 'supportPaint', 'seamPaint', 'fuzzyPaint'
] as const

const bufferIds = new WeakMap<Float32Array, number>()
let lastBufferId = 0
/**
 * A number standing for a vertex buffer. Buffers are replaced, never written into, and snapshots
 * share them, so the same one is the same geometry and comparing millions of numbers is not needed.
 */
function bufferId(buffer: Float32Array): number {
  const known = bufferIds.get(buffer)
  if (known !== undefined) return known
  lastBufferId += 1
  bufferIds.set(buffer, lastBufferId)
  return lastBufferId
}

/** Everything a plate's thumbnail is drawn from, as plain values. */
function drawnContent(state: EditorState, plate: EditorPlate): unknown {
  const owners = new Set<string>()
  for (const instance of plate.instances) {
    const hostId = addedPartHostId(instance)
    if (hostId != null) owners.add(String(hostId))
    for (const part of effectiveAddedParts(state, instance)) owners.add(addedPartPaintKey(part.importId))
  }
  const belongsToPlate = (key: string): boolean => owners.has(key) || owners.has(key.split(':')[0]!)

  const edits = DRAWN_OBJECT_EDITS.map((name) =>
    Object.fromEntries(Object.entries(state[name] ?? {}).filter(([key]) => belongsToPlate(key))))
  const addedParts = plate.instances.map((instance) =>
    effectiveAddedParts(state, instance).map((part) => ({ ...part, soup: bufferId(part.soup) })))
  return { bed: plate.bed, instances: plate.instances, addedParts, edits }
}

/** The `plateId`s of the plates in `after` that are new or look different from `before`. */
export function platesWithChangedContent(before: EditorState | null, after: EditorState): number[] {
  const previous = new Map(before?.plates.map((plate) => [plate.plateId, plate]))
  return after.plates
    .filter((plate) => {
      const was = previous.get(plate.plateId)
      return !was || !deepEqual(drawnContent(before!, was), drawnContent(after, plate))
    })
    .map((plate) => plate.plateId)
}
