import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import * as THREE from 'three'
import { INHERITED_PLATE_SETTINGS, type EditorInstance, type EditorPlate, type EditorState } from './lib/editorModel'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useEditorPlatePacking } = await import('./useEditorPlatePacking')
const { toast } = await import('../../lib/toast')

afterEach(() => { cleanup(); toast.clear() })
after(() => dom.window.close())

function packingFixture(locked = false, towerAt: { x: number; y: number } | null = null, side = 40, printsByObject = false) {
  const instance = {
    key: 'source', source: { kind: 'object' }, objectId: 7, instanceId: 0,
    name: 'Part', position: new THREE.Vector3(12, 12, 0), rotation: new THREE.Euler(),
    scale: new THREE.Vector3(1, 1, 1), filamentId: 1, printable: true, parts: [], color: null
  } satisfies EditorInstance
  const plate = {
    index: 1, plateId: 1, sourcePlateIndex: null, name: null,
    ...INHERITED_PLATE_SETTINGS,
    locked,
    bed: { minX: 0, maxX: side, minY: 0, maxY: side, maxZ: 100, excludeAreas: [] },
    instances: [instance], primeTower: towerAt ? { ...towerAt, width: 20, sizing: {} as never } : null
  } satisfies EditorPlate
  const stateRef = { current: { plates: [plate] } as unknown as EditorState }
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(8, 8, 2), new THREE.MeshBasicMaterial())
  const group = new THREE.Group()
  group.position.copy(instance.position)
  group.add(mesh)
  const groupByKeyRef = { current: new Map([[instance.key, group]]) }
  const tower = towerAt ? new THREE.Object3D() : null
  tower?.position.set(towerAt!.x + 10, towerAt!.y + 10, 0)
  if (tower) tower.userData = { towerWidth: 20, towerDepth: 20 }
  const kinds: Array<'structure' | 'transform' | undefined> = []
  const updatePlates = (update: (plates: EditorPlate[]) => EditorPlate[], kind?: 'structure' | 'transform') => {
    kinds.push(kind)
    stateRef.current = { ...stateRef.current, plates: update(stateRef.current.plates) }
  }
  const view = renderHook(() => useEditorPlatePacking({
    activePlateIndex: 1,
    stateRef,
    groupByKeyRef,
    primeTowerObjRef: { current: tower },
    printerModel: 'H3C',
    printsByObject,
    spacing: 0,
    turnsModels: false,
    instanceNozzlesRef: { current: () => new Set<number>() },
    updatePlates,
    buildInstanceGroup: async () => null,
    pendingScenePlatesRef: { current: new Set<number>() },
    projectRevisionRef: { current: 0 },
    sourcePaintByMesh: undefined,
    processSettings: null,
    projectFilamentCountRef: { current: 1 },
    sourceIndex: null,
    projectPrintsByObject: printsByObject,
    projectMaterials: [],
    setActivePlateIndex: () => {},
    setSelectedKey: () => {},
    setStaleEmbeddedPlates: () => {}
  }))
  return { ...view, stateRef, kinds, mesh }
}

test('fill bed adds linked copies as one structure edit', () => {
  const fixture = packingFixture()
  act(() => fixture.result.current.handleFillBedWithCopies('source'))

  const instances = fixture.stateRef.current.plates[0]!.instances
  assert.ok(instances.length > 1)
  assert.deepEqual(fixture.kinds, ['structure'])
  assert.ok(instances.every((instance) => instance.objectId === 7))
  assert.equal(instances[0]?.key, 'source')
  fixture.mesh.geometry.dispose()
  fixture.mesh.material.dispose()
})

test('locked plates reject both automatic placement gestures', () => {
  const fixture = packingFixture(true)
  act(() => {
    fixture.result.current.handleArrangeActivePlate()
    fixture.result.current.handleFillBedWithCopies('source')
  })
  assert.deepEqual(fixture.kinds, [])
  assert.equal(fixture.stateRef.current.plates[0]?.instances.length, 1)
  fixture.mesh.geometry.dispose()
  fixture.mesh.material.dispose()
})

test('auto-arrange centres the models and puts the prime tower beside them, in one edit', () => {
  const fixture = packingFixture(false, { x: 118, y: 118 }, 256)
  act(() => fixture.result.current.handleArrangeActivePlate())

  const plate = fixture.stateRef.current.plates[0]!
  const { position } = plate.instances[0]!
  assert.ok(Math.abs(position.x - 128) < 4 && Math.abs(position.y - 128) < 4, 'the tower no longer holds the centre')
  assert.ok(plate.primeTower!.x > position.x && plate.primeTower!.y + 20 < position.y, 'front right, where the H3C wants it')
  assert.deepEqual(fixture.kinds, ['transform'])
})

test('the prime tower stays put when there is no room beside the models', () => {
  const fixture = packingFixture(false, { x: 20, y: 20 })
  act(() => fixture.result.current.handleArrangeActivePlate())
  assert.deepEqual([fixture.stateRef.current.plates[0]!.primeTower!.x, fixture.stateRef.current.plates[0]!.primeTower!.y], [20, 20])
})

test('fill bed leaves room for the print head on a plate that prints by object', () => {
  const together = packingFixture(false, null, 256)
  const oneByOne = packingFixture(false, null, 256, true)
  for (const fixture of [together, oneByOne]) {
    // Taller than the nozzle sticks out, so the head cannot pass over it.
    fixture.mesh.scale.z = 10
    act(() => fixture.result.current.handleFillBedWithCopies('source'))
  }
  const placed = oneByOne.stateRef.current.plates[0]!.instances
  assert.ok(placed.length > 1 && placed.length < together.stateRef.current.plates[0]!.instances.length)
  placed.forEach((first, index) => placed.slice(index + 1).forEach((second) => {
    const gapX = Math.abs(first.position.x - second.position.x) - 8
    const gapY = Math.abs(first.position.y - second.position.y) - 8
    assert.ok(Math.max(gapX, gapY) >= 95, `${gapX} by ${gapY}`)
  }))
})
