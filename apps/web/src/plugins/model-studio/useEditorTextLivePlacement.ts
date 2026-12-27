/**
 * Owns live hosted Text movement for both the transform gizmo and surface pointer. The scene mesh
 * stays mounted while a drag is active; a delayed commit stages its final geometry for saving.
 * EditorView supplies the current scene and text session refs, and useEditorScene drives pointer hits.
 *
 * Between a move and its commit the part shows a mesh that is not staged: saved like that it would
 * be the OLD mesh under the NEW transform, which for a text whose gizmo scale the panel has absorbed
 * is the text at its recorded size. So a move is always either staged, also when the tool is left
 * before it has settled, or taken back when staging fails.
 */
import { useCallback, useEffect, useRef } from 'react'
import * as THREE from 'three'
import { toast } from '../../lib/toast'
import { tr } from '../../localization/i18n'
import { rotorOf, type GizmoMode } from './editorGeometry'
import type { EditorAddedPart, EditorState } from './lib/editorModel'
import type { TextPlacement } from './lib/textPlacement'
import type { TextToolValue } from './lib/textToolValue'

type SurfacePoint = { point: THREE.Vector3; normal: THREE.Vector3 }

interface TextLivePlacementOptions {
  modeRef: { current: GizmoMode }
  surfaceMode: TextToolValue['surfaceMode']
  partKeyRef: { current: string | null }
  hostKeyRef: { current: string | null }
  selectedKeyRef: { current: string | null }
  groupByKeyRef: { current: Map<string, THREE.Group> }
  stateRef: { current: EditorState | null }
  pointedRef: { current: SurfacePoint | null }
  settleRef: { current: number | undefined }
  /** Moves with every undo and redo, which take a move not staged yet with them. */
  restoreToken: number
  commitRef: { current: ((options?: { isDragged?: boolean }) => Promise<void>) | null }
  buildPlacement: (
    group: THREE.Object3D,
    anchor?: THREE.Vector3 | null,
    normal?: THREE.Vector3 | null
  ) => Promise<TextPlacement | null>
}

/** A text's mesh and transform, as a drag replaces them. */
type TextShape = Pick<TextPlacement, 'soup' | 'position' | 'rotation' | 'scale'>

/** What the text was before the moves no commit has staged yet. */
interface UnstagedMove {
  partKey: string
  mesh: THREE.Mesh
  /** Null when the part was removed while its build was away, which leaves nothing to put back. */
  shape: TextShape | null
  pointed: SurfacePoint | null
}

/** The session-added part with this key, on whichever host it belongs to. */
function findAddedPart(state: EditorState | null, partKey: string): EditorAddedPart | null {
  for (const parts of Object.values(state?.addedParts ?? {})) {
    const part = parts.find((entry) => entry.key === partKey)
    if (part) return part
  }
  return null
}

/** A copy of a part's mesh and transform, which the live placement writes over in place. */
function shapeOf(part: EditorAddedPart | null): TextShape | null {
  if (!part?.soup) return null
  return {
    soup: part.soup, position: part.position.clone(), rotation: part.rotation.clone(), scale: part.scale.clone()
  }
}

/** Update the session part and its mounted mesh without detaching the drag gizmo. */
function showLivePlacement(
  state: EditorState | null,
  partKey: string,
  mesh: THREE.Mesh,
  placement: TextShape,
  moveMesh: boolean
): void {
  const part = findAddedPart(state, partKey)
  if (part) {
    part.soup = placement.soup
    if (moveMesh) {
      part.position.copy(placement.position)
      part.rotation.copy(placement.rotation)
      part.scale.copy(placement.scale)
    }
  }

  if (moveMesh) {
    mesh.position.copy(placement.position)
    mesh.rotation.copy(placement.rotation)
    mesh.scale.copy(placement.scale)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(placement.soup.slice(), 3))
  geometry.computeVertexNormals()
  mesh.geometry.dispose()
  mesh.geometry = geometry
}

/** Keep live Text responsive and stage only after the final drag frame settles. */
export function useEditorTextLivePlacement(options: TextLivePlacementOptions) {
  const busyRef = useRef(false)
  const grabOffsetRef = useRef<THREE.Vector3 | null>(null)
  const pendingRef = useRef<SurfacePoint | null>(null)
  const mountedRef = useRef(true)
  const unstagedRef = useRef<UnstagedMove | null>(null)
  const placeRef = useRef<(
    point: THREE.Vector3,
    normal: THREE.Vector3,
    phase: 'start' | 'move'
  ) => void>(() => {})

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      pendingRef.current = null
      window.clearTimeout(options.settleRef.current)
    }
  }, [options.settleRef])

  /** Stage what the drag left on screen, or put the text back as it was when that fails. */
  const commitMove = useCallback(async () => {
    window.clearTimeout(options.settleRef.current)
    const move = unstagedRef.current
    unstagedRef.current = null
    try {
      await options.commitRef.current?.({ isDragged: true })
    } catch (error) {
      if (move && unstagedRef.current) {
        // The text has been dragged on meanwhile: the next commit decides, for both moves.
        unstagedRef.current = move
        return
      }
      if (move?.shape) {
        showLivePlacement(options.stateRef.current, move.partKey, move.mesh, move.shape, true)
        options.pointedRef.current = move.pointed
      }
      toast.error(error instanceof Error ? error.message : tr('editor.text.update-failed'))
    }
  }, [options.settleRef, options.commitRef, options.stateRef, options.pointedRef])

  const scheduleCommit = useCallback(() => {
    window.clearTimeout(options.settleRef.current)
    // Once the tool is left there is no session to commit into; leaving has staged the last move.
    if (options.modeRef.current !== 'text') return
    options.settleRef.current = window.setTimeout(() => { void commitMove() }, 300)
  }, [options.settleRef, options.modeRef, commitMove])

  useEffect(() => {
    window.clearTimeout(options.settleRef.current)
    unstagedRef.current = null
    pendingRef.current = null
  }, [options.restoreToken, options.settleRef])

  // Leaving the tool commits a move that has not settled, before the session's host and part are
  // forgotten (`useEditorToolModeLifecycle`, which runs its effects after this hook's).
  useEffect(() => {
    if (options.modeRef.current !== 'text' && unstagedRef.current) void commitMove()
  })

  const reseatDraggedText = useCallback((object: THREE.Object3D) => {
    if (options.modeRef.current !== 'text' || options.surfaceMode === 'horizontal') return
    const partKey = options.partKeyRef.current
    if (!partKey || object.userData.addedPartKey !== partKey || busyRef.current) return
    const key = options.hostKeyRef.current ?? options.selectedKeyRef.current
    const group = key ? options.groupByKeyRef.current.get(key) : null
    const mesh = object as THREE.Mesh
    if (!group || !mesh.isMesh) return

    busyRef.current = true
    const anchor = mesh.getWorldPosition(new THREE.Vector3())
    void options.buildPlacement(group, anchor)
      .then((placement) => {
        if (!mountedRef.current || !placement || object.userData.addedPartKey !== options.partKeyRef.current) return
        // The gizmo has already moved the mesh. Only its surface-shaped geometry changes here.
        showLivePlacement(options.stateRef.current, partKey, mesh, placement, false)
      })
      .catch((error) => { console.warn('[editor] text re-seat failed', error) })
      .finally(() => {
        busyRef.current = false
        if (mountedRef.current) scheduleCommit()
      })
  }, [options, scheduleCommit])

  const placeTextAt = useCallback((
    point: THREE.Vector3,
    normal: THREE.Vector3,
    phase: 'start' | 'move'
  ) => {
    if (options.modeRef.current !== 'text') return
    const partKey = options.partKeyRef.current
    if (!partKey) return
    // A pending commit would replace the grabbed mesh during this drag.
    window.clearTimeout(options.settleRef.current)
    if (busyRef.current) {
      pendingRef.current = { point: point.clone(), normal: normal.clone() }
      return
    }
    const key = options.hostKeyRef.current ?? options.selectedKeyRef.current
    const group = key ? options.groupByKeyRef.current.get(key) : null
    if (!group) return
    const found: THREE.Mesh[] = []
    rotorOf(group).traverse((node) => {
      if (node.userData.addedPartKey === partKey) found.push(node as THREE.Mesh)
    })
    const mesh = found[0]
    if (!mesh?.isMesh) return

    // Pressing records a world-space grab offset so the text does not jump under the cursor.
    if (phase === 'start') {
      grabOffsetRef.current = mesh.getWorldPosition(new THREE.Vector3()).sub(point)
      return
    }
    const seatPoint = grabOffsetRef.current ? point.clone().add(grabOffsetRef.current) : point
    busyRef.current = true
    const pointedBefore = options.pointedRef.current
    const sceneBefore = options.stateRef.current
    options.pointedRef.current = { point: seatPoint.clone(), normal: normal.clone() }
    void options.buildPlacement(group, seatPoint, normal)
      .then((placement) => {
        if (!placement) options.pointedRef.current = pointedBefore
        if (!mountedRef.current || !placement || options.partKeyRef.current !== partKey) return
        // An undo replaced the scene while this was being built.
        if (sceneBefore !== options.stateRef.current && !mesh.parent) return
        unstagedRef.current ??= {
          partKey, mesh, shape: shapeOf(findAddedPart(options.stateRef.current, partKey)), pointed: pointedBefore
        }
        showLivePlacement(options.stateRef.current, partKey, mesh, placement, true)
      })
      .catch((error) => { console.warn('[editor] text placement failed', error) })
      .finally(() => {
        busyRef.current = false
        if (!mountedRef.current) return
        const pending = pendingRef.current
        if (pending) {
          pendingRef.current = null
          placeRef.current(pending.point, pending.normal, 'move')
          return
        }
        scheduleCommit()
      })
  }, [options, scheduleCommit])
  placeRef.current = placeTextAt

  return { reseatDraggedText, placeTextAt }
}
