import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import opentype from 'opentype.js'
import * as THREE from 'three'
import { ADDED_PART_MESH_NAME } from '../editorGeometry'
import {
  buildTextPlacement, measuredTextSeat, textAnchorForEdit, withTextRebuildContext
} from './textPlacement'
import { suggestUp } from './textSurfaceProjection'
import type { TextToolValue } from './textToolValue'

const fontPath = path.resolve(import.meta.dirname, '../../../../public/fonts/text-tool/dejavu-sans.ttf')
const face = { id: 'dejavu-sans', family: 'DejaVu Sans', bold: false, italic: false }
const tool: TextToolValue = {
  text: 'A', family: face.family, bold: false, italic: false, fontSize: 5,
  thickness: 2, textGap: 0, rotateAngle: 0, embeddedDepth: 0,
  surfaceMode: 'horizontal', operation: 'normal_part'
}

async function font() {
  const bytes = await readFile(fontPath)
  return opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}

test('text re-editing keeps the pointed, added, or saved part anchor', () => {
  const group = new THREE.Group()
  group.position.set(10, 20, 0)
  const rotor = new THREE.Group()
  rotor.position.set(1, 2, 3)
  group.userData.rotor = rotor
  group.add(rotor)
  const added = new THREE.Object3D()
  added.userData.addedPartKey = 'text-part'
  added.position.set(4, 5, 6)
  rotor.add(added)
  const baked = new THREE.Object3D()
  baked.userData.partRef = { partIndex: 2 }
  baked.position.set(7, 8, 9)
  rotor.add(baked)

  const pointed = new THREE.Vector3(100, 101, 102)
  const fromPointer = textAnchorForEdit(group, pointed, 'text-part', 2)
  assert.deepEqual(fromPointer?.toArray(), [100, 101, 102])
  assert.notEqual(fromPointer, pointed)
  assert.deepEqual(textAnchorForEdit(group, null, 'text-part', 2)?.toArray(), [15, 27, 9])
  assert.deepEqual(textAnchorForEdit(group, null, 'missing', 2)?.toArray(), [18, 30, 12])
  assert.equal(textAnchorForEdit(group, null, 'missing', 3), null)
})

test('text lands on the host and ignores its previously added text mesh', async () => {
  const group = new THREE.Group()
  group.position.set(8, 3, 0)
  group.add(new THREE.Mesh(new THREE.BoxGeometry(10, 10, 2),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })))

  const first = buildTextPlacement(group, tool, face, await font())
  assert.ok(first)
  assert.ok(first.soup.length > 0)
  assert.ok(Math.abs(first.position.z - 2) < 1e-6)

  const previousText = new THREE.Mesh(new THREE.BoxGeometry(3, 3, 2),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  previousText.name = ADDED_PART_MESH_NAME
  previousText.position.z = 8
  group.add(previousText)

  const rebuilt = buildTextPlacement(group, tool, face, await font())
  assert.ok(rebuilt)
  assert.ok(Math.abs(rebuilt.position.z - first.position.z) < 1e-6)
})

test('dragging re-seats text on the host after its anchor leaves the surface', async () => {
  const group = new THREE.Group()
  group.add(new THREE.Mesh(new THREE.BoxGeometry(10, 10, 2),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })))
  const placement = buildTextPlacement(
    group, tool, face, await font(), new THREE.Vector3(7, 0, 0), new THREE.Vector3(1, 0, 0)
  )
  assert.ok(placement)
  assert.ok(Math.abs(placement.position.x - 5) < 1e-6)
  assert.ok(Math.abs(placement.position.z - 1) < 1e-6)
})

/** A soup's extent along each axis. */
function soupBox(soup: Float32Array): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < soup.length; i += 1) {
    min[i % 3] = Math.min(min[i % 3]!, soup[i]!)
    max[i % 3] = Math.max(max[i % 3]!, soup[i]!)
  }
  return { min, max }
}

test('two lines of surface text wrap a cylinder at their own heights', async () => {
  const group = new THREE.Group()
  const cylinder = new THREE.Mesh(
    new THREE.CylinderGeometry(20, 20, 60, 96).rotateX(Math.PI / 2).toNonIndexed(),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
  )
  cylinder.position.z = 30
  group.add(cylinder)
  group.updateMatrixWorld(true)
  const anchor = new THREE.Vector3(20, 0, 30)
  const normal = new THREE.Vector3(1, 0, 0)
  const loaded = await font()
  const surface: TextToolValue = { ...tool, surfaceMode: 'surface', thickness: 1 }

  const one = buildTextPlacement(group, { ...surface, text: 'HHHH' }, face, loaded, anchor, normal)
  const two = buildTextPlacement(group, { ...surface, text: 'HHHH\nHHHH' }, face, loaded, anchor, normal)
  assert.ok(one && two)
  const oneBox = soupBox(one.soup)
  const twoBox = soupBox(two.soup)
  const lineHeight = (2384 * 5) / 2048
  // One line height taller, centred on the same anchor, and still wrapped: curved in X.
  const heightOf = (box: { min: number[]; max: number[] }): number => box.max[2]! - box.min[2]!
  assert.ok(Math.abs(heightOf(twoBox) - heightOf(oneBox) - lineHeight) < 1e-3)
  assert.ok(Math.abs(twoBox.min[2]! + twoBox.max[2]!) < 1e-3, 'the block is not centred on its anchor')
  assert.ok(Math.abs((twoBox.max[1]! - twoBox.min[1]!) - (oneBox.max[1]! - oneBox.min[1]!)) < 1e-3)
  assert.ok(twoBox.max[0]! - twoBox.min[0]! > 1.2, 'the text is flat, not wrapped')
  assert.deepEqual(two.position.toArray().map((value) => Math.round(value * 1e6) / 1e6), [20, 0, 30])

  // Left alignment starts both lines at the anchor: the whole run lies to one side of it.
  const left = buildTextPlacement(
    group, { ...surface, text: 'HHHH\nH', horizontalAlign: 'left' }, face, loaded, anchor, normal
  )
  assert.ok(left)
  assert.ok(soupBox(left.soup).min[1]! > -0.5, 'left-aligned surface text ran back past its anchor')
})

test('surface text stands square on a sloped face of an unevenly scaled host', async () => {
  // A wedge whose sloped face rises along +X, on a host stretched 3x along X only. The stretch
  // sits OUTSIDE the rotation (group scale, rotor rotation), as it does for every object.
  const group = new THREE.Group()
  group.scale.set(3, 1, 1)
  const rotor = new THREE.Group()
  rotor.rotation.z = 0.2
  group.userData.rotor = rotor
  group.add(rotor)
  const wedge = new THREE.BufferGeometry()
  const a = [-10, -10, 0], b = [10, -10, 0], c = [10, 10, 0], d = [-10, 10, 0]
  const e = [10, -10, 10], f = [10, 10, 10]
  wedge.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    ...a, ...e, ...f, ...a, ...f, ...d, // the slope
    ...a, ...c, ...b, ...a, ...d, ...c, // the floor
    ...b, ...c, ...f, ...b, ...f, ...e, // the tall end
    ...a, ...b, ...e, ...d, ...f, ...c // the two sides
  ]), 3))
  wedge.computeVertexNormals()
  const mesh = new THREE.Mesh(wedge, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  rotor.add(mesh)
  group.updateMatrixWorld(true)

  // The slope's true world normal, from its own world-space corners.
  const corner = (point: number[]): THREE.Vector3 => new THREE.Vector3(...point).applyMatrix4(mesh.matrixWorld)
  const trueNormal = new THREE.Vector3()
    .crossVectors(corner(e).sub(corner(a)), corner(f).sub(corner(a))).normalize()
  if (trueNormal.z < 0) trueNormal.negate()
  const onSlope = corner([0, 0, 5])

  const loaded = await font()
  const value: TextToolValue = { ...tool, text: 'HH', surfaceMode: 'surface', thickness: 1, fontSize: 3 }
  /** How far the built text sits off the slope's plane, and how tall its letters stand on it. */
  const measure = (placed: NonNullable<ReturnType<typeof buildTextPlacement>>) => {
    const toWorld = new THREE.Matrix4().compose(
      placed.position, new THREE.Quaternion().setFromEuler(placed.rotation), placed.scale
    ).premultiply(rotor.matrixWorld)
    // Up the slope as the text should see it: its letters stand along this.
    const trueUp = suggestUp(trueNormal)
    const vertex = new THREE.Vector3()
    const range = { nearest: Infinity, farthest: -Infinity, lowest: Infinity, highest: -Infinity }
    for (let i = 0; i < placed.soup.length; i += 3) {
      vertex.set(placed.soup[i]!, placed.soup[i + 1]!, placed.soup[i + 2]!).applyMatrix4(toWorld).sub(onSlope)
      const distance = vertex.dot(trueNormal)
      range.nearest = Math.min(range.nearest, distance)
      range.farthest = Math.max(range.farthest, distance)
      const rise = vertex.x * trueUp.x + vertex.y * trueUp.y + vertex.z * trueUp.z
      range.lowest = Math.min(range.lowest, rise)
      range.highest = Math.max(range.highest, rise)
    }
    return { nearest: range.nearest, farthest: range.farthest, tall: range.highest - range.lowest }
  }
  const capHeight = (1493 * 3) / 2048

  // Neither case is given a normal, so each has to read the face's own: a dragged anchor through
  // the nearest-surface lookup, and a fresh text through the ray dropped onto the model.
  const cases = {
    dragged: buildTextPlacement(group, value, face, loaded, onSlope),
    landed: buildTextPlacement(group, value, face, loaded)
  }
  for (const [name, placed] of Object.entries(cases)) {
    assert.ok(placed, name)
    const measured = measure(placed)
    // Every vertex lies within the text's thickness of the slope's plane: text tilted off the face
    // would dig one end in and lift the other.
    assert.ok(Math.abs(measured.nearest) < 1e-3, `${name}: the back face is ${measured.nearest} off the slope`)
    assert.ok(Math.abs(measured.farthest - 1) < 1e-3, `${name}: the front face is ${measured.farthest} off the slope`)
    // And upright on it: an H is as tall as the font's capitals and no taller. A normal carried
    // into the world as if it were a direction tilts the cutting plane, and the letters lean.
    assert.ok(Math.abs(measured.tall - capHeight) < 1e-2, `${name}: the letters stand ${measured.tall} tall`)
  }
})

/** A 60 x 60 x 20 block centred on the origin, as the triangles it draws. */
function blockHost(): THREE.Group {
  const group = new THREE.Group()
  group.add(new THREE.Mesh(new THREE.BoxGeometry(60, 60, 20).toNonIndexed(),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })))
  group.updateMatrixWorld(true)
  return group
}

/** A mesh drawing `soup`, placed as a part of `group`. */
function soupMesh(group: THREE.Group, soup: Float32Array, position: THREE.Vector3): THREE.Mesh {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(soup.slice(), 3))
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  mesh.position.copy(position)
  group.add(mesh)
  group.updateMatrixWorld(true)
  return mesh
}

test('a pointed modifier lies in the surface like a cut, and a join stands on it', async () => {
  const loaded = await font()
  const top = new THREE.Vector3(3, 4, 10)
  const up = new THREE.Vector3(0, 0, 1)
  const zRange = (operation: TextToolValue['operation'], surfaceMode: TextToolValue['surfaceMode']) => {
    const placed = buildTextPlacement(blockHost(), { ...tool, operation, surfaceMode }, face, loaded, top, up)
    assert.ok(placed)
    const box = soupBox(placed.soup)
    return [box.min[2]! + placed.position.z, box.max[2]! + placed.position.z]
  }
  for (const mode of ['horizontal', 'surface'] as const) {
    const near = (range: number[], low: number, high: number, what: string): void => {
      assert.ok(Math.abs(range[0]! - low) < 1e-4 && Math.abs(range[1]! - high) < 1e-4, `${mode} ${what}: ${range}`)
    }
    near(zRange('normal_part', mode), 10, 12, 'join')
    near(zRange('negative_part', mode), 8, 10, 'cut')
    // A modifier standing on the surface is wholly outside the model and modifies nothing.
    near(zRange('modifier_part', mode), 8, 10, 'modifier')
  }
})

test('an existing modifier keeps the seat it has when rebuilt without a pointer', async () => {
  const loaded = await font()
  const top = new THREE.Vector3(3, 4, 10)
  const modifier: TextToolValue = { ...tool, operation: 'modifier_part', surfaceMode: 'surface' }
  const rebuiltRange = async (modifierSeat?: 'raised' | 'sunk'): Promise<number[]> => {
    const group = blockHost()
    const placed = await withTextRebuildContext(group, { textPartIndices: new Set(), modifierSeat },
      async () => buildTextPlacement(group, modifier, face, loaded, top))
    assert.ok(placed)
    const box = soupBox(placed.soup)
    return [box.min[2]! + placed.position.z, box.max[2]! + placed.position.z]
  }
  // Text placed before modifiers were sunk stands on the surface, and an edit must not move it.
  const raised = await rebuiltRange('raised')
  assert.ok(Math.abs(raised[0]! - 10) < 1e-4 && Math.abs(raised[1]! - 12) < 1e-4, `${raised}`)
  const sunk = await rebuiltRange('sunk')
  assert.ok(Math.abs(sunk[0]! - 8) < 1e-4 && Math.abs(sunk[1]! - 10) < 1e-4, `${sunk}`)
})

test('the seat of an existing text is read from its own mesh', async () => {
  const loaded = await font()
  const group = blockHost()
  const surface = { point: new THREE.Vector3(3, 4, 10), normal: new THREE.Vector3(0, 0, 1) }
  const depths = { thickness: 2, embeddedDepth: 0 }
  const built = (operation: TextToolValue['operation']): THREE.Mesh => {
    const placed = buildTextPlacement(group, { ...tool, text: 'Hi', operation }, face, loaded, surface.point, surface.normal)
    assert.ok(placed)
    return soupMesh(new THREE.Group(), placed.soup, placed.position)
  }
  assert.equal(measuredTextSeat(built('normal_part'), surface, depths), 'raised')
  assert.equal(measuredTextSeat(built('negative_part'), surface, depths), 'sunk')
  assert.equal(measuredTextSeat(new THREE.Group(), surface, depths), null)

  // Wrapped round a cylinder the far letters fall away from the surface point by more than the
  // thickness. Only the letters nearest it are read, so the curve does not pass for a sunk text.
  const drum = new THREE.Group()
  drum.add(new THREE.Mesh(
    new THREE.CylinderGeometry(8, 8, 40, 96).rotateX(Math.PI / 2).toNonIndexed(),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
  ))
  drum.updateMatrixWorld(true)
  const side = { point: new THREE.Vector3(8, 0, 0), normal: new THREE.Vector3(1, 0, 0) }
  const wrapped = buildTextPlacement(
    drum, { ...tool, text: 'HHHHHH', surfaceMode: 'surface', thickness: 1 }, face, loaded, side.point, side.normal
  )
  assert.ok(wrapped?.wrapped)
  const wrappedMesh = soupMesh(new THREE.Group(), wrapped.soup, wrapped.position)
  assert.equal(measuredTextSeat(wrappedMesh, side, { thickness: 1, embeddedDepth: 0 }), 'raised')
})

test('a rebuild never places text on the host\'s saved text parts', async () => {
  // A saved Join text is printed geometry with a part ordinal of its own. Left among the surfaces
  // to place on, the text being re-edited is projected onto its own old letters and climbs.
  const loaded = await font()
  const group = blockHost()
  const savedText = new THREE.Group()
  savedText.userData.partRef = { componentObjectId: 9, partIndex: 4 }
  savedText.add(new THREE.Mesh(new THREE.BoxGeometry(20, 20, 6).toNonIndexed(),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })))
  savedText.position.set(0, 0, 13)
  group.add(savedText)
  group.updateMatrixWorld(true)
  // Where a re-edit starts from: inside the old letters, nearer their top than the host's.
  const anchor = new THREE.Vector3(0, 0, 14.5)

  const onOldLetters = buildTextPlacement(group, tool, face, loaded, anchor)
  assert.ok(onOldLetters)
  assert.ok(Math.abs(onOldLetters.position.z - 17) < 1e-6, 'the control no longer lands on the saved text')

  const onHost = await withTextRebuildContext(group, { textPartIndices: new Set([4]) },
    async () => buildTextPlacement(group, tool, face, loaded, anchor))
  assert.ok(onHost)
  assert.ok(Math.abs(onHost.position.z - 11) < 1e-6, `landed at ${onHost.position.z}`)
  assert.equal(group.userData.textRebuildContext, undefined, 'the context outlived its build')
})

test('several lines sit the same flat as on a surface that is flat', async () => {
  const loaded = await font()
  const top = new THREE.Vector3(0, 0, 10)
  const up = new THREE.Vector3(0, 0, 1)
  for (const text of ['Hi\n', '\nHi', 'Ag\nxx']) {
    const value: TextToolValue = { ...tool, text, fontSize: 10 }
    const flat = buildTextPlacement(blockHost(), value, face, loaded, top, up)
    const surface = buildTextPlacement(blockHost(), { ...value, surfaceMode: 'surface' }, face, loaded, top, up)
    assert.ok(flat && surface?.wrapped)
    const flatBox = soupBox(flat.soup)
    const surfaceBox = soupBox(surface.soup)
    // Switching Placement on a flat face must not move the text up or down its own height.
    assert.ok(Math.abs(flatBox.min[1]! + flat.position.y - surfaceBox.min[1]! - surface.position.y) < 1e-3, text)
    assert.ok(Math.abs(flatBox.max[1]! + flat.position.y - surfaceBox.max[1]! - surface.position.y) < 1e-3, text)
  }
})
