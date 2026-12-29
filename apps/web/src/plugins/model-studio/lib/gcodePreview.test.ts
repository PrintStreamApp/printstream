import assert from 'node:assert/strict'
import { test } from 'node:test'
import type * as THREE from 'three'
import { RACK_GCODE, TWO_OBJECTS } from './gcodePlates.testkit'
import { buildBeadMeshData } from './gcodeBeadMesh'
import { buildBeadRecords } from './gcodeBeadRecords'
import { representativeLayerHeight } from './gcodeBeadShape'
import { parseGcodeLayers, type ParsedGcodeLayers } from './gcodeParse'
import { buildLayeredGcodePreview, type LayeredGcodePreview } from './gcodePreview'
import { packMoveEnds } from './gcodePreviewData'

/** Profile vertex count of the bead cross-section (mirrors BEAD_PROFILE in gcodeBeadShape.ts). */
const P = 6

/** The preview as a plate below the heavy-plate limit gets it: beads drawn as plain triangles. */
function buildPreview(parsed: ParsedGcodeLayers): LayeredGcodePreview {
  return buildLayeredGcodePreview({ parsed, beads: buildBeadMeshData(parsed), moveEnds: packMoveEnds(parsed) })
}

/** The preview as a heavy plate gets it. */
function buildHeavyPreview(parsed: ParsedGcodeLayers): LayeredGcodePreview {
  return buildLayeredGcodePreview({ parsed, beads: buildBeadRecords(parsed), moveEnds: packMoveEnds(parsed) })
}

/** What does not depend on how the beads are drawn is checked for both ways of drawing them. */
const BOTH_METHODS = [['triangles', buildPreview], ['records', buildHeavyPreview]] as const

/** Every layer's bead mesh; the beads are the preview's first child. */
function beadMeshes(preview: LayeredGcodePreview): THREE.Mesh[] {
  return preview.object.children[0]!.children as THREE.Mesh[]
}

/**
 * The FIRST layer's bead geometry. The bead is split into one mesh per layer (see
 * `buildPerLayerMeshes`), and these tests build single-layer G-code, so this is that layer.
 */
function extrusionGeometry(preview: LayeredGcodePreview): THREE.BufferGeometry {
  return beadMeshes(preview)[0]!.geometry
}

/** Every layer's bead geometry, for checks that must hold across the whole print. */
function allExtrusionGeometries(preview: LayeredGcodePreview): THREE.BufferGeometry[] {
  return beadMeshes(preview).map((mesh) => mesh.geometry)
}

test('buildLayeredGcodePreview welds contiguous same-bead segments into one tube', () => {
  // One path of two segments with identical width/height/feature: the shared joint must reuse a
  // single ring (3 rings + 2 cap rings, not 4 + 4) so curved walls have no gaps between segments.
  const gcode = [
    'G90', 'M82',
    '; LAYER_HEIGHT: 0.2',
    '; LINE_WIDTH: 0.42',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2',
    'G1 X10 Y0 E1',
    'G1 X20 Y0 E2',
  ].join('\n')

  const preview = buildPreview(parseGcodeLayers(gcode))
  const geometry = extrusionGeometry(preview)
  assert.equal(geometry.getAttribute('position').count, (3 + 2) * P)
  // 2 tube sections (P quads = P*6 indices each) + 2 end caps ((P-2)*3 indices each).
  assert.equal(geometry.getIndex()!.count, 2 * P * 6 + 2 * (P - 2) * 3)
  // Every vertex carries a unit normal (smooth shading; no flat-shaded facet banding).
  // Normals are stored int8-normalized, so allow the quantization error (~1/127 per axis).
  const normals = geometry.getAttribute('normal')
  assert.equal(normals.count, geometry.getAttribute('position').count)
  for (let i = 0; i < normals.count; i++) {
    const len = Math.hypot(normals.getX(i), normals.getY(i), normals.getZ(i))
    assert.ok(Math.abs(len - 1) < 2.5e-2, `normal ${i} not unit length: ${len}`)
  }
  preview.dispose()
})

test('buildLayeredGcodePreview welds across small width changes with a tapered joint', () => {
  // Bambu varies LINE_WIDTH slightly between wall moves; a small change must keep the weld
  // (3 rings + 2 cap rings) with the joint ring at the averaged width.
  const gcode = [
    'G90', 'M82',
    '; LAYER_HEIGHT: 0.2',
    '; LINE_WIDTH: 0.42',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2',
    'G1 X10 Y0 E1',
    '; LINE_WIDTH: 0.46',
    'G1 X20 Y0 E2',
  ].join('\n')

  const preview = buildPreview(parseGcodeLayers(gcode))
  const geometry = extrusionGeometry(preview)
  const positions = geometry.getAttribute('position')
  assert.equal(positions.count, (3 + 2) * P)
  // Joint ring (vertices 2P..3P-1, after the start ring and its cap ring) sits at the averaged
  // half width: profile u=-1 on a straight +X path (perp (0,1)) -> y = -avgHalfW.
  const avgHalfW = (0.42 + 0.46) / 4
  assert.ok(Math.abs(positions.getY(2 * P) + avgHalfW) < 1e-3, `joint y ${positions.getY(2 * P)} != ${-avgHalfW}`)
  preview.dispose()
})

test('buildLayeredGcodePreview miters the shared ring at a bend', () => {
  // A 90-degree corner at (10,0): the joint ring must lie along the miter direction, widened by
  // 1/cos(45deg), so the bead's outer wall stays flush through the bend.
  const gcode = [
    'G90', 'M82',
    '; LAYER_HEIGHT: 0.2',
    '; LINE_WIDTH: 0.42',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2',
    'G1 X10 Y0 E1',
    'G1 X10 Y10 E2',
  ].join('\n')

  const preview = buildPreview(parseGcodeLayers(gcode))
  const geometry = extrusionGeometry(preview)
  const positions = geometry.getAttribute('position')
  assert.equal(positions.count, (3 + 2) * P)
  // Joint ring follows the start ring and its cap ring (vertices 2P..3P-1). Its first profile
  // vertex has u = -1, i.e. corner - miter * (halfW / cos(45deg)); miter = normalize((0,1) + (-1,0)).
  const halfW = 0.21
  const scaled = halfW / Math.cos(Math.PI / 4)
  const expectedX = 10 - -Math.SQRT1_2 * scaled
  const expectedY = 0 - Math.SQRT1_2 * scaled
  assert.ok(Math.abs(positions.getX(2 * P) - expectedX) < 1e-3, `joint x ${positions.getX(2 * P)} != ${expectedX}`)
  assert.ok(Math.abs(positions.getY(2 * P) - expectedY) < 1e-3, `joint y ${positions.getY(2 * P)} != ${expectedY}`)
  preview.dispose()
})

test('buildLayeredGcodePreview breaks the weld when the width changes sharply', () => {
  // Same path but the second segment jumps width beyond the taper tolerance: the joint must NOT
  // weld (4 rings + 4 cap rings) and every open end gets a cap, so each bead stays closed.
  const gcode = [
    'G90', 'M82',
    '; LAYER_HEIGHT: 0.2',
    '; LINE_WIDTH: 0.42',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2',
    'G1 X10 Y0 E1',
    '; LINE_WIDTH: 0.6',
    'G1 X20 Y0 E2',
  ].join('\n')

  const preview = buildPreview(parseGcodeLayers(gcode))
  const geometry = extrusionGeometry(preview)
  assert.equal(geometry.getAttribute('position').count, (4 + 4) * P)
  // 2 tubes + 4 caps.
  assert.equal(geometry.getIndex()!.count, 2 * P * 6 + 4 * (P - 2) * 3)
  preview.dispose()
})

test('buildLayeredGcodePreview patches the material with the anti-moire normal fade', () => {
  const gcode = [
    'G90', 'M82',
    '; LAYER_HEIGHT: 0.16',
    '; LINE_WIDTH: 0.5',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.16',
    'G1 X10 Y0 E1',
    '; FEATURE: Top surface',
    'G1 X10 Y10 E2',
  ].join('\n')

  const preview = buildPreview(parseGcodeLayers(gcode))
  const mesh = beadMeshes(preview)[0]!
  // Wall beads fade against layer stacking (aBeadFlags 0); flat beads against bead pitch (1).
  const macroUp = mesh.geometry.getAttribute('aBeadFlags')
  assert.equal(macroUp.count, mesh.geometry.getAttribute('position').count)
  assert.equal(macroUp.getX(0), 0)
  assert.equal(macroUp.getX(macroUp.count - 1), 1)
  // Apply the onBeforeCompile patch to a stand-in shader carrying the three.js chunk markers it
  // targets; if a three upgrade renames a chunk, the replacements stop landing and this fails.
  const material = mesh.material as THREE.MeshStandardMaterial
  const shader = {
    uniforms: {} as Record<string, { value: number }>,
    vertexShader: '#include <common>\n#include <project_vertex>',
    fragmentShader: '#include <common>\n#include <normal_fragment_begin>'
  }
  material.onBeforeCompile(shader as never, null as never)
  assert.ok(Math.abs(shader.uniforms.uLayerPitch!.value - 0.16) < 1e-6)
  assert.ok(Math.abs(shader.uniforms.uBeadWidth!.value - 0.5) < 1e-6)
  assert.ok(shader.vertexShader.includes('vBeadWorld = '), 'vertex stage must export the world-position varying')
  assert.ok(shader.fragmentShader.includes('repeatsPerPixel'), 'fragment stage must apply the fade')
  preview.dispose()
})

test('the move slider steps through a purge line and the travel after it in the order they happen', () => {
  const parsed = parseGcodeLayers([
    'G90', 'M83',
    '; FEATURE: Custom',
    'G1 X250 Y0 Z5.8',
    'G1 X290 E10', // H2D nozzle-load line, not a print layer
    '; CHANGE_LAYER',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2',
    'G1 X10 Y0 E1',
    'G1 X10 Y10 E1'
  ].join('\n'))

  const preview = buildPreview(parsed)
  assert.equal(preview.moveCount(0), 3)
  preview.setVisibleLayers(0, { bottomLayer: 0, moveEnd: 1 })
  assert.ok(drawnTriangles(preview).size > 0, 'the first, purge-line move is rendered')

  // When Travel is visible, it occupies its real position between the purge line and the model.
  // The slider must reveal the travel at step 2 without revealing the model's first bead early.
  assert.equal(preview.moveCount(0, { showTravel: true }), 4)
  const travel = preview.object.children.find((child) => (child as THREE.LineSegments).isLineSegments) as THREE.LineSegments
  preview.setVisibleLayers(0, { bottomLayer: 0, showTravel: true, moveEnd: 1 })
  assert.equal(travel.visible, false)
  preview.setVisibleLayers(0, { bottomLayer: 0, showTravel: true, moveEnd: 2 })
  assert.equal(travel.visible, true)
  assert.equal(travel.geometry.drawRange.count, 2)
  preview.dispose()
})

test('buildLayeredGcodePreview allocates exact-size quantized buffers', () => {
  // Mix of welded (90-degree miter), weld-broken (sharp width jump), and isolated segments
  // so the counting pre-pass is exercised across every branch.
  const gcode = [
    'G90', 'M82',
    '; LAYER_HEIGHT: 0.2',
    '; LINE_WIDTH: 0.42',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2',
    'G1 X10 Y0 E1',
    'G1 X10 Y10 E2',
    '; LINE_WIDTH: 0.8',
    'G1 X20 Y10 E3',
  ].join('\n')

  const preview = buildPreview(parseGcodeLayers(gcode))
  const geometry = extrusionGeometry(preview)
  const positions = geometry.getAttribute('position') as THREE.BufferAttribute
  const normals = geometry.getAttribute('normal') as THREE.BufferAttribute
  const colors = geometry.getAttribute('color') as THREE.BufferAttribute
  const index = geometry.getIndex()!
  // The backing ArrayBuffers are trimmed to what welding/caps actually used: the previous
  // worst-case allocation (4 rings per segment) retained the full oversized buffers on
  // dense plates via subarray views.
  assert.equal((positions.array as Float32Array).buffer.byteLength, positions.count * 3 * 4)
  assert.ok(normals.array instanceof Int8Array && normals.normalized, 'normals are int8-normalized')
  assert.equal((normals.array as Int8Array).buffer.byteLength, normals.count * 3)
  assert.ok(colors.array instanceof Uint8Array && colors.normalized, 'colours are uint8-normalized')
  assert.equal((colors.array as Uint8Array).buffer.byteLength, colors.count * 3)
  assert.ok(index.array instanceof Uint16Array, 'small meshes use a uint16 index')
  assert.equal((index.array as Uint16Array).buffer.byteLength, index.count * 2)
  preview.dispose()
})

test('buildLayeredGcodePreview precomputes bounds so freed CPU arrays are never re-read', () => {
  // The renderer frees the CPU arrays after upload (onUpload); its sort pass lazily
  // computes a null boundingSphere in the SAME frame, after the free, so the builder
  // must leave every geometry with bounds already computed.
  const gcode = [
    'G90', 'M82',
    '; LAYER_HEIGHT: 0.2',
    '; LINE_WIDTH: 0.42',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2',
    'G1 X10 Y0 E1',
    'G0 X0 Y0',
  ].join('\n')

  const preview = buildPreview(parseGcodeLayers(gcode))
  for (const child of [...beadMeshes(preview), ...preview.object.children.slice(1)]) {
    const geometry = (child as THREE.Mesh).geometry
    assert.ok(geometry.boundingSphere, `${child.type} boundingSphere precomputed`)
    assert.ok(geometry.boundingBox, `${child.type} boundingBox precomputed`)
  }
  preview.dispose()
})

test('representativeLayerHeight returns the median, robust to adaptive-height outliers', () => {
  assert.ok(Math.abs(representativeLayerHeight(new Float32Array([0.2, 0.2, 0.2, 0.08, 0.28])) - 0.2) < 1e-6)
  // Zero entries are skipped; an empty/zeroed array falls back to the 0.2 default.
  assert.equal(representativeLayerHeight(new Float32Array([])), 0.2)
  assert.ok(Math.abs(representativeLayerHeight(new Float32Array([0, 0, 0.16])) - 0.16) < 1e-6)
})

test('buildLayeredGcodePreview keeps per-layer draw ranges aligned with welded geometry', () => {
  const gcode = [
    'G90', 'M82',
    '; LAYER_HEIGHT: 0.2',
    '; LINE_WIDTH: 0.42',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2',
    'G1 X10 Y0 E1',
    'G1 X10 Y10 E2',
    'G1 Z0.4',
    'G1 X0 Y10 E3',
  ].join('\n')

  const preview = buildPreview(parseGcodeLayers(gcode))
  assert.equal(preview.layerCount, 2)
  // Asserted through what is DRAWN rather than a single draw range: the bead is now one mesh per
  // layer, so "visible" is a per-layer decision plus a range on the top layer alone.
  const totalTriangles = allExtrusionGeometries(preview).reduce((sum, g) => sum + g.getIndex()!.count, 0) / 3
  const singleLayerTriangles = (P * 6 + 2 * (P - 2) * 3) / 3

  preview.setVisibleLayers(1)
  assert.equal(drawnTriangles(preview).size, totalTriangles, 'the whole print draws every triangle')

  preview.setVisibleLayers(1, { bottomLayer: 1 })
  // Single layer 1: one isolated segment = 1 tube + 2 caps.
  assert.equal(drawnTriangles(preview).size, singleLayerTriangles)

  // Within-layer scrub: layer 0 has 2 welded moves; truncating after the first must stop at that
  // move's recorded boundary, and moveEnd 0 hides the whole top layer.
  assert.equal(preview.moveCount(0), 2)
  assert.equal(preview.moveCount(1), 1)
  preview.setVisibleLayers(0, { moveEnd: 1 })
  const truncated = drawnTriangles(preview).size
  assert.ok(truncated > 0 && truncated < totalTriangles - singleLayerTriangles)
  preview.setVisibleLayers(0, { moveEnd: 0 })
  assert.equal(drawnTriangles(preview).size, 0, 'moveEnd 0 draws nothing')
  // moveEnd at/above the move count shows the full layer again.
  preview.setVisibleLayers(0, { moveEnd: 99 })
  assert.equal(drawnTriangles(preview).size, totalTriangles - singleLayerTriangles)
  // No vertex slot escaped initialization (caps/welds only shrink usage; the buffers are trimmed).
  const positions = extrusionGeometry(preview).getAttribute('position')
  for (let i = 0; i < positions.count; i++) {
    assert.ok(Number.isFinite(positions.getX(i)) && Number.isFinite(positions.getY(i)) && Number.isFinite(positions.getZ(i)))
  }
  preview.dispose()
})

/*
 * Winding, checked as pure geometry with no GPU involved.
 *
 * Each triangle's GEOMETRIC normal (from its vertex order) must agree with the OUTWARD normal the
 * builder authored per vertex: `pushVertex` is given an explicit outward direction, so the two
 * agreeing is exactly "this triangle is wound front-side out". That invariant holds for any path
 * shape; an earlier cut of this compared against the solid's centre instead, which is only valid
 * for a CONVEX solid and reported false failures the moment the path turned a corner.
 *
 * It matters because the mesh was drawn `side: DoubleSide`, shading BOTH faces of all 2.6M
 * triangles (measured on a real plate) for back faces a closed bead can never show. Culling them
 * is free only if the winding is consistent, which DoubleSide let us never establish.
 */
function windingReport(geometry: THREE.BufferGeometry): { total: number; inward: number } {
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  const index = geometry.getIndex()
  assert.ok(index, 'indexed geometry')
  assert.ok(normal, 'authored outward normals')

  let inward = 0
  const total = index.count / 3
  for (let t = 0; t < total; t++) {
    const a = index.getX(t * 3), b = index.getX(t * 3 + 1), c = index.getX(t * 3 + 2)
    const ax = position.getX(a), ay = position.getY(a), az = position.getZ(a)
    const bx = position.getX(b), by = position.getY(b), bz = position.getZ(b)
    const cx2 = position.getX(c), cy2 = position.getY(c), cz2 = position.getZ(c)
    // Geometric normal = (B-A) x (C-A); CCW when viewed from the side it faces.
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx2 - ax, vy = cy2 - ay, vz = cz2 - az
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    // Outward reference: the normals the builder authored for these vertices.
    const ox = (normal.getX(a) + normal.getX(b) + normal.getX(c)) / 3
    const oy = (normal.getY(a) + normal.getY(b) + normal.getY(c)) / 3
    const oz = (normal.getZ(a) + normal.getZ(b) + normal.getZ(c)) / 3
    if (nx * ox + ny * oy + nz * oz <= 0) inward += 1
  }
  return { total, inward }
}

test('every bead triangle faces outward, so back-face culling is safe', () => {
  // One straight extrusion: side quads plus a cap at each end.
  const parsed = parseGcodeLayers([
    'G1 Z0.2',
    'G1 X0 Y0',
    'G1 X20 Y0 E5'
  ].join('\n'))
  const preview = buildPreview(parsed)
  let total = 0, inward = 0
  for (const geometry of allExtrusionGeometries(preview)) {
    const report = windingReport(geometry)
    total += report.total; inward += report.inward
  }
  assert.ok(total > 0, 'geometry was built')
  assert.equal(inward, 0, `${inward} of ${total} triangles face inward`)
})

test('winding holds through a welded joint and a direction reversal', () => {
  // A corner welds two segments (shared ring) and reverses direction: the cases where a
  // hand-rolled winding is most likely to flip.
  // E is ABSOLUTE here, so each move must raise it or the parser reads a travel and the corner
  // never gets built (the first cut of this test silently checked one straight segment).
  const parsed = parseGcodeLayers([
    'G1 Z0.2',
    'G1 X0 Y0',
    'G1 X20 Y0 E5',
    'G1 X20 Y20 E10',
    'G1 X0 Y20 E15'
  ].join('\n'))
  assert.equal(parsed.extrusionPositions.length / 6, 3, 'three extrusion segments, not one')
  const { total, inward } = windingReport(extrusionGeometry(buildPreview(parsed)))
  assert.ok(total > 20, 'more than the single-segment case')
  assert.equal(inward, 0, `${inward} of ${total} triangles face inward`)
})

/** Every triangle the preview would actually draw, as a set of "a,b,c" index triples. */
function drawnTriangles(preview: LayeredGcodePreview): Set<string> {
  const drawn = new Set<string>()
  for (const mesh of beadMeshes(preview)) {
    if (!mesh.visible) continue
    const index = mesh.geometry.getIndex()
    if (!index) continue
    const range = mesh.geometry.drawRange
    const start = range.start
    const count = Math.min(range.count === Infinity ? index.count : range.count, index.count - start)
    for (let i = 0; i < count; i += 3) {
      drawn.add(`${index.getX(start + i)},${index.getX(start + i + 1)},${index.getX(start + i + 2)}`)
    }
  }
  return drawn
}

// The bead is split into one mesh PER LAYER so three can sort them front-to-back (`painterSortStable`
// orders opaque objects by ascending camera z, which lets early-Z discard buried fragments). A
// single mesh drew layer 0 first, back-to-front for a top-down camera, so every layer was shaded
// and then painted over. The split must not change WHICH triangles are drawn, only their order.
test('the layer split draws one mesh per layer and nothing else changes', () => {
  const parsed = parseGcodeLayers([
    'G1 Z0.2', 'G1 X0 Y0', 'G1 X20 Y0 E5', 'G1 X20 Y20 E10',
    'G1 Z0.4', 'G1 X0 Y0', 'G1 X20 Y0 E15',
    'G1 Z0.6', 'G1 X0 Y0', 'G1 X20 Y0 E20'
  ].join('\n'))
  const preview = buildPreview(parsed)
  assert.equal(preview.layerCount, 3)
  const meshes = beadMeshes(preview)
  assert.equal(meshes.length, 3, 'one mesh per layer')

  // Each layer's bounds must be its OWN, not the whole print's: the trap when geometries share a
  // position buffer, because computeBoundingSphere would read all of it and cull nothing.
  const zs = meshes.map((mesh) => mesh.geometry.boundingBox!.min.z)
  assert.deepEqual([...zs].sort((a, b) => a - b), zs, 'layer bounds ascend with Z')
  assert.ok(zs[0]! < zs[2]!, 'the bottom layer does not claim the top layer position')

  // Showing everything draws every triangle exactly once.
  preview.setVisibleLayers(2)
  const all = drawnTriangles(preview)
  const totalIndices = meshes.reduce((sum, m) => sum + (m.geometry.getIndex()?.count ?? 0), 0)
  assert.equal(all.size, totalIndices / 3, 'every triangle drawn once, none duplicated')
})

test('scrubbing hides upper layers and truncates the top one, as the single mesh did', () => {
  const parsed = parseGcodeLayers([
    'G1 Z0.2', 'G1 X0 Y0', 'G1 X20 Y0 E5',
    'G1 Z0.4', 'G1 X0 Y0', 'G1 X20 Y0 E10', 'G1 X20 Y20 E15'
  ].join('\n'))
  const preview = buildPreview(parsed)

  preview.setVisibleLayers(1)
  const both = drawnTriangles(preview)
  preview.setVisibleLayers(0)
  const bottomOnly = drawnTriangles(preview)
  assert.ok(bottomOnly.size > 0 && bottomOnly.size < both.size, 'hiding the top layer draws less')
  for (const triangle of bottomOnly) assert.ok(both.has(triangle), 'and draws a SUBSET, not different geometry')

  // The same layer at both ends shows only that one: disjoint from the bottom-only set.
  preview.setVisibleLayers(1, { bottomLayer: 1 })
  const topOnly = drawnTriangles(preview)
  assert.ok(topOnly.size > 0)
  for (const triangle of topOnly) assert.ok(!bottomOnly.has(triangle), 'a bottom layer excludes the ones below it')

  // Truncating the top layer's moves draws strictly fewer than the whole layer.
  preview.setVisibleLayers(1, { bottomLayer: 1, moveEnd: 1 })
  const truncated = drawnTriangles(preview)
  assert.ok(truncated.size > 0 && truncated.size < topOnly.size, 'the move scrub still truncates')
  for (const triangle of truncated) assert.ok(topOnly.has(triangle))
})

test('markers and wipes are scrubbed by layer, and hidden unless switched on', () => {
  // Each layer's wall run travels 10mm and never returns near its start, so no seam is detected
  // and the retract markers are the only ones: the mesh under test is unambiguous.
  const gcode = [
    'G90', 'M83', '; LAYER_HEIGHT: 0.2', '; LINE_WIDTH: 0.42', '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2 F1200',
    'G1 X10 Y0 E1', 'G1 E-0.8',                  // layer 0: one retract marker
    'G1 X20 Y0 Z0.4 E1', 'G1 E-0.8',             // layer 1: one retract marker
    'G1 X30 Y0 Z0.6 E1', 'G1 E-0.8'              // layer 2: one retract marker
  ].join('\n')
  const parsed = parseGcodeLayers(gcode)
  assert.equal([...parsed.markerKinds].filter((kind) => kind === 0).length, 3)
  assert.equal([...parsed.markerKinds].filter((kind) => kind === 2).length, 0, 'no loop closed')

  const preview = buildPreview(parsed)
  const markerMeshes = preview.object.children.filter((child) => (child as THREE.Mesh).isMesh) as THREE.Mesh[]
  assert.equal(markerMeshes.length, 1, 'only the retract kind has any markers, so only it is added')
  const retracts = markerMeshes[0]!

  preview.setVisibleLayers(2)
  assert.equal(retracts.visible, false, 'markers are off unless the legend asks for them')

  preview.setVisibleLayers(2, { markers: { retract: true } })
  assert.equal(retracts.visible, true)
  const allLayers = retracts.geometry.drawRange.count
  assert.ok(allLayers > 0)

  preview.setVisibleLayers(0, { markers: { retract: true } })
  assert.equal(retracts.geometry.drawRange.start, 0)
  assert.ok(retracts.geometry.drawRange.count < allLayers, 'scrubbing down draws fewer markers')

  preview.setVisibleLayers(2, { markers: { retract: true }, bottomLayer: 2 })
  assert.ok(retracts.geometry.drawRange.start > 0, 'single layer starts partway in')
  preview.dispose()
})

test('setViewMode repaints the bead colours and back again', () => {
  const gcode = [
    'G90', 'M82', '; LAYER_HEIGHT: 0.2', '; LINE_WIDTH: 0.42',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2 F600',
    'G1 X10 Y0 E1 F600',      // slow
    '; FEATURE: Sparse infill',
    'G1 X10 Y10 E2 F6000'     // ten times faster, and a different feature
  ].join('\n')
  const preview = buildPreview(parseGcodeLayers(gcode))
  const colors = extrusionGeometry(preview).getAttribute('color') as THREE.BufferAttribute
  const snapshot = () => Array.from(colors.array as Uint8Array)

  const feature = snapshot()
  const versionBefore = colors.version
  preview.setViewMode('speed', { showTravel: false })
  const speed = snapshot()
  assert.notDeepEqual(speed, feature, 'switching to a range view must repaint')
  // `needsUpdate` is a write-only setter in three (it bumps `version`), so the re-upload signal
  // has to be read off the version, not off the property that was assigned.
  assert.ok(colors.version > versionBefore, 'the attribute must be flagged for re-upload')

  // The two segments differ in speed, so they must differ in colour under the Speed view.
  assert.notEqual(speed.slice(0, 3).join(','), speed.slice(-3).join(','))

  preview.setViewMode('feature', { showTravel: false })
  assert.deepEqual(snapshot(), feature, 'returning to the feature view restores the original colours')
  preview.dispose()
})

test('the colour buffers survive the upload free that releases every other array', () => {
  // The memory contract changed for #92: geometry arrays are still freed after upload, but the
  // colour arrays are KEPT so a view-mode switch can rewrite them. Freeing one is not a slow
  // path, it is a crash, because three would then upload from a null array on needsUpdate.
  const gcode = [
    'G90', 'M82', '; LAYER_HEIGHT: 0.2', '; LINE_WIDTH: 0.42', '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2 F1200', 'G1 X10 Y0 E1', 'G0 X0 Y0'
  ].join('\n')
  const preview = buildPreview(parseGcodeLayers(gcode))
  const geometry = extrusionGeometry(preview)
  const travel = preview.object.children.find(
    (child) => (child as unknown as { isLineSegments?: boolean }).isLineSegments
  ) as THREE.LineSegments

  const attributes: THREE.BufferAttribute[] = [
    geometry.getAttribute('position') as THREE.BufferAttribute,
    geometry.getAttribute('normal') as THREE.BufferAttribute,
    geometry.getAttribute('color') as THREE.BufferAttribute,
    travel.geometry.getAttribute('position') as THREE.BufferAttribute,
    travel.geometry.getAttribute('color') as THREE.BufferAttribute
  ]
  // Run the callbacks exactly as the renderer does after uploading each buffer.
  for (const attribute of attributes) attribute.onUploadCallback.call(attribute)

  assert.equal(geometry.getAttribute('position').array, null, 'positions are still freed')
  assert.equal(geometry.getAttribute('normal').array, null, 'normals are still freed')
  assert.ok(geometry.getAttribute('color').array instanceof Uint8Array, 'bead colours are kept')
  assert.equal(travel.geometry.getAttribute('position').array, null, 'travel positions are still freed')
  assert.ok(travel.geometry.getAttribute('color').array instanceof Uint8Array, 'travel colours are kept')

  // And the kept buffers are genuinely usable afterwards.
  preview.setViewMode('flow', { showTravel: true })
  preview.dispose()
})

test('travel spans every visible layer, not just the top one', () => {
  // BambuStudio tests travel against the full visible layer range (LegacyRenderer.cpp:1866-1871).
  // Showing only the top layer's travel hid what travel is looked at for: where the head goes
  // between the parts of a print, which is a question about the print, not about one layer.
  const gcode = [
    'G90', 'M82', '; LAYER_HEIGHT: 0.2', '; LINE_WIDTH: 0.42', '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2 F1200',
    'G1 X10 Y0 E1', 'G0 X20 Y0',            // layer 0: one bead, one travel
    'G1 X20 Y0 Z0.4 E2', 'G0 X30 Y0',       // layer 1: one bead, one travel
    'G1 X30 Y0 Z0.6 E3', 'G0 X40 Y0'        // layer 2: one bead, one travel
  ].join('\n')
  const preview = buildPreview(parseGcodeLayers(gcode))
  const travel = preview.object.children.find(
    (child) => (child as unknown as { isLineSegments?: boolean }).isLineSegments
  ) as THREE.LineSegments

  preview.setVisibleLayers(2, { showTravel: true })
  assert.equal(travel.visible, true)
  assert.equal(travel.geometry.drawRange.start, 0, 'travel starts at the bottom visible layer')
  assert.equal(travel.geometry.drawRange.count, 6, 'all three layers of travel (2 verts each)')

  preview.setVisibleLayers(1, { showTravel: true })
  assert.equal(travel.geometry.drawRange.count, 4, 'scrubbing down drops the hidden layer travel')

  preview.setVisibleLayers(2, { showTravel: true, bottomLayer: 2 })
  assert.equal(travel.geometry.drawRange.start, 4, 'single layer isolates that layer travel')
  assert.equal(travel.geometry.drawRange.count, 2)

  preview.setVisibleLayers(2, { showTravel: false })
  assert.equal(travel.visible, false)
  preview.dispose()
})

test('hidden line types and filaments leave the scene and the move slider, and come back', () => {
  const preview = buildPreview(parseGcodeLayers([
    'G90', 'M83', 'T0', '; FEATURE: Outer wall', 'G1 X0 Y0 Z0.2 F1200', 'G1 X10 Y0 E1',
    '; FEATURE: Sparse infill', 'G1 X10 Y10 E1', 'T1', 'G1 X0 Y10 E1'
  ].join('\n')))
  const hiddenVertices = () => {
    const flags = extrusionGeometry(preview).getAttribute('aBeadFlags')
    return Array.from({ length: flags.count }, (_, vertex) => flags.getX(vertex)).filter((flag) => flag >= 2).length
  }
  const vertices = extrusionGeometry(preview).getAttribute('position').count
  assert.equal(preview.moveCount(0), 3)
  assert.equal(hiddenVertices(), 0)

  const infill = preview.moveAt(0)!.role!
  preview.setHidden({ features: new Set([infill]) })
  assert.equal(preview.moveCount(0), 1)
  assert.equal(preview.moveAt(0)!.x, 10, 'the slider now rests on the wall')
  assert.ok(hiddenVertices() > 0 && hiddenVertices() < vertices)

  preview.setHidden({ filaments: new Set([0]) })
  assert.equal(preview.moveCount(0), 1, 'a new choice replaces the last one')
  assert.equal(preview.moveAt(0)!.filament, 1)

  // As after an upload, which frees the static buffers.
  ;(extrusionGeometry(preview).getAttribute('aBeadFlags') as unknown as { array: unknown }).array = null
  preview.setHidden({})
  assert.equal(preview.moveCount(0), 3)
  assert.equal(hiddenVertices(), 0)
  preview.dispose()
})

test('filament and object views paint each value its own colour and the rest grey', () => {
  const preview = buildPreview(parseGcodeLayers(TWO_OBJECTS))
  const colors = () => {
    const attribute = extrusionGeometry(preview).getAttribute('color')
    return new Set(Array.from({ length: attribute.count }, (_, vertex) =>
      [attribute.getX(vertex), attribute.getY(vertex), attribute.getZ(vertex)].map((channel) => Math.round(channel * 255)).join()))
  }
  preview.setViewMode('filament', { filamentColors: { 0: 0xff0000, 1: 0x0000ff } })
  assert.deepEqual([...colors()].sort(), ['0,0,255', '255,0,0'])
  preview.setViewMode('filament', { filamentColors: { 0: 0xff0000 } })
  assert.equal(colors().size, 2, 'a filament without a colour is grey, not a feature colour')
  preview.setViewMode('object')
  assert.equal(colors().size, 3, 'two objects and the part that belongs to neither')
  preview.dispose()
})

test('setLayerTimes repaints the Layer time view from the times to show', () => {
  const preview = buildPreview(parseGcodeLayers(RACK_GCODE))
  const colorsOf = () => [...(allExtrusionGeometries(preview)[0]!.getAttribute('color').array as Uint8Array)].join()
  preview.setViewMode('layerTime')
  const estimated = colorsOf()
  // Make the other layer the slow one: the first layer moves to the other end of the ramp.
  preview.setLayerTimes([1, 100])
  preview.setViewMode('layerTime')
  assert.notEqual(colorsOf(), estimated)
  preview.dispose()
})

for (const [method, build] of BOTH_METHODS) test(`moveAt describes the move the slider rests on, for lines, travel and none (${method})`, () => {
  const preview = build(parseGcodeLayers(RACK_GCODE))
  const first = preview.moveAt(0, { moveEnd: 1 })
  assert.equal(first?.kind, 'extrusion')
  assert.ok(Math.abs(first!.x - 10) < 0.01 && Math.abs(first!.y) < 0.01 && Math.abs(first!.z - 0.2) < 0.01)
  assert.equal(first!.speed, 10)
  assert.equal(first!.filament, 0)
  assert.equal(first!.nozzle, 1)
  assert.equal(first!.role, 2)

  // The whole layer: its last line is the support line on the second filament.
  const last = preview.moveAt(0)
  assert.equal(last?.role, 13)
  assert.equal(last?.nozzle, 0)

  // Travel joins the list only while it is shown.
  const travel = preview.moveAt(1, { showTravel: true })
  assert.equal(travel?.kind, 'travel')
  assert.equal(travel?.width, null)
  assert.ok(Math.abs(travel!.x - 5) < 0.01)
  assert.equal(preview.moveAt(1)?.kind, 'extrusion')
  assert.equal(preview.moveAt(0, { moveEnd: 0 }), null)
  preview.dispose()
})

for (const [method, build] of BOTH_METHODS) test(`the toolhead pointer joins the scene only when asked for, and sits on the move (${method})`, () => {
  const preview = build(parseGcodeLayers(RACK_GCODE))
  const before = preview.object.children.length
  preview.setVisibleLayers(0, { moveEnd: 1 })
  assert.equal(preview.object.children.length, before)
  preview.setVisibleLayers(0, { moveEnd: 1, toolhead: true })
  const pointer = preview.object.children[preview.object.children.length - 1]!
  assert.equal(preview.object.children.length, before + 1)
  assert.equal(pointer.visible, true)
  assert.ok(Math.abs(pointer.position.x - 10) < 0.01)
  preview.setVisibleLayers(0, { moveEnd: 1 })
  assert.equal(pointer.visible, false)
  preview.dispose()
})
