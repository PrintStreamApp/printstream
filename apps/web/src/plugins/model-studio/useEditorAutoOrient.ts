/**
 * Owns the editor's Auto-orient action: BambuStudio's `OrientJob` for the selected objects.
 *
 * Each selected object is turned to the orientation `lib/autoOrient.ts` chooses for its printed
 * parts, and all of them land as one undo step. The scoring runs in a worker (a million triangles
 * take over a second), so this hook is mostly about the gap between asking and answering: the
 * refusals are immediate, and the answers are applied only if nothing in the project has changed
 * since the question was asked. Otherwise they are dropped, and the user is told.
 *
 * WHICH OBJECTS. The selected ones, or every object on the plate when nothing is selected. That is
 * what Studio's shortcut list says of Shift+R; its code turns the whole plate whatever is selected
 * (`prepare_partplate`), which we do not copy. Our button needs a selection, like its neighbours on the rail, so the whole plate is
 * reached with the keyboard (Shift+R). A locked plate refuses, as Studio's does
 * (`OrientJob.cpp:113-117`).
 */
import { tr } from '../../localization/i18n'
import { useCallback, useRef, type MutableRefObject } from 'react'
import type * as THREE from 'three'
import { rotorOf } from './editorGeometry'
import type { AutoOrientOptions } from './lib/autoOrient'
import { orientObjects } from './lib/autoOrientClient'
import type { AutoOrientAnswer } from './lib/autoOrientJob'
import type { OrientPart } from './lib/autoOrientMesh'
import { applyAutoOrientation, collectPrintedParts, keepsCurrentPose } from './lib/autoOrientScene'
import type { EditorState } from './lib/editorModel'
import { toast } from '../../lib/toast'

interface AutoOrientHookOptions {
  allSelectedKeysRef: MutableRefObject<() => string[]>
  activePlateIndex: number
  stateRef: MutableRefObject<EditorState | null>
  /** Moves with every change to the project (`useEditorHistory`). The answers are dropped once it has. */
  projectRevisionRef: MutableRefObject<number>
  groupByKeyRef: MutableRefObject<Map<string, THREE.Group>>
  /** Applies a mutation to the keyed objects as one undo step (`useEditorObjectPlacement`). */
  mutateGroups: (
    keys: ReadonlyArray<string>,
    mutate: (group: THREE.Group, key: string) => void
  ) => void
  /**
   * The Auto-orient settings for one object (its overhang threshold, the printer's fan side).
   * Omitted, BambuStudio's defaults apply. Must be stable.
   */
  autoOrientOptionsFor?: (key: string) => AutoOrientOptions
}

/** How long Auto-orient may run before it says so. Most models finish well inside this. */
const AUTO_ORIENT_NOTICE_DELAY_MS = 400

/** One object being auto-oriented, with the group and the pose its answer was computed for. */
interface AutoOrientTarget {
  key: string
  group: THREE.Group
  parts: OrientPart[]
  /** World matrix of the object's rotation node when the parts were read. */
  pose: THREE.Matrix4
}

/** The objects of one click, and the project they were read from. */
interface AutoOrientQuestion {
  targets: ReadonlyArray<AutoOrientTarget>
  revision: number
}

/** World matrix of the node that carries the object's rotation, which includes its placement. */
function currentPose(group: THREE.Object3D): THREE.Matrix4 {
  group.updateMatrixWorld(true)
  return rotorOf(group).matrixWorld.clone()
}

/** Return the Auto-orient action for this mounted editor session. */
export function useEditorAutoOrient({
  allSelectedKeysRef,
  activePlateIndex,
  stateRef,
  projectRevisionRef,
  groupByKeyRef,
  mutateGroups,
  autoOrientOptionsFor
}: AutoOrientHookOptions): () => void {
  /** Whether the plate the action was started on is locked against automatic placement. */
  const isActivePlateLocked = useCallback(() => {
    const activePlate = stateRef.current?.plates.find((entry) => entry.index === activePlateIndex)
    return Boolean(activePlate?.locked)
  }, [activePlateIndex, stateRef])

  /**
   * Whether the answers still describe the project.
   *
   * The scoring ran while the page stayed live. The revision catches every edit, undo included,
   * also while the scene still shows the old groups because its rebuild has not finished. The
   * groups are compared too, for what changes the scene and not the project: a plate switch, a
   * rebuild after a lost graphics context.
   */
  const isStillAsAsked = useCallback(({ targets, revision }: AutoOrientQuestion): boolean => (
    projectRevisionRef.current === revision
    && targets.every((target) => (
      groupByKeyRef.current.get(target.key) === target.group && currentPose(target.group).equals(target.pose)
    ))
  ), [groupByKeyRef, projectRevisionRef])

  /** Score the targets off the main thread, then apply what comes back. */
  const runAutoOrient = useCallback(async (question: AutoOrientQuestion) => {
    let noticeId: number | null = null
    const noticeTimer = setTimeout(() => {
      noticeId = toast.loading(tr('editor.arrange.orienting'))
    }, AUTO_ORIENT_NOTICE_DELAY_MS)

    let answers: Array<AutoOrientAnswer | null>
    try {
      answers = await orientObjects(question.targets.map((target) => ({
        parts: target.parts,
        options: autoOrientOptionsFor?.(target.key) ?? {}
      })))
    } catch (error) {
      console.warn('[model-studio] auto-orient failed', error)
      toast.error(tr('editor.arrange.orient-failed'))
      return
    } finally {
      clearTimeout(noticeTimer)
      if (noticeId != null) toast.dismiss(noticeId)
    }

    // The plate may have been locked while the scoring ran; the lock still wins.
    if (isActivePlateLocked()) {
      toast.error(tr('editor.arrange.plate-locked-orient'))
      return
    }
    const turns = new Map<string, AutoOrientAnswer>()
    question.targets.forEach((target, index) => {
      const answer = answers[index]
      if (answer && !keepsCurrentPose(answer)) turns.set(target.key, answer)
    })
    if (turns.size === 0) {
      toast.info(tr('editor.arrange.orient-unchanged'))
      return
    }
    if (!isStillAsAsked(question)) {
      toast.error(tr('editor.arrange.orient-interrupted'))
      return
    }
    mutateGroups([...turns.keys()], (group, key) => applyAutoOrientation(group, turns.get(key)!))
  }, [autoOrientOptionsFor, isActivePlateLocked, isStillAsAsked, mutateGroups])

  /** True while an Auto-orient is being scored, so a second click does not start another. */
  const autoOrientRunningRef = useRef(false)

  /**
   * BambuStudio's Auto-orient (`OrientJob`) for every selected object, or for the whole plate when
   * nothing is selected, as one undo step.
   *
   * Each object is turned to the orientation `lib/autoOrient.ts` chooses for its printed parts.
   * The scoring runs in a worker and the result is applied when it arrives, so the page never
   * waits on it; the refusals below are immediate.
   */
  const handleAutoOrient = useCallback(() => {
    // BambuStudio refuses this on a locked plate with a notification of its own
    // (`OrientJob.cpp:113-117`), and so must we: the lock's copy promises the plate's models stay
    // where they are, and a lock that stops one of three automatic placement tools is worse than
    // none, because the user has been told otherwise.
    if (isActivePlateLocked()) {
      toast.error(tr('editor.arrange.plate-locked-orient'))
      return
    }
    if (autoOrientRunningRef.current) return

    // A model that is not printed keeps its place and its pose, as in Studio (`OrientJob.cpp:65`).
    const printed = new Set(stateRef.current?.plates.find((plate) => plate.index === activePlateIndex)
      ?.instances.filter((instance) => instance.printable).map((instance) => instance.key))
    const selectedKeys = allSelectedKeysRef.current()
    const targets: AutoOrientTarget[] = []
    for (const key of selectedKeys.length > 0 ? selectedKeys : groupByKeyRef.current.keys()) {
      const group = groupByKeyRef.current.get(key)
      if (!group || !printed.has(key)) continue
      const parts = collectPrintedParts(group)
      if (parts.length > 0) targets.push({ key, group, parts, pose: currentPose(group) })
    }
    if (targets.length === 0) return

    autoOrientRunningRef.current = true
    void runAutoOrient({ targets, revision: projectRevisionRef.current }).finally(() => { autoOrientRunningRef.current = false })
  }, [isActivePlateLocked, allSelectedKeysRef, groupByKeyRef, projectRevisionRef, runAutoOrient, activePlateIndex, stateRef])

  return handleAutoOrient
}
