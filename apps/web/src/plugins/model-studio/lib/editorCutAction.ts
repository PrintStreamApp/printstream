/**
 * Owns one Cut gesture from safety preflight through staging and the plate swap. Every imported
 * half, connector, and carried volume is staged before the single history checkpoint; the plate
 * and added parts then change in one state update so Undo restores the original together.
 */
import { joinSentences, tr } from '../../../localization/i18n'
import type { Dispatch, SetStateAction } from 'react'
import * as THREE from 'three'
import { toast } from '../../../lib/toast'
import { collectPaintSources, instanceFilamentId, joinSourceSoups, withMeshPaint, type FilamentResolver } from './paintSources'
import type { CutConnector } from './cutConnectors'
import { nextInstanceKey, addedPartHostId, supportPaintKey, type EditorInstance, type EditorState } from './editorModel'
import type { EditorImportStore } from './editorImportStore'
import type { CancellableRunContext } from '../useCancellableRun'
import { prepareEditorCut } from './editorCutPreparation'
import { stageCutDowelPins, stageCutHalf, type CutHelperVolume } from './editorCutStaging'
import { placeCutReplacementInstances, prepareCutCommit } from './editorCutCommit'
import type { MeshBooleanProgressListener } from './meshBooleanCore'

type CutPreparationValues = Omit<Parameters<typeof prepareEditorCut>[0], 'soup' | 'connectorCount'>
type CutCommit = ReturnType<typeof prepareCutCommit>

export interface EditorCutActionOptions {
  selectedKey: string | null
  activePlateIndex: number
  stateRef: { current: EditorState | null }
  groupByKey: ReadonlyMap<string, THREE.Group>
  preparation: CutPreparationValues
  connectors: readonly CutConnector[]
  importStore: Pick<EditorImportStore, 'stageFile' | 'meshUrl'>
  collectHelperVolumes: (instance: EditorInstance, group: THREE.Group) => CutHelperVolume[]
  recordHistory: () => void
  setState: Dispatch<SetStateAction<EditorState | null>>
  invalidateAddedParts: () => void
  rebuildScene: () => void
  selectReplacement: (key: string) => void
  closeCutTool: () => void
  /** The run this cut is (`useCancellableRun`): its progress, its cancel, and whether it may still be applied. */
  run: CancellableRunContext
  /** The editor's rule for which material an id prints in; see `FilamentResolver`. */
  resolveFilamentId?: FilamentResolver
}

/** Swap a staged cut and its carried volumes together while preserving concurrent state writes. */
export function applyEditorCutAction(
  current: EditorState,
  activePlateIndex: number,
  originalKey: string,
  replacements: EditorInstance[],
  commit: CutCommit
): EditorState {
  const addedParts = { ...(current.addedParts ?? {}) }
  for (const [hostId, parts] of commit.carriedByHost) addedParts[hostId] = parts

  // In the same update as the swap, so one undo takes the halves and their painting together.
  let painted = current
  for (const [hostId, paint] of commit.paintByHost) painted = withMeshPaint(painted, supportPaintKey(hostId, 0), paint)

  return {
    ...painted,
    addedParts,
    // Each cut keeps its own relation; a later cut must not erase earlier groups.
    ...(commit.cutGroup ? { cutGroups: [...(current.cutGroups ?? []), commit.cutGroup] } : {}),
    plates: current.plates.map((plate) => plate.index === activePlateIndex
      ? { ...plate, instances: [...plate.instances.filter((item) => item.key !== originalKey), ...replacements] }
      : plate)
  }
}

/** One progress for two halves carried one after the other: each half's own fraction, averaged. */
function progressPerHalf(halfCount: number, onProgress: MeshBooleanProgressListener): MeshBooleanProgressListener[] {
  const fractions = new Array<number>(halfCount).fill(0)
  return fractions.map((_, index) => ({ stage, fraction }) => {
    fractions[index] = fraction ?? 0
    onProgress({ stage, fraction: fractions.reduce((total, part) => total + part, 0) / halfCount })
  })
}

/**
 * Preflight and stage a Cut before recording history or changing the editor session.
 *
 * Rejects when the run was cancelled, when the project changed under it, or when staging failed;
 * nothing has been changed in any of those cases. `useCancellableRun` reports them.
 */
export async function commitEditorCut(options: EditorCutActionOptions): Promise<void> {
  const key = options.selectedKey
  const plate = options.stateRef.current?.plates.find((entry) => entry.index === options.activePlateIndex)
  const instance = plate?.instances.find((entry) => entry.key === key)
  const group = key ? options.groupByKey.get(key) : undefined
  const state = options.stateRef.current
  if (!key || !state || !plate || !instance || !group) return

  // One walk gives the geometry and each mesh's painting, so the halves can take theirs with them.
  const paintSources = collectPaintSources(state, instance, group, undefined, options.resolveFilamentId)
  const prepared = prepareEditorCut({
    ...options.preparation,
    soup: joinSourceSoups(paintSources),
    connectorCount: options.connectors.length
  })
  if (prepared.halves === null) {
    toast.error(prepared.error)
    return
  }

  // The original instance must still be present when its helper volumes are collected.
  const stagingContext = {
    instanceName: instance.name,
    axis: options.preparation.axis,
    offset: options.preparation.offset,
    connectors: options.connectors,
    helperVolumes: options.collectHelperVolumes(instance, group),
    importStore: options.importStore,
    paint: { sources: paintSources, filamentId: instanceFilamentId(instance, options.resolveFilamentId) }
  }
  const progress = progressPerHalf(prepared.halves.length, options.run.onProgress)
  const staged = await Promise.all(prepared.halves.map((half, index) =>
    stageCutHalf(half, stagingContext, { signal: options.run.signal, onProgress: progress[index] })))
  const dowelPins = await stageCutDowelPins(stagingContext)
  const replacements = placeCutReplacementInstances({
    halves: staged,
    pins: dowelPins,
    plate,
    source: instance,
    meshUrl: options.importStore.meshUrl
  })
  const commit = prepareCutCommit({
    halves: staged,
    pinImportIds: dowelPins.map(({ staged: pin }) => pin.importId),
    hostIds: replacements.map(addedPartHostId),
    connectorCount: options.connectors.length,
    nextPartKey: nextInstanceKey
  })

  // The last point at which nothing has changed.
  options.run.assertCurrent()
  options.recordHistory()
  options.setState((current) => current
    ? applyEditorCutAction(current, options.activePlateIndex, key, replacements, commit)
    : current)
  // A new instance list invalidates the viewport; moved volumes invalidate sidebar readers too.
  options.invalidateAddedParts()
  options.rebuildScene()
  options.selectReplacement(replacements[0]!.key)
  options.closeCutTool()

  const pieceCount = replacements.length - dowelPins.length
  // Each sentence is whole; they are joined the way the shown language writes sentences.
  toast.success(joinSentences([
    pieceCount === 2 ? tr('editor.cut.done-two', { name: instance.name }) : tr('editor.cut.done-one', { name: instance.name }),
    options.connectors.length > 0 && tr('editor.cut.done-connectors', { count: options.connectors.length }),
    dowelPins.length > 0 && tr('editor.cut.done-dowels', { count: dowelPins.length }),
    commit.carriedCount > 0 && tr('editor.boolean.helpers-kept', { count: commit.carriedCount }),
    staged.some((half) => half.coarsened) && tr('editor.paint.carried-coarser')
  ]))
}
