import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { TEXT_HIGHLIGHT_COLORS, type TextInteraction } from './editorGeometry'
import type { PartMember } from './lib/selectionModel'

installJsdomGlobals()

const { renderHook } = await import('@testing-library/react')
const { useEditorSurfaceDragHighlight } = await import('./useEditorSurfaceDragHighlight')

test('the tint of grabbed parts changes in place and clears on drag, tool exit, and unmount', () => {
  const group = new THREE.Group()
  const material = new THREE.MeshStandardMaterial()
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material)
  mesh.userData.addedPartKey = 'text-part'
  group.add(mesh)
  const other = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial())
  group.add(other)
  const meshesRef = { current: [] as readonly THREE.Mesh[] }
  const grabbed: PartMember[] = [{ kind: 'added', key: 'text-part' }]
  const none: PartMember[] = []
  let members = grabbed
  let interaction: TextInteraction = 'hover'
  const { rerender, unmount } = renderHook(() => useEditorSurfaceDragHighlight({
    members, selectedKey: 'host', hostKeyRef: { current: 'host' },
    groupByKeyRef: { current: new Map([['host', group]]) }, meshesRef,
    interaction, meshVersion: 0
  }))

  assert.deepEqual(meshesRef.current, [mesh])
  assert.equal(group.children[0], mesh)
  assert.equal(material.emissive.getHex(), TEXT_HIGHLIGHT_COLORS.hover)

  assert.equal(other.material.emissive.getHex(), 0x000000)

  interaction = 'drag'
  rerender()
  assert.deepEqual(meshesRef.current, [mesh])
  assert.equal(material.emissive.getHex(), 0x000000)

  interaction = 'idle'
  rerender()
  assert.equal(material.emissive.getHex(), TEXT_HIGHLIGHT_COLORS.idle)

  members = none
  rerender()
  assert.deepEqual(meshesRef.current, [])
  assert.equal(material.emissive.getHex(), 0x000000)

  members = grabbed
  rerender()
  assert.equal(material.emissive.getHex(), TEXT_HIGHLIGHT_COLORS.idle)
  unmount()
  assert.equal(material.emissive.getHex(), 0x000000)
})
