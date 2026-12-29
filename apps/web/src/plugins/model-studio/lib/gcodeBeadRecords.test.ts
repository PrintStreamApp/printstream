import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { RACK_GCODE, TWO_OBJECTS } from './gcodePlates.testkit'
import { buildBeadMeshData } from './gcodeBeadMesh'
import { createBeadMeshView } from './gcodeBeadMeshView'
import {
  buildBeadRecords,
  readBeadRing,
  BEADS_PER_GROUP,
  BEAD_CAP_END,
  BEAD_CAP_START,
  BEAD_HIDDEN,
  BEAD_RING_MASK,
  BOX_STRIDE,
  EMPTY_BEAD,
  type BeadRecords,
  type BeadRing
} from './gcodeBeadRecords'
import { applyBeadLookup, createBeadRecordsView } from './gcodeBeadRecordsView'
import { applyBeadFragmentShading } from './gcodeBeadShading'
import { beadPitchOf, BEAD_PROFILE } from './gcodeBeadShape'
import { parseGcodeLayers, type ParsedGcodeLayers } from './gcodeParse'
import { GCODE_VIEW_MODES } from './gcodeViewModes'
import { GCODE_FEATURE_ROLES } from './gcodeFeatureRoles'
import { buildLayeredGcodePreview, type LayeredGcodePreview } from './gcodePreview'
import { packMoveEnds } from './gcodePreviewData'

/**
 * A small plate holding every case the two builders must agree on: a run of joined wall beads
 * around a curve, a width step that tapers and one that breaks the run, a sharp reversal, a move too
 * short to draw, long infill, a change of height, and layers whose bead counts leave part groups.
 */
const PLATE = [
  'G90', 'M83', '; LAYER_HEIGHT: 0.2', '; LINE_WIDTH: 0.42', '; FEATURE: Outer wall',
  'G1 X0 Y0 Z0.2 F1200', 'G1 X10 Y0 E1', 'G3 X14 Y4 I0 J4 E1', 'G1 X14 Y12 E1',
  '; LINE_WIDTH: 0.46', 'G1 X10 Y14 E1',
  '; LINE_WIDTH: 0.8', 'G1 X0 Y14 E1',
  '; FEATURE: Sparse infill', 'G1 X2 Y2 E1', 'G1 X12 Y12 E1', 'G1 X2.1 Y2 E1', 'G1 X2.10001 Y2 E0.01', 'G1 X9 Y2 E1',
  '; LAYER_HEIGHT: 0.12', '; LINE_WIDTH: 0.42', '; FEATURE: Top surface',
  'G1 X0 Y0 Z0.32', 'G1 X10 Y0 E1', 'G1 X10 Y0.4 E0.1', 'G1 X0 Y0.4 E1',
  '; FEATURE: Bridge', 'G1 X0 Y30 E1',
  'G1 X0 Y0 Z0.44', 'G1 X5 Y1 E1'
].join('\n')

type Triangle = [THREE.Vector3, THREE.Vector3, THREE.Vector3]

/** Which segments are switched off, as the legend's hidden rows decide it. */
type Hidden = (segment: number) => boolean

/** Every triangle the triangle method shows, less those its vertex shader moves off the screen. */
function meshTriangles(parsed: ParsedGcodeLayers, hidden?: Hidden): Triangle[] {
  const data = buildBeadMeshData(parsed)
  const { positions, indices } = data
  const view = createBeadMeshView(data, parsed.extrusionRoles, beadPitchOf(parsed))
  if (hidden) view.setHidden(hidden)
  const flags = (view.object.children[0] as THREE.Mesh).geometry.getAttribute('aBeadFlags')
  const corner = (i: number) => new THREE.Vector3().fromArray(positions, indices[i]! * 3)
  const triangles = Array.from({ length: indices.length / 3 }, (_, t) => t * 3)
    .filter((i) => flags.getX(indices[i]!) < 2)
    .map((i): Triangle => [corner(i), corner(i + 1), corner(i + 2)])
  view.dispose()
  return triangles
}

const emptyRing = (): BeadRing => ({ x: 0, y: 0, halfX: 0, halfY: 0, bottom: 0, top: 0, flat: false })

/** One template vertex placed the way the vertex shader places it, or null where it draws nothing. */
function placeVertex(records: BeadRecords, floats: Float32Array, template: THREE.BufferAttribute, vertex: number, instance: number): THREE.Vector3 | null {
  const along = template.getX(vertex)
  const [u, v] = BEAD_PROFILE[template.getY(vertex)]!
  const part = template.getZ(vertex)
  let index = instance + along
  if (part !== 3) {
    const entry = records.beads[instance * BEADS_PER_GROUP + (along >> 1)]!
    const missingCap = (part === 1 && !(entry & BEAD_CAP_START)) || (part === 2 && !(entry & BEAD_CAP_END))
    if ((entry & BEAD_HIDDEN) !== 0 || missingCap) return null
    index = (entry & BEAD_RING_MASK) + (along & 1)
  }
  const ring = readBeadRing(records.rings, floats, records.scale, index, emptyRing())
  return new THREE.Vector3(ring.x + ring.halfX * u, ring.y + ring.halfY * u, ring.top - (1 - v) * (ring.top - ring.bottom))
}

/** Every triangle the heavy-plate view would draw, from its real templates. */
function recordTriangles(parsed: ParsedGcodeLayers, hidden?: Hidden): Triangle[] {
  const records = buildBeadRecords(parsed)
  const floats = new Float32Array(records.rings.buffer)
  const view = createBeadRecordsView(records, parsed.extrusionLayerEnd, beadPitchOf(parsed))
  if (hidden) view.setHidden(hidden)
  const [runs, loose] = (view.object.children as THREE.Mesh[]).map((mesh) => mesh.geometry)
  const triangles: Triangle[] = []
  for (const [group, isLoose] of records.looseGroups.entries()) {
    const entries = records.beads.subarray(group * BEADS_PER_GROUP, (group + 1) * BEADS_PER_GROUP)
    // A run's template knows no flags, so the view leaves the whole group out. It may only do that
    // when every bead in it is switched off.
    if (entries.every((entry) => entry & BEAD_HIDDEN)) continue
    if (!isLoose) assert.ok(entries.every((entry) => !(entry & BEAD_HIDDEN)), `group ${group} is an unbroken run with a hidden bead`)
    const { index, attributes } = isLoose ? loose! : runs!
    const place = (i: number) => placeVertex(records, floats, attributes.position as THREE.BufferAttribute, index!.getX(i), records.groupInstance[group]!)
    for (let i = 0; i < index!.count; i += 3) {
      const corners = [place(i), place(i + 1), place(i + 2)]
      if (corners.every((corner) => corner !== null)) triangles.push(corners as Triangle)
    }
  }
  view.dispose()
  return triangles
}

/** Same three corners in the same turning order, whichever comes first. */
function sameTriangle(a: Triangle, b: Triangle): boolean {
  return [0, 1, 2].some((turn) => a.every((corner, i) => corner.distanceTo(b[(i + turn) % 3]!) < 1e-3))
}

/** Fail unless both methods show the same triangles, facing the same way. */
function assertSameTriangles(actual: Triangle[], expected: Triangle[]): void {
  assert.equal(actual.length, expected.length)
  const unmatched = [...actual]
  for (const triangle of expected) {
    const match = unmatched.findIndex((candidate) => sameTriangle(triangle, candidate))
    assert.notEqual(match, -1, `nothing drawn at ${triangle.map((corner) => corner.toArray().join(','))}`)
    unmatched.splice(match, 1)
  }
}

test('records draw exactly the triangles the mesh builder writes, facing the same way', () => {
  const parsed = parseGcodeLayers(PLATE)
  assertSameTriangles(recordTriangles(parsed), meshTriangles(parsed))
})

test('both methods leave out exactly the hidden beads', () => {
  const parsed = parseGcodeLayers(PLATE)
  const all = meshTriangles(parsed).length
  const { outerWall, sparseInfill, topSurface } = GCODE_FEATURE_ROLES
  for (const roles of [[outerWall], [sparseInfill], [outerWall, topSurface]]) {
    const hidden: Hidden = (segment) => roles.includes(parsed.extrusionRoles[segment]!)
    const expected = meshTriangles(parsed, hidden)
    assert.ok(expected.length > 0 && expected.length < all, `roles ${roles} hide something but not everything`)
    assertSameTriangles(recordTriangles(parsed, hidden), expected)
  }
  assert.equal(recordTriangles(parsed, () => true).length, 0)
})

test('hiding again replaces the last choice, and hiding nothing brings every bead back', () => {
  const parsed = parseGcodeLayers(PLATE)
  const records = buildBeadRecords(parsed)
  const before = records.beads.slice()
  const view = createBeadRecordsView(records, parsed.extrusionLayerEnd, beadPitchOf(parsed))
  view.setHidden(() => true)
  assert.ok(records.beads.every((entry) => entry & BEAD_HIDDEN))
  view.setHidden((segment) => segment === 0)
  assert.equal(records.beads.filter((entry) => entry !== EMPTY_BEAD && entry & BEAD_HIDDEN).length, 1)
  view.setHidden(() => false)
  assert.deepEqual(records.beads, before)
  view.dispose()
})

test('the plate covers both kinds of group, so the comparison above means something', () => {
  const { looseGroups } = buildBeadRecords(parseGcodeLayers(PLATE))
  assert.ok(looseGroups.includes(0) && looseGroups.includes(1))
})

test('equal tops decode to exactly the same height, so flat surfaces cannot shimmer', () => {
  const parsed = parseGcodeLayers(PLATE)
  const { rings, scale, beads, layerSlotStart } = buildBeadRecords(parsed)
  const floats = new Float32Array(rings.buffer)
  const tops = new Set<number>()
  // The second layer mixes beads of one height that were written by different features.
  for (let slot = layerSlotStart[1]!; slot < layerSlotStart[2]!; slot++) {
    const entry = beads[slot]!
    if (entry !== EMPTY_BEAD) tops.add(readBeadRing(rings, floats, scale, entry & BEAD_RING_MASK, emptyRing()).top)
  }
  assert.equal(tops.size, 1)
})

test('every bead lies inside its own group boxes, or culling could cut a hole in it', () => {
  const records = buildBeadRecords(parseGcodeLayers(PLATE))
  const { rings, beads, scale, boxes, groupBoxStart } = records
  const floats = new Float32Array(rings.buffer)

  const contains = (box: number, point: THREE.Vector3): boolean => {
    const [cx, cy, cz, halfHeight, ax, ay, halfWidth] = boxes.subarray(box * BOX_STRIDE, box * BOX_STRIDE + 7)
    const halfLength = Math.hypot(ax!, ay!)
    const dx = point.x - cx!
    const dy = point.y - cy!
    // The boxes are stored in single precision, so allow for its rounding at plate coordinates.
    const slack = 1e-5
    return Math.abs((dx * ax! + dy * ay!) / halfLength) <= halfLength + slack &&
      Math.abs((dy * ax! - dx * ay!) / halfLength) <= halfWidth! + slack &&
      Math.abs(point.z - cz!) <= halfHeight! + slack
  }

  for (const [slot, entry] of beads.entries()) {
    if (entry === EMPTY_BEAD) continue
    const group = Math.floor(slot / BEADS_PER_GROUP)
    const start = readBeadRing(rings, floats, scale, entry & BEAD_RING_MASK, emptyRing())
    const end = readBeadRing(rings, floats, scale, (entry & BEAD_RING_MASK) + 1, emptyRing())
    for (const [u, v] of BEAD_PROFILE) {
      const corner = (ring: BeadRing) => new THREE.Vector3(ring.x + ring.halfX * u, ring.y + ring.halfY * u, ring.top - (1 - v) * (ring.top - ring.bottom))
      for (let step = 0; step <= 20; step++) {
        const point = corner(start).lerp(corner(end), step / 20)
        let inside = false
        for (let box = groupBoxStart[group]!; box < groupBoxStart[group + 1]!; box++) inside ||= contains(box, point)
        assert.ok(inside, `slot ${slot} pokes out of its boxes ${step / 20} of the way along`)
      }
    }
  }
})

/** The same plate as each drawing method shows it. */
function bothPreviews(parsed: ParsedGcodeLayers): { mesh: LayeredGcodePreview; records: LayeredGcodePreview; ringColors: Uint8Array } {
  const moveEnds = packMoveEnds(parsed)
  const beads = buildBeadRecords(parsed)
  return {
    mesh: buildLayeredGcodePreview({ parsed, moveEnds, beads: buildBeadMeshData(parsed) }),
    records: buildLayeredGcodePreview({ parsed, moveEnds, beads }),
    ringColors: beads.ringColors
  }
}

test('both drawing methods answer the sliders identically', () => {
  const parsed = parseGcodeLayers(PLATE)
  const { mesh, records } = bothPreviews(parsed)
  const box = (preview: typeof mesh) => new THREE.Box3().setFromObject(preview.object.children[0]!)
  for (let layer = 0; layer < parsed.layerCount; layer++) {
    assert.equal(records.moveCount(layer), mesh.moveCount(layer), `moves in layer ${layer}`)
  }
  assert.ok(box(records).min.distanceTo(box(mesh).min) < 1e-3)
  assert.ok(box(records).max.distanceTo(box(mesh).max) < 1e-3)

  for (const preview of [mesh, records]) preview.setHidden({ features: new Set([GCODE_FEATURE_ROLES.sparseInfill]) })
  for (let layer = 0; layer < parsed.layerCount; layer++) {
    assert.equal(records.moveCount(layer), mesh.moveCount(layer), `moves left in layer ${layer}`)
    for (let moveEnd = 0; moveEnd <= mesh.moveCount(layer); moveEnd++) {
      assert.deepEqual(records.moveAt(layer, { moveEnd }), mesh.moveAt(layer, { moveEnd }))
    }
  }
  mesh.dispose()
  records.dispose()
})

test('every colour scheme paints both methods from the same colours', () => {
  for (const gcode of [PLATE, TWO_OBJECTS, RACK_GCODE]) {
    const { mesh, records, ringColors } = bothPreviews(parseGcodeLayers(gcode))
    const meshColors = () => {
      const { array } = ((mesh.object.children[0]!.children[0] as THREE.Mesh).geometry.getAttribute('color') as THREE.BufferAttribute)
      return new Set(Array.from({ length: array.length / 3 }, (_, i) => array.slice(i * 3, i * 3 + 3).join()))
    }
    const recordColors = () => new Set(Array.from({ length: ringColors.length / 4 }, (_, i) => ringColors.slice(i * 4, i * 4 + 3).join()))
    const schemes = new Set<string>()
    for (const { mode } of GCODE_VIEW_MODES) {
      for (const preview of [mesh, records]) preview.setViewMode(mode, { filamentColors: { 0: 0xff0000, 1: 0x0000ff } })
      assert.deepEqual([...recordColors()].sort(), [...meshColors()].sort(), `scheme ${mode}`)
      schemes.add([...meshColors()].join(' '))
    }
    assert.ok(schemes.size > 3, 'the schemes differ from each other, or the comparison above means nothing')
    mesh.dispose()
    records.dispose()
  }
})

test('a repaint colours a shared ring for the earlier bead, as the mesh does', () => {
  const parsed = parseGcodeLayers(PLATE)
  const records = buildBeadRecords(parsed)
  const view = createBeadRecordsView(records, parsed.extrusionLayerEnd, beadPitchOf(parsed))
  view.paint((segment) => segment + 1)
  const colorOf = (ring: number) => records.ringColors[ring * 4 + 2]
  const first = records.beads[0]!
  const second = records.beads[1]!
  assert.ok(!(second & BEAD_CAP_START), 'the first two beads are joined')
  assert.equal(colorOf(first & BEAD_RING_MASK), 1)
  assert.equal(colorOf(second & BEAD_RING_MASK), 1, 'the ring they share')
  assert.equal(colorOf((second & BEAD_RING_MASK) + 1), 2)
  view.dispose()
})

test('the record lookup lands on the installed three.js vertex shader', () => {
  const { vertexShader, fragmentShader } = THREE.ShaderLib.standard
  const shader = { vertexShader, fragmentShader, uniforms: {} }
  applyBeadLookup(shader)
  applyBeadFragmentShading(shader, { layerHeight: 0.2, beadWidth: 0.42 })
  for (const landed of ['BeadVertex bead = readBeadVertex();', 'objectNormal = bead.normal', 'transformed = bead.position', 'vMacroUp = bead.macroUp', 'if (bead.hidden)', 'uniform highp usampler2D uRingTable']) {
    assert.ok(shader.vertexShader.includes(landed), `missing: ${landed}`)
  }
  // The colour chunk runs first in three's main(); the position hooks read what it looked up.
  assert.ok(vertexShader.indexOf('#include <color_vertex>') < vertexShader.indexOf('#include <beginnormal_vertex>'))
})

test('a plate the graphics chip cannot hold is refused before its first frame', () => {
  const parsed = parseGcodeLayers(PLATE)
  const view = createBeadRecordsView(buildBeadRecords(parsed), parsed.extrusionLayerEnd, beadPitchOf(parsed))
  // The least any WebGL2 device may offer, which is narrower than the tables.
  const gl = { MAX_TEXTURE_SIZE: 0x0d33, getParameter: () => 2048 }
  assert.throws(() => view.attach({ getContext: () => gl } as unknown as THREE.WebGLRenderer), /graphics chip/)
  view.dispose()
})
