/**
 * Moves selected parts out of an object into a new object of their own (BambuStudio's "Split as New
 * Object", `ObjectList::sub_merge`).
 *
 * The new object starts as an independent copy of the source, then each side loses the parts the
 * other keeps. Going through the copy is what carries paint, part settings, part types, materials,
 * placement and editable text along; merging the selected meshes into one would lose all of them.
 *
 * Every placed copy of the source shares its parts, so they all lose the moved ones, and one new
 * object appears where the chosen copy stands.
 */
import { canonicalThreeMfPartSubtype, isNonRenderableThreeMfPartSubtype,
  threeMfPartSubtypeCarriesFilament } from '@printstream/shared'
import { addedPartHostId, bodyPartSubtype, duplicateInstance, effectiveAddedParts, effectiveBrimEars,
  effectivePartFilamentId, makeInstanceIndependent, partSlotKey, placeInstanceAt, raiseInstance, withRemovedParts,
  type EditorAddedPart, type EditorBrimEar, type EditorInstance, type EditorState } from './editorModel'
import { withoutBody } from './objectVolumes'
import type { PartMember } from './selectionModel'

/** A part selection in the three forms the editor stores parts in. */
interface SelectedParts {
  body: boolean
  baked: ReadonlySet<number>
  added: ReadonlySet<string>
}

function readSelection(members: readonly PartMember[]): SelectedParts {
  return {
    body: members.some((member) => member.kind === 'body'),
    baked: new Set(members.flatMap((member) => member.kind === 'baked' ? [member.partIndex] : [])),
    added: new Set(members.flatMap((member) => member.kind === 'added' ? [member.key] : []))
  }
}

/** Whether the object keeps a body mesh that its part list does not describe. */
function hasBody(instance: EditorInstance): boolean {
  return instance.parts.length === 0 && !instance.bodyRemoved
}

function isPrinted(subtype: string | null | undefined): boolean {
  return !isNonRenderableThreeMfPartSubtype(canonicalThreeMfPartSubtype(subtype ?? null))
}

/** Whether this object is one piece of a cut, whose link to the other pieces a split would break. */
export function belongsToCut(state: EditorState, instance: EditorInstance): boolean {
  if (instance.cutId != null) return true
  const { source } = instance
  return source.kind === 'import'
    && (state.cutGroups ?? []).some((group) => group.importIds.includes(source.importId))
}

/**
 * Whether the selection can become its own object. As in BambuStudio, the parts that move and the
 * parts that stay must each include something that prints, and pieces of a cut are left alone.
 */
export function canSplitPartsToObject(
  state: EditorState | null,
  instance: EditorInstance | undefined,
  members: readonly PartMember[]
): boolean {
  if (!state || !instance || addedPartHostId(instance) == null || belongsToCut(state, instance)) return false

  const selected = readSelection(members)
  const printed = [
    ...(hasBody(instance) && isPrinted(bodyPartSubtype(state, instance)) ? [selected.body] : []),
    ...instance.parts.filter((part) => isPrinted(part.subtype)).map((part) => selected.baked.has(part.partIndex)),
    ...effectiveAddedParts(state, instance).filter((part) => isPrinted(part.subtype))
      .map((part) => selected.added.has(part.key))
  ]
  return printed.includes(true) && printed.includes(false)
}

export interface SplitPartsRequest {
  instance: EditorInstance
  members: readonly PartMember[]
  /** Name for a new object made of several parts; a single part keeps its own name. */
  groupName: string
  /** An import of the new object's own, required when the source is an unsaved import. */
  importCopy?: { importId: string; meshUrl: string }
  /** How far to lower the new object so that it rests on the bed, in mm. Negative raises it. */
  dropBy: number
  /** Whether an ear belongs to a part that moves. Ears are stored per object, not per part. */
  earMoves: (ear: EditorBrimEar) => boolean
}

/** The name of the only selected part, or the group name when there are several or it has none. */
function splitObjectName(request: SplitPartsRequest, sourceAdded: readonly EditorAddedPart[]): string {
  const { instance, members, groupName } = request
  const [member] = members
  if (members.length !== 1 || !member) return groupName
  if (member.kind === 'body') return instance.name || groupName
  if (member.kind === 'added') return sourceAdded.find((part) => part.key === member.key)?.name || groupName
  return instance.parts.find((part) => part.partIndex === member.partIndex)?.name || groupName
}

/**
 * Give the new object the lowest material its parts use, as BambuStudio does.
 *
 * A part without a material of its own inherits the object's, so changing the object's would
 * recolour it. Such parts first get the material they were already printing in.
 */
function assignObjectFilament(target: EditorInstance, added: EditorAddedPart[]): void {
  // The body prints in the object's own material, which therefore cannot change under it.
  if (hasBody(target)) return

  const inherited = target.filamentId
  const used = [...target.parts, ...added]
    .map((part) => effectivePartFilamentId(part, inherited))
    .filter((id): id is number => id != null)
  if (used.length === 0) return

  const lowest = Math.min(...used)
  if (lowest === inherited) return
  for (const part of [...target.parts, ...added]) {
    if (part.filamentId == null && threeMfPartSubtypeCarriesFilament(part.subtype ?? null)) {
      part.filamentId = inherited
    }
  }
  target.filamentId = lowest
}

/**
 * Split the selection off and return the new state with the new instance, or null when the
 * selection cannot be split.
 *
 * Writes into `state`'s object-level maps in place, like the other copy actions, so the caller
 * records its undo step first.
 */
export function splitPartsToObject(
  state: EditorState,
  request: SplitPartsRequest
): { state: EditorState; instance: EditorInstance } | null {
  const { instance: source, members } = request
  const sourceId = addedPartHostId(source)
  if (sourceId == null || !canSplitPartsToObject(state, source, members)) return null
  if (source.source.kind === 'import' && !request.importCopy) return null

  const selected = readSelection(members)
  const sourceAdded = effectiveAddedParts(state, source)
  const sourceEars = effectiveBrimEars(state, source)
  const sourceHasBody = hasBody(source)

  // 1. The whole object again, in the same place, sharing nothing with the source.
  const moved = duplicateInstance(source)
  placeInstanceAt(moved, source.position.x, source.position.y)
  makeInstanceIndependent(state, moved)
  const movedId = addedPartHostId(moved)!
  if (moved.source.kind === 'import' && request.importCopy) {
    moved.source = { ...moved.source, ...request.importCopy }
    // The new import is plain geometry, so the solids' types have to be stated again.
    for (const part of moved.parts) {
      if (part.subtype == null) continue
      state.partTypeChanges ??= {}
      state.partTypeChanges[partSlotKey(movedId, part.partIndex)] ??= canonicalThreeMfPartSubtype(part.subtype)
    }
  }
  moved.name = splitObjectName(request, sourceAdded)
  moved.nameOverridden = true
  raiseInstance(moved, -request.dropBy)

  // 2. Added parts. A moved part keeps its own staged mesh, which its paint is stored against, so
  // the copy made above is swapped for the original's import rather than staged again.
  const movedAdded = (state.addedParts?.[movedId] ?? [])
    .filter((_part, index) => selected.added.has(sourceAdded[index]!.key))
  if (state.addedParts) {
    state.addedParts[movedId] = movedAdded
    state.addedParts[sourceId] = sourceAdded.filter((part) => !selected.added.has(part.key))
  }

  // 3. The body, with the text or artwork record that describes it.
  const bodySelected = sourceHasBody && selected.body
  if (sourceHasBody && !bodySelected) {
    moved.bodyRemoved = true
    delete moved.textInfo
    delete moved.svgPart
    delete moved.svgOrigin
    delete moved.meshSource
  }

  // 4. Object-level extras. BambuStudio carries ears with their part and starts the new object
  // without height ranges or variable layer heights, which were measured on the whole object.
  if (sourceEars.length > 0) {
    state.brimEars ??= {}
    state.brimEars[movedId] = sourceEars.filter(request.earMoves)
    state.brimEars[sourceId] = sourceEars.filter((ear) => !request.earMoves(ear))
  }
  delete moved.heightRanges
  delete moved.layerHeightProfile
  delete state.heightRanges?.[movedId]
  delete state.layerHeightProfiles?.[movedId]

  // 5. Place the new object beside its source, then take the complementary parts from each.
  const keptBaked = new Set(source.parts.map((part) => part.partIndex).filter((index) => !selected.baked.has(index)))
  let next: EditorState = {
    ...state,
    plates: state.plates.map((plate) => ({
      ...plate,
      instances: plate.instances.flatMap((item) => {
        const kept = bodySelected && addedPartHostId(item) === sourceId ? withoutBody(item) : item
        return item.key === source.key ? [kept, moved] : [kept]
      })
    }))
  }
  // Both sides are known to keep printed geometry, so the removal's own check is answered here.
  next = withRemovedParts(next, sourceId, selected.baked, 1) ?? next
  next = withRemovedParts(next, movedId, keptBaked, 1) ?? next

  const instance = next.plates.flatMap((plate) => plate.instances).find((item) => item.key === moved.key)!
  assignObjectFilament(instance, movedAdded)
  return { state: next, instance }
}
