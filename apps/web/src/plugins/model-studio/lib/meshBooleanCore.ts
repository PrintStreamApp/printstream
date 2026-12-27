/**
 * The CSG evaluation itself, with no DOM and no React: importable from a Web Worker.
 *
 * Split from `meshBoolean.ts` (which owns the RULES: validation, the operand lists, the consumption
 * plan) so the same evaluation can run in `meshToolWorker.ts` and, when that mechanism is
 * unavailable, on the main thread. Nothing here touches `window`, `document` or a three.js renderer
 * -- it builds geometry, evaluates, and hands back a plain triangle soup.
 *
 * The closed-solid gate lives HERE rather than with the rules, and runs inside the evaluation
 * itself, because it is the same cost class as the boolean (about a second on a 663k-triangle
 * operand) and so belongs on whichever thread is doing the work. That is also why its refusal
 * carries an operand INDEX: the worker knows which operand failed, and only the caller knows what
 * the user calls it.
 *
 * Counterparts: `meshToolWorker.ts` (the wire contract), `meshBooleanClient.ts` (how the page asks
 * for one) and `meshToolWorkerClient.ts` (the queue, the deadline, and the fallback that keeps a
 * worker-less environment working).
 */
import * as THREE from 'three'
import { repairImportedMeshGeometry } from '@printstream/shared/three-mf'
import type { Brush as BrushType } from 'three-bvh-csg'
import type { MeshBooleanOperation } from './meshBoolean'
import { healTriangleSoupTJunctions } from './meshTJunctions'
import { analyzeSoupTopology } from './meshTopology'
import { MeshToolDataError } from './meshToolErrors'
import { reprojectPaint, type PaintReprojection, type PaintSource } from './paintReproject'

/**
 * The CSG engine, fetched on FIRST USE rather than with the editor.
 *
 * It is only needed by someone who runs a boolean, so a static import would put it in the editor's
 * chunk for everyone who opens a project. Cached because the second boolean should not wait on the
 * network, and awaited as a promise so two quick operations share one fetch.
 */
let enginePromise: Promise<typeof import('three-bvh-csg')> | null = null
function loadCsgEngine(): Promise<typeof import('three-bvh-csg')> {
  enginePromise ??= import('three-bvh-csg')
  return enginePromise
}

/** A soup as geometry the evaluator can take. */
function brushFor(engine: typeof import('three-bvh-csg'), soup: Float32Array): BrushType {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(soup.slice(), 3))
  geometry.computeVertexNormals()
  const brush = new engine.Brush(geometry)
  brush.updateMatrixWorld()
  return brush
}

/** Read a brush's evaluated geometry back out as a plain soup. */
function soupFrom(brush: BrushType): Float32Array {
  const geometry = brush.geometry
  const nonIndexed = geometry.index ? geometry.toNonIndexed() : geometry
  const position = nonIndexed.getAttribute('position')
  const soup = new Float32Array(position.array.length)
  soup.set(position.array as Float32Array)
  if (nonIndexed !== geometry) nonIndexed.dispose()
  return soup
}

/**
 * A brush's geometry as the operation's ANSWER: read out, then healed.
 *
 * The evaluator subdivides a face where the other solid crosses it without subdividing the
 * neighbour sharing the crossed edge, so its output carries T-junctions and `isClosedSoup` refuses
 * it -- which made a boolean over a boolean's own result fail as "not a closed solid" on geometry
 * nothing was wrong with. Healing on the way OUT means every consumer gets the honest mesh: the
 * staged STL, the next boolean, and the slice. See `meshTJunctions.ts` for why the mesh is repaired
 * rather than the gate relaxed.
 */
function resultSoupFrom(brush: BrushType): Float32Array {
  return healTriangleSoupTJunctions(soupFrom(brush))
}

/**
 * Evaluate one operation over two groups of WORLD-space soups.
 *
 * `operandsB` is used by `difference` only, where the result is (everything in A) minus (everything in
 * B); union and intersection fold `operandsA` alone. Folding rather than a single n-ary call because the
 * evaluator is binary, and folding intersection is the only way to express "the volume common to all
 * of them" without special-casing the count.
 *
 * Returns an empty soup when the operation leaves nothing behind, which is a real answer -- two
 * shapes that do not touch have no intersection -- and which the caller must not treat as failure
 * without saying so.
 */
export async function evaluateMeshBooleanSoups(
  operation: MeshBooleanOperation,
  operandsA: Float32Array[],
  operandsB: Float32Array[] = [],
  onProgress?: MeshBooleanProgressListener,
  /** Which operands, by place in `[...operandsA, ...operandsB]`, the user asked to have repaired. */
  repaired: readonly number[] = []
): Promise<Float32Array> {
  onProgress?.({ stage: 'preparing', fraction: null })
  // THE gate, run here rather than at the call site so it lands on whichever thread is doing the
  // work: it costs about a second on a 663k-triangle operand, which is precisely the main-thread
  // freeze the worker exists to avoid.
  const operands = [...operandsA, ...operandsB].map((soup, index) => closedOperand(soup, index, repaired.includes(index)))
  const listA = operands.slice(0, operandsA.length)
  const listB = operands.slice(operandsA.length)
  const engine = await loadCsgEngine()
  const csgOperation = {
    union: engine.ADDITION,
    difference: engine.SUBTRACTION,
    intersection: engine.INTERSECTION
  } as const
  const evaluator = new engine.Evaluator()
  // One material for the result: the operands' groups mean nothing once the solids are merged.
  evaluator.useGroups = false
  // ONLY what our soups carry. The evaluator's default list includes `uv`, and it dereferences each
  // named attribute unconditionally, so leaving the default in place throws on printable geometry --
  // which never has texture coordinates -- rather than simply ignoring the missing one.
  evaluator.attributes = ['position', 'normal']

  // The engine combines two solids at a time and reports nothing while it does, so progress is
  // counted in those steps. With one step there is nothing to count and the bar shows no extent.
  const steps = operation === 'difference'
    ? Math.max(0, listA.length - 1) + Math.max(0, listB.length - 1) + (listB.length > 0 ? 1 : 0)
    : Math.max(0, listA.length - 1)
  let stepsDone = 0
  const reportStep = () => onProgress?.({ stage: 'computing', fraction: steps > 1 ? stepsDone / steps : null })
  reportStep()
  const combine = (a: BrushType, b: BrushType, op: MeshBooleanOperation): BrushType => {
    const combined = evaluator.evaluate(a, b, csgOperation[op])
    stepsDone += 1
    reportStep()
    return combined
  }

  const fold = (soups: Float32Array[], op: MeshBooleanOperation): BrushType | null => {
    if (soups.length === 0) return null
    let accumulated = brushFor(engine, soups[0]!)
    for (let i = 1; i < soups.length; i++) {
      accumulated = combine(accumulated, brushFor(engine, soups[i]!), op)
    }
    return accumulated
  }

  if (operation === 'difference') {
    // Each side is unioned first, so "A minus B" means the whole of A minus the whole of B rather
    // than a chain whose answer would depend on the order the user happened to add things.
    const a = fold(listA, 'union')
    const b = fold(listB, 'union')
    if (!a) return new Float32Array(0)
    if (!b) return resultSoupFrom(a)
    return resultSoupFrom(combine(a, b, 'difference'))
  }
  const folded = fold(listA, operation)
  return folded ? resultSoupFrom(folded) : new Float32Array(0)
}

/** Where a running boolean has got to. `fraction` is null while the extent is not known. */
export interface MeshBooleanProgress {
  stage: 'preparing' | 'computing' | 'painting'
  fraction: number | null
}

export type MeshBooleanProgressListener = (progress: MeshBooleanProgress) => void

/** The operands' painting and materials, for a result that is to keep them. */
export interface MeshBooleanPaintJob {
  /** Every operand mesh, in the frame of the operand soups. */
  sources: PaintSource[]
  /** The material the result's unpainted faces will print in. */
  resultFilamentId: number
}

/** A boolean's result: its triangles, and the painting carried onto them by triangle number. */
export type MeshBooleanResult = PaintReprojection

/**
 * {@link evaluateMeshBooleanSoups}, then the operands' painting and materials carried onto the
 * result. Both run here so that both land on whichever thread is doing the work.
 */
export async function evaluateMeshBooleanJob(
  operation: MeshBooleanOperation,
  listA: Float32Array[],
  listB: Float32Array[],
  paint: MeshBooleanPaintJob | null,
  onProgress?: MeshBooleanProgressListener,
  repaired: readonly number[] = []
): Promise<MeshBooleanResult> {
  const soup = await evaluateMeshBooleanSoups(operation, listA, listB, onProgress, repaired)
  if (!paint || soup.length === 0) return { soup, paint: {}, coarsened: false }
  onProgress?.({ stage: 'painting', fraction: 0 })
  return reprojectPaint(soup, paint.sources, paint.resultFilamentId, (fraction) => {
    onProgress?.({ stage: 'painting', fraction })
  })
}

/**
 * Re-express a WORLD-space soup in an object's own frame, in place on a copy.
 *
 * The part-mode result arrives in world space (that is what `collectWorldTriangles` produces) but an
 * added part's soup is read RELATIVE to its host: the mesh hangs on the rotor, whose local space is
 * 3MF object space, so the triangles have to be pulled back through the rotor's inverse and the
 * part left at an identity placement. Getting this wrong does not throw -- it puts the new volume
 * somewhere plausible and wrong, which on a rotated or scaled host is nowhere near the geometry it
 * was cut from.
 *
 * Takes the INVERSE matrix rather than the rotor so this stays free of the scene graph and can be
 * checked against a known transform.
 */
export function toObjectLocalSoup(soup: Float32Array, worldToObject: THREE.Matrix4): Float32Array {
  const local = soup.slice()
  const vertex = new THREE.Vector3()
  for (let i = 0; i < local.length; i += 3) {
    vertex.set(local[i]!, local[i + 1]!, local[i + 2]!).applyMatrix4(worldToObject)
    local[i] = vertex.x
    local[i + 1] = vertex.y
    local[i + 2] = vertex.z
  }
  return local
}

/**
 * Whether a soup encloses a volume: the gate that keeps a boolean honest.
 *
 * CSG asks "is this point inside?", which has no answer for a surface with a boundary, and it does
 * not fail on one -- it returns plausible geometry that slices into nonsense. So an operand with a
 * hole is refused before it can be combined.
 *
 * Vertex identity is BIT-EXACT, with no tolerance and no rounding, and that is a correctness
 * property rather than a shortcut. `meshParseCore` preserves source positions when it expands
 * indexed meshes and computes shading, so shared corners hold identical floats and exact keys
 * recover the original connectivity exactly. `applyMatrix4` is deterministic, so that survives the world
 * transform too (measured on a 663k-triangle model: 994,844 edges, zero boundary, in local and world
 * space alike, and identical to what a 0.1-micron grid reports).
 *
 * What must NOT be done here, both tried and both wrong:
 *
 *  - **Do not weld.** `repairImportedMeshGeometry` merges at a tolerance scaled to the model's
 *    diagonal (0.063mm on that model), which is coarser than a dense mesh's real features: it merged
 *    599 vertices, dropped the 1,198 triangles that collapsed, and left 10 holes in a mesh that was
 *    watertight. A repair is a repair, not an oracle: it is tried on a mesh already found open, and
 *    its result goes through this same check.
 *  - **Do not reject over-shared edges.** That same model has 220 edges used by more than two
 *    triangles, as does any pair of solids meeting along an edge. Non-manifold is not open, and it
 *    is only openness that CSG cannot answer.
 *
 * Duplicate facets are COLLAPSED rather than rejected, because a real model can carry a few (17 in
 * that same mesh) and still be perfectly closed. Collapsing is what catches the export that writes
 * every facet twice: doubling puts every edge at four uses, which passes a "no edge used once" rule
 * on a shell that is wide open.
 */
export function isClosedSoup(soup: Float32Array): boolean {
  const topology = analyzeSoupTopology(soup)
  // Nothing to analyse is NOT the same as nothing wrong: an empty soup and an all-degenerate one
  // both bound no volume, so they are refused rather than passing vacuously.
  if (topology === null) return false
  // A BOUNDARY edge (used once) is the failure. Over-sharing is not: two solids meeting along an
  // edge are non-manifold yet still bound a volume, which is all CSG needs. The measured model has
  // 220 such edges and slices perfectly.
  for (const count of topology.edgeUses.values()) if (count < 2) return false
  return true
}

/**
 * A mesh with its hairline cracks closed by the repair a save runs, or null when it stays open.
 *
 * The repair only merges corners that nearly coincide (`repairImportedMeshGeometry`). A real hole is
 * left as it is, and welding can open a dense mesh that was closed, so the answer is checked.
 */
function repairedClosedSoup(soup: Float32Array): Float32Array | null {
  const positions = Array.from(soup)
  const repaired = repairImportedMeshGeometry(positions, positions.slice(0, positions.length / 3).map((_, index) => index))
  if (!repaired) return null
  const closed = new Float32Array(repaired.indices.length * 3)
  repaired.indices.forEach((vertex, corner) => {
    for (let axis = 0; axis < 3; axis += 1) closed[corner * 3 + axis] = repaired.positions[vertex * 3 + axis]!
  })
  return isClosedSoup(closed) ? closed : null
}

/**
 * One operand as a closed solid, repaired when the user asked for that object to be.
 *
 * @throws MeshBooleanOpenOperandError for an open one, saying whether the repair would close it.
 */
function closedOperand(soup: Float32Array, index: number, isRepairWanted: boolean): Float32Array {
  if (isClosedSoup(soup)) return soup
  const repaired = repairedClosedSoup(soup)
  if (!repaired || !isRepairWanted) throw new MeshBooleanOpenOperandError(index, repaired !== null)
  return repaired
}

/**
 * An operand has a boundary, so it cannot be booleaned. Carries only the INDEX into the operands as
 * the evaluator received them (`listA` then `listB`) -- naming it is the caller's job, since only
 * the caller knows what the user called that object.
 */
export class MeshBooleanOpenOperandError extends MeshToolDataError {
  constructor(
    readonly operandIndex: number,
    /** Whether Repair mesh would close it: its only fault is corners that nearly meet. */
    readonly isRepairable: boolean
  ) {
    super('That operand is not a closed solid.')
  }
}
