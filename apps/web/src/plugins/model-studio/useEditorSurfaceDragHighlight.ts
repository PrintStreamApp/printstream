/**
 * Owns the highlight of the part a surface-drag tool is editing: text, or every piece of an artwork.
 * It changes existing materials in place so hover and drag never detach the mesh, and restores their
 * emissive colour when the session ends. Standalone text and artwork keep the normal object styling
 * and are deliberately never highlighted.
 */
import { useEffect } from 'react'
import * as THREE from 'three'
import { rotorOf, TEXT_HIGHLIGHT_COLORS, type TextInteraction } from './editorGeometry'
import { meshesOfParts } from './lib/grabbedPartMeshes'
import type { PartMember } from './lib/selectionModel'

interface SurfaceDragHighlightOptions {
  /** The parts being edited; empty while no such tool is open. Memoize it. */
  members: readonly PartMember[]
  selectedKey: string | null
  hostKeyRef: { current: string | null }
  groupByKeyRef: { current: Map<string, THREE.Group> }
  meshesRef: { current: readonly THREE.Mesh[] }
  interaction: TextInteraction
  meshVersion: number
}

/** The parts' materials that can glow. Helper volumes and printed parts both can. */
function glowingMaterials(meshes: readonly THREE.Mesh[]): THREE.MeshStandardMaterial[] {
  return meshes.flatMap((mesh) => mesh.material)
    .filter((material): material is THREE.MeshStandardMaterial => 'emissive' in material)
}

/** Tint the mounted meshes while they are available to grab. */
export function useEditorSurfaceDragHighlight(options: SurfaceDragHighlightOptions): void {
  useEffect(() => {
    // Capture the map once: cleanup must restore the materials that existed when this ran.
    const groups = options.groupByKeyRef.current
    const hostKey = options.hostKeyRef.current ?? options.selectedKey
    const group = hostKey ? groups.get(hostKey) : null
    const meshes = group && options.members.length > 0 ? meshesOfParts(rotorOf(group), options.members) : []
    options.meshesRef.current = meshes
    if (meshes.length === 0) return

    // During a drag, show the colour the part will print instead of a hover tint.
    const tint = options.interaction === 'drag'
      ? 0x000000
      : TEXT_HIGHLIGHT_COLORS[options.interaction]
    const materials = glowingMaterials(meshes)
    for (const material of materials) {
      material.emissive.setHex(tint)
      material.needsUpdate = true
    }
    return () => {
      for (const material of materials) {
        material.emissive.setHex(0x000000)
        material.needsUpdate = true
      }
    }
  }, [options.members, options.selectedKey, options.interaction,
    options.meshVersion, options.hostKeyRef, options.groupByKeyRef, options.meshesRef])
}
