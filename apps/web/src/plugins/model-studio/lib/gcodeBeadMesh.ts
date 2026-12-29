/**
 * Every bead of a plate written out as triangles: the shape the preview draws below the heavy-plate
 * limit (`gcodePreviewData.ts`). `gcodeBeadMeshView.ts` puts it on screen.
 *
 * Pure: no THREE, because it runs in `gcodePreviewWorker.ts` and its arrays transfer back.
 */
import type { ParsedGcodeLayers } from './gcodeParse'
import {
  beadHeightOf,
  beadWidthOf,
  joinsNextBead,
  liesFlat,
  linearFeatureColor,
  BEAD_CAP_TRIANGLES,
  BEAD_PROFILE,
  BEAD_SIDE_TRIANGLES,
  DEGENERATE_SEGMENT_LENGTH,
  type BeadJoint
} from './gcodeBeadShape'

/** Every bead of a plate as triangles, layer by layer. All arrays transfer between threads. */
export interface BeadMeshData {
  kind: 'mesh'
  /** Vertex positions, xyz in G-code millimetres. */
  positions: Float32Array
  /** Outward normals, xyz as signed normalized bytes. */
  normals: Int8Array
  /** LINEAR rgb bytes: vertex colours bypass three's sRGB conversion. */
  colors: Uint8Array
  /** 1 where the bead lies flat, 0 where it belongs to a wall (see `liesFlat`). */
  macroUps: Uint8Array
  indices: Uint16Array | Uint32Array
  /**
   * Where each segment's own vertices begin, with a final entry holding the total
   * (length = segment count + 1).
   *
   * `[start[i], start[i+1])` is exactly what segment `i` pushed, so a view-mode switch can repaint
   * one segment without re-deriving the weld decisions. A degenerate segment pushed nothing and
   * has `start[i] === start[i+1]`. A WELDED joint ring belongs to the EARLIER segment (which
   * pushed it as its end ring), so the tube gradates from one segment's value to the next's,
   * which is what makes a speed change read as a gradient rather than a hard seam.
   */
  segmentVertexStart: Uint32Array
  /** Cumulative index count at the END of each layer (drives the layer slider draw range). */
  layerIndexEnd: number[]
  /**
   * Cumulative VERTEX count at the end of each layer. Vertices are emitted layer by layer, so this
   * gives each layer a contiguous range within the one position buffer they all share.
   */
  layerVertexEnd: number[]
  /** Six numbers per layer (min xyz, max xyz); an empty layer holds an inverted box. */
  layerBounds: Float32Array
  /** Draw-range end after each parsed extrusion segment (degenerate segments retain the prior end). */
  segmentIndexEnd: Uint32Array
}

/**
 * Build the merged extrusion mesh (see `gcodeBeadMeshView.ts`). Two passes over
 * the parsed segments: the first records each joint's weld/miter decision and counts
 * exactly how many vertices/indices the welded tubes and caps need; the second fills
 * exact-size buffers. (The previous single pass allocated the no-weld worst case, four
 * rings per segment, which over-allocated hundreds of MB on a dense multi-hour plate and
 * kept it alive via subarray views.) Vertex data is quantized where precision allows:
 * int8 normalized normals, uint8 normalized colours, uint8 macro-up flags, and a uint16
 * index when the mesh is small enough; positions stay float32.
 */
export function buildBeadMeshData(parsed: ParsedGcodeLayers): BeadMeshData {
  const pos = parsed.extrusionPositions
  const roles = parsed.extrusionRoles
  const segCount = pos.length / 6 // 2 vertices (6 floats) per segment
  const P = BEAD_PROFILE.length

  // Pass 1: weld/miter decision per segment, STORED, so pass 2 cannot diverge from the
  // counted sizes, plus the exact vertex/index totals.
  const jointWeld = new Uint8Array(segCount)
  const jointPx = new Float32Array(segCount)
  const jointPy = new Float32Array(segCount)
  const jointHalfW = new Float32Array(segCount)
  const joint: BeadJoint = { px: 0, py: 0, halfWidth: 0 }
  let vertexCount = 0
  let indexCount = 0
  for (let layer = 0; layer < parsed.layerCount; layer++) {
    const startSeg = (layer > 0 ? parsed.extrusionLayerEnd[layer - 1]! : 0) / 2
    const endSeg = parsed.extrusionLayerEnd[layer]! / 2
    let weldedFromPrev = false
    for (let seg = startSeg; seg < endSeg; seg++) {
      const o = seg * 6
      const ax = pos[o]!, ay = pos[o + 1]!
      const bx = pos[o + 3]!, by = pos[o + 4]!
      const segDx = bx - ax, segDy = by - ay
      const len = Math.hypot(segDx, segDy)
      if (len < DEGENERATE_SEGMENT_LENGTH) { weldedFromPrev = false; continue }
      const nx = -segDy / len, ny = segDx / len // perpendicular unit (in the bed plane)

      if (joinsNextBead(parsed, seg, endSeg, nx, ny, joint)) {
        jointWeld[seg] = 1
        jointPx[seg] = joint.px
        jointPy[seg] = joint.py
        jointHalfW[seg] = joint.halfWidth
      }

      const weldNext = jointWeld[seg] === 1
      // Start ring + its cap ring unless welded into; end ring always; end cap ring unless welding on.
      vertexCount += (weldedFromPrev ? 0 : 2 * P) + P + (weldNext ? 0 : P)
      // P side quads; a (P-2)-triangle cap fan per open end.
      const openEnds = (weldedFromPrev ? 0 : 1) + (weldNext ? 0 : 1)
      indexCount += (BEAD_SIDE_TRIANGLES + openEnds * BEAD_CAP_TRIANGLES) * 3
      weldedFromPrev = weldNext
    }
  }

  // Pass 2: fill the exact-size buffers.
  const positions = new Float32Array(vertexCount * 3)
  const normals = new Int8Array(vertexCount * 3)
  const colors = new Uint8Array(vertexCount * 3)
  const macroUps = new Uint8Array(vertexCount)
  const indices = vertexCount > 65536 ? new Uint32Array(indexCount) : new Uint16Array(indexCount)
  const layerIndexEnd: number[] = []
  const layerVertexEnd: number[] = []
  const segmentIndexEnd = new Uint32Array(segCount)
  let vCount = 0
  let iCount = 0

  let cr = 255, cg = 255, cb = 255
  let macroUp = 0
  const pushVertex = (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
    const o = vCount * 3
    positions[o] = x; positions[o + 1] = y; positions[o + 2] = z
    normals[o] = Math.round(nx * 127); normals[o + 1] = Math.round(ny * 127); normals[o + 2] = Math.round(nz * 127)
    colors[o] = cr; colors[o + 1] = cg; colors[o + 2] = cb
    macroUps[vCount] = macroUp
    return vCount++
  }
  /**
   * A side quad, wound so its front face points OUT of the bead. Orientation is load-bearing now
   * that the mesh is back-face culled: `gcodePreview.test.ts` asserts every triangle's geometric
   * normal agrees with the outward normal `pushVertex` authored for it.
   */
  const pushQuad = (a: number, b: number, c: number, d: number) => {
    indices[iCount++] = a; indices[iCount++] = c; indices[iCount++] = b
    indices[iCount++] = a; indices[iCount++] = d; indices[iCount++] = c
  }
  /**
   * Close an open tube end: duplicate the ring with flat axial normals (so the cap does not
   * inherit the ring's radial shading) and fan over it. `flip` runs the fan the other way for the
   * cap that faces backwards, so both end up front-side out.
   */
  const pushCap = (ringBase: number, nx: number, ny: number, flip: boolean) => {
    const base = vCount
    for (let p = 0; p < P; p++) {
      const o = (ringBase + p) * 3
      pushVertex(positions[o]!, positions[o + 1]!, positions[o + 2]!, nx, ny, 0)
    }
    // The two caps face OPPOSITE ways, so one fan has to run the other way round; emitting both in
    // the same order left every path with one inward-facing end, invisible only because the mesh
    // was double-sided.
    for (let p = 1; p < P - 1; p++) {
      indices[iCount++] = base
      indices[iCount++] = flip ? base + p + 1 : base + p
      indices[iCount++] = flip ? base + p : base + p + 1
    }
  }
  /** Emit one profile ring at (cx,cy) offset along the unit perp (px,py), scaled by halfW. */
  const pushRing = (cx: number, cy: number, px: number, py: number, halfW: number, bot: number, layerHeight: number): number => {
    const base = vCount
    for (let p = 0; p < P; p++) {
      const u = BEAD_PROFILE[p]![0] * halfW
      const v = bot + BEAD_PROFILE[p]![1] * layerHeight
      const nu = BEAD_PROFILE[p]![2], nv = BEAD_PROFILE[p]![3]
      pushVertex(cx + px * u, cy + py * u, v, px * nu, py * nu, nv)
    }
    return base
  }

  const segmentVertexStart = new Uint32Array(segCount + 1)
  for (let layer = 0; layer < parsed.layerCount; layer++) {
    const startSeg = (layer > 0 ? parsed.extrusionLayerEnd[layer - 1]! : 0) / 2
    const endSeg = parsed.extrusionLayerEnd[layer]! / 2
    // Ring carried over from the previous segment when it welds into this one.
    let weldRingBase = -1
    for (let seg = startSeg; seg < endSeg; seg++) {
      // Recorded BEFORE the degenerate check so every segment index has an entry, including the
      // ones that push nothing: a view-mode repaint indexes this by segment, not by drawn run.
      segmentVertexStart[seg] = vCount
      const o = seg * 6
      const ax = pos[o]!, ay = pos[o + 1]!, az = pos[o + 2]!
      const bx = pos[o + 3]!, by = pos[o + 4]!
      let dx = bx - ax, dy = by - ay
      const len = Math.hypot(dx, dy)
      if (len < DEGENERATE_SEGMENT_LENGTH) {
        weldRingBase = -1
        segmentIndexEnd[seg] = iCount
        continue
      }
      dx /= len; dy /= len
      const nx = -dy, ny = dx
      const halfW = beadWidthOf(parsed, seg) / 2
      const layerHeight = beadHeightOf(parsed, seg)
      const bot = az - layerHeight
      const color = linearFeatureColor(roles[seg]!)
      cr = color >> 16; cg = (color >> 8) & 0xff; cb = color & 0xff
      macroUp = liesFlat(roles[seg]!)

      // Joint decision from pass 1 (identical by construction).
      const weldNext = jointWeld[seg] === 1
      const endPx = weldNext ? jointPx[seg]! : nx
      const endPy = weldNext ? jointPy[seg]! : ny
      const endHalfW = weldNext ? jointHalfW[seg]! : halfW

      const startBase = weldRingBase >= 0 ? weldRingBase : pushRing(ax, ay, nx, ny, halfW, bot, layerHeight)
      if (weldRingBase < 0) pushCap(startBase, -dx, -dy, true)
      const endBase = pushRing(bx, by, endPx, endPy, endHalfW, bot, layerHeight)
      if (!weldNext) pushCap(endBase, dx, dy, false)
      weldRingBase = weldNext ? endBase : -1

      // Connect the two rings into a closed tube (P side quads), wound outward: see pushQuad.
      for (let p = 0; p < P; p++) {
        const p1 = (p + 1) % P
        pushQuad(startBase + p, endBase + p, endBase + p1, startBase + p1)
      }
      segmentIndexEnd[seg] = iCount
    }
    layerIndexEnd.push(iCount)
    layerVertexEnd.push(vCount)
  }

  // A silent mismatch would render garbage from misaligned buffers; fail loudly instead.
  if (vCount !== vertexCount || iCount !== indexCount) {
    throw new Error(`G-code preview geometry mismatch: emitted ${vCount}/${iCount} vertices/indices, counted ${vertexCount}/${indexCount}`)
  }

  segmentVertexStart[segCount] = vCount
  return {
    kind: 'mesh',
    positions,
    normals,
    colors,
    macroUps,
    indices,
    segmentVertexStart,
    layerIndexEnd,
    layerVertexEnd,
    layerBounds: measureLayerBounds(positions, layerVertexEnd),
    segmentIndexEnd
  }
}

/** Each layer's own bounding box, six numbers per layer (min xyz, max xyz). */
function measureLayerBounds(positions: Float32Array, layerVertexEnd: number[]): Float32Array {
  const bounds = new Float32Array(layerVertexEnd.length * 6)
  for (let layer = 0; layer < layerVertexEnd.length; layer++) {
    let minX = Infinity, minY = Infinity, minZ = Infinity
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
    const end = layerVertexEnd[layer]! * 3
    for (let o = (layer > 0 ? layerVertexEnd[layer - 1]! : 0) * 3; o < end; o += 3) {
      const x = positions[o]!, y = positions[o + 1]!, z = positions[o + 2]!
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
    }
    bounds.set([minX, minY, minZ, maxX, maxY, maxZ], layer * 6)
  }
  return bounds
}
