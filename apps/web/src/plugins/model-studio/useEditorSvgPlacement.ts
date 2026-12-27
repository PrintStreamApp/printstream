/**
 * Drags artwork that is already on a model over the model's surface, as the Text tool drags text.
 *
 * The artwork is one block however many parts it was split into, so every part takes the same
 * movement (`lib/artworkPlacement.ts`). A part's own transform is all that changes, for saved parts
 * and for parts added this session alike. The exception is a model that was stretched and then
 * turned: on it a part may need a slant, which a transform cannot hold. An added part then carries
 * it in its mesh, which is staged when the drag ends; a saved part stays where it last fitted.
 *
 * The end of a drag leaves nothing to finish later: the mesh is staged and the object put back on
 * the bed before it returns, inside the undo step the drag's first move recorded. A save or an undo
 * right after it therefore finds the transform and the mesh that belong together.
 */
import { useCallback, useRef } from 'react'
import * as THREE from 'three'
import { rotorOf } from './editorGeometry'
import { copyAddedPartPaint } from './lib/addedPartPaint'
import { gripArtwork, moveArtwork, type ArtworkGrip } from './lib/artworkPlacement'
import type { EditorImportStore } from './lib/editorImportStore'
import { svgArtworkParts, type EditorAddedPart, type EditorPlate, type EditorState } from './lib/editorModel'
import { writeBackEditorPartTransform } from './lib/editorPartTransformWriteBack'
import { addedPartMatrix } from './lib/editorTextSession'
import { meshesOfParts } from './lib/grabbedPartMeshes'
import { triangleSoupToBinaryStl } from './lib/meshCut'
import type { PartChange } from './lib/partHostRest'
import { createThreeMfMatrix } from './lib/threeMfScene'
import { decomposeExactly, placeSoupExactly, type PartPlacement } from './lib/threeMfPartTransform'

interface SvgPlacementOptions {
  /** The artwork the tool has open, or null for a file not added yet. */
  artworkRef: { current: { hostId: number; entryPath: string } | null }
  stateRef: { current: EditorState | null }
  selectedKeyRef: { current: string | null }
  groupByKeyRef: { current: Map<string, THREE.Group> }
  activePlateRef: { current: EditorPlate | null | undefined }
  importStore: EditorImportStore
  refreshAddedPartMeshes: () => void
  /** Measures the part's object; the returned function puts it, and its copies, back on the bed. */
  watchPartHost: (part: THREE.Object3D, change: PartChange) => () => void
}

/** One piece of the artwork as it was when the drag began, and how to put it somewhere else. */
interface HeldPiece {
  start: THREE.Matrix4
  place: (matrix: THREE.Matrix4) => void
  /** Give the part the mesh the drag left it with, when that is another one. */
  stageMesh: () => void
}

interface ArtworkDrag {
  group: THREE.Object3D
  grip: ArtworkGrip
  pieces: HeldPiece[]
  /** One of the pieces as drawn, which says whose object was changed. */
  mesh: THREE.Mesh
  isMoved: boolean
}

/** Show an added part's placement on its mounted mesh. */
function showPlacement(mesh: THREE.Mesh, placement: PartPlacement, soup: Float32Array | null): void {
  mesh.position.copy(placement.position)
  mesh.rotation.copy(placement.rotation)
  mesh.scale.copy(placement.scale)
  if (!soup) return

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(soup.slice(), 3))
  geometry.computeVertexNormals()
  mesh.geometry.dispose()
  mesh.geometry = geometry
}

/** Every drawn mesh of an added part: the object's other copies on the plate show it too. */
function meshesOfAddedPart(groups: Iterable<THREE.Object3D>, key: string): THREE.Mesh[] {
  const found: THREE.Mesh[] = []
  for (const group of groups) {
    group.traverse((node) => { if (node.userData.addedPartKey === key && (node as THREE.Mesh).isMesh) found.push(node as THREE.Mesh) })
  }
  return found
}

/** Hold a part added this session, whose mesh may have to change with its transform. */
function holdAddedPart(options: SvgPlacementOptions, part: EditorAddedPart): HeldPiece {
  const meshes = meshesOfAddedPart(options.groupByKeyRef.current.values(), part.key)
  const start = addedPartMatrix(part)
  const startSoup = part.soup!
  const place = (matrix: THREE.Matrix4) => {
    const { soup, ...placement } = placeSoupExactly(startSoup, matrix)
    for (const mesh of meshes) showPlacement(mesh, placement, soup === part.soup ? null : soup)
    part.position.copy(placement.position)
    part.rotation.copy(placement.rotation)
    part.scale.copy(placement.scale)
    part.soup = soup
  }
  return {
    start,
    place,
    stageMesh: () => {
      const soup = part.soup!
      if (soup === startSoup) return
      const paintedAs = part.importId
      part.importId = options.importStore.stageStlBytes(part.name, new Uint8Array(triangleSoupToBinaryStl(soup))).importId
      // Painting is kept by import. The triangles are the same ones in the same order.
      copyAddedPartPaint(options.stateRef.current, paintedAs, part.importId)
    }
  }
}

/** Hold a saved part, which keeps its mesh. */
function holdSavedPart(options: SvgPlacementOptions, objectId: number, partIndex: number, mesh: THREE.Mesh, transform: number[]): HeldPiece {
  const carrier = mesh.parent!
  mesh.updateMatrix()
  const toCarrier = mesh.matrix.clone().invert()
  return {
    start: createThreeMfMatrix(transform),
    place: (matrix) => {
      const placement = decomposeExactly(matrix.clone().multiply(toCarrier))
      if (!placement) return
      carrier.position.copy(placement.position)
      carrier.rotation.copy(placement.rotation)
      carrier.scale.copy(placement.scale)
      writeBackEditorPartTransform(carrier, {
        state: options.stateRef.current,
        selectedPart: { objectId, member: { kind: 'baked', partIndex } },
        activePlate: options.activePlateRef.current ?? null,
        groupByKey: options.groupByKeyRef.current,
        reseatDraggedText: null
      })
    },
    stageMesh: () => {}
  }
}

/** The artwork's pieces that are on screen, each with its mesh and ready to be moved. */
function holdPieces(options: SvgPlacementOptions, group: THREE.Object3D): Array<{ piece: HeldPiece; mesh: THREE.Mesh }> {
  const artwork = options.artworkRef.current
  if (!artwork) return []
  const added = options.stateRef.current?.addedParts?.[artwork.hostId] ?? []

  return svgArtworkParts(options.stateRef.current, artwork.hostId, artwork.entryPath).flatMap((piece) => {
    const [mesh] = meshesOfParts(rotorOf(group), [piece])
    if (!mesh) return []
    if (piece.kind === 'baked') return [{ mesh, piece: holdSavedPart(options, artwork.hostId, piece.partIndex, mesh, piece.transform) }]
    const part = added.find((entry) => entry.key === piece.key)
    return part?.soup ? [{ mesh, piece: holdAddedPart(options, part) }] : []
  })
}

/** Move the open artwork with the pointer: `start` takes hold, `move` follows the surface, and the end settles it. */
export function useEditorSvgPlacement(options: SvgPlacementOptions) {
  const latest = useRef(options)
  latest.current = options
  const dragRef = useRef<ArtworkDrag | null>(null)

  const placeArtworkAt = useCallback((point: THREE.Vector3, normal: THREE.Vector3, phase: 'start' | 'move') => {
    const current = latest.current
    if (phase === 'start') {
      dragRef.current = null
      const artwork = current.artworkRef.current
      const group = current.selectedKeyRef.current ? current.groupByKeyRef.current.get(current.selectedKeyRef.current) : null
      const [first] = artwork ? svgArtworkParts(current.stateRef.current, artwork.hostId, artwork.entryPath) : []
      const held = group ? holdPieces(current, group) : []
      if (!group || !first || held.length === 0) return
      dragRef.current = {
        group,
        pieces: held.map(({ piece }) => piece),
        mesh: held[0]!.mesh,
        isMoved: false,
        grip: gripArtwork({
          group, part: held[0]!.piece.start, hit: { point, normal }, operation: first.operation, thickness: first.record.thickness
        })
      }
      return
    }

    const drag = dragRef.current
    if (!drag) return
    drag.isMoved = true
    const change = moveArtwork(drag.group, drag.grip, { point, normal })
    for (const piece of drag.pieces) piece.place(change.clone().multiply(piece.start))
  }, [])

  const endArtworkDrag = useCallback(() => {
    const drag = dragRef.current
    dragRef.current = null
    // A press that moved nothing changes nothing, and has no undo step to change it in.
    if (!drag?.isMoved) return
    for (const piece of drag.pieces) piece.stageMesh()
    // The artwork may be all the object stood on, or have been drawn out below it.
    latest.current.watchPartHost(drag.mesh, 'move')()
    latest.current.refreshAddedPartMeshes()
  }, [])

  return { placeArtworkAt, endArtworkDrag }
}
