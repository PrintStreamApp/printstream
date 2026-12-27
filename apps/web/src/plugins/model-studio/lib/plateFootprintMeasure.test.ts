import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { computeFootprintCells, footprintCellSteps } from '../editorGeometry'
import type { EditorInstance } from './editorModel'
import { measurePlateFootprints } from './plateFootprintMeasure'
import { turnedFootprints } from './turnedFootprints'

function instance(key: string, x: number, y: number): EditorInstance {
  return {
    key, source: { kind: 'object' }, position: new THREE.Vector3(x, y, 0), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1)
  } as unknown as EditorInstance
}

/** A bar standing where its instance says, floating 5 mm up so resting it matters. */
function barGroup(at: EditorInstance, geometry: THREE.BufferGeometry = new THREE.BoxGeometry(60, 8, 4)): THREE.Group {
  const group = new THREE.Group()
  group.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()))
  group.position.set(at.position.x, at.position.y, 7)
  return group
}

const noWait = async () => {}

test('a model out of view is built, measured like one in the scene, and disposed', async () => {
  const offPlate = instance('off', 40, 60)
  let disposed = 0
  const built = barGroup(offPlate)
  ;(built.children[0] as THREE.Mesh).geometry.addEventListener('dispose', () => { disposed += 1 })
  const reference = barGroup(offPlate)

  const measured = await measurePlateFootprints([offPlate], {
    liveGroups: new Map(),
    buildInstanceGroup: async () => built,
    turnsModels: true,
    paint: noWait
  })

  const footprint = measured!.get('off')!
  assert.deepEqual(footprint.cells, [...computeFootprintCells(reference)])
  assert.deepEqual(footprint.turned?.(), turnedFootprints(offPlate, reference))
  assert.equal(footprint.height, 4, 'measured resting on the bed, as the scene builds it')
  assert.equal(disposed, 1)
})

test('a model in the scene is measured where it is and left alone', async () => {
  const onPlate = instance('on', 20, 20)
  const live = barGroup(onPlate)
  let builds = 0

  const measured = await measurePlateFootprints([onPlate], {
    liveGroups: new Map([['on', live]]),
    buildInstanceGroup: async () => { builds += 1; return null },
    turnsModels: false,
    paint: noWait
  })

  assert.deepEqual(measured!.get('on')!.cells, [...computeFootprintCells(live)])
  assert.equal(measured!.get('on')!.turned, undefined)
  assert.deepEqual([builds, live.position.z], [0, 7])
})

test('a model whose geometry cannot be built is left out rather than failing the rest', async () => {
  const broken = instance('broken', 0, 0)
  const fine = instance('fine', 30, 30)
  const measured = await measurePlateFootprints([broken, fine], {
    liveGroups: new Map(),
    buildInstanceGroup: async (entry) => { if (entry.key === 'broken') throw new Error('no mesh'); return barGroup(fine) },
    turnsModels: false,
    paint: noWait
  })
  assert.deepEqual([...measured!.keys()], ['fine'])
})

test('rasterizing in steps gives the same footprint as in one go, for a mesh of many triangles', () => {
  const dense = new THREE.Group()
  dense.add(new THREE.Mesh(new THREE.SphereGeometry(30, 128, 96), new THREE.MeshBasicMaterial()))
  const steps = footprintCellSteps(dense)
  let pauses = 0
  let step = steps.next()
  while (!step.done) { pauses += 1; step = steps.next() }
  assert.ok(pauses >= 2, 'a dense mesh pauses on the way')
  assert.deepEqual([...step.value].sort(), [...computeFootprintCells(dense)].sort())
})

test('a stop is noticed within the model being measured, which is disposed, and gives no result', async () => {
  const heavy = instance('heavy', 40, 60)
  const built = barGroup(heavy, new THREE.SphereGeometry(30, 128, 96))
  let disposed = 0
  ;(built.children[0] as THREE.Mesh).geometry.addEventListener('dispose', () => { disposed += 1 })
  let questions = 0
  const counts: number[] = []
  const measured = await measurePlateFootprints([heavy, instance('next', 0, 0)], {
    liveGroups: new Map(),
    buildInstanceGroup: async (entry) => (entry.key === 'heavy' ? built : assert.fail('built another model after the stop')),
    turnsModels: true,
    onMeasured: (count) => counts.push(count),
    // Before the model, after building it, and then while its triangles are read.
    isStopped: () => { questions += 1; return questions > 3 },
    paint: noWait
  })
  assert.equal(measured, null)
  assert.deepEqual(counts, [0])
  assert.equal(questions, 4)
  assert.equal(disposed, 1)
})
