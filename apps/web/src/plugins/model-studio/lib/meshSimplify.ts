/**
 * Mesh simplification shared by the preview worker and its main-thread fallback.
 *
 * Geometry only, welded by exact position. Painting is carried over when the result is applied
 * (`paintReproject.ts`): making paint part of vertex identity would disconnect shared edges and stop
 * painted models from simplifying, and redrawing it for every step of a slider would be wasted.
 */
import { analyzeSoupTopology } from './meshTopology'
import { text, withText } from '../../../localization/textError'

export const SIMPLIFY_DETAIL_LEVELS = [
  { value: 'extraHigh', label: 'Extra high', maxError: 1e-3 },
  { value: 'high', label: 'High', maxError: 1e-2 },
  { value: 'medium', label: 'Medium', maxError: 0.1 },
  { value: 'low', label: 'Low', maxError: 0.5 },
  { value: 'extraLow', label: 'Extra low', maxError: 1 }
] as const

export type SimplifyDetailLevel = typeof SIMPLIFY_DETAIL_LEVELS[number]['value']
export type SimplifyMode = 'detail' | 'ratio'

export interface SimplifySettings {
  mode: SimplifyMode
  detail: SimplifyDetailLevel
  /** Percentage of source triangles to remove, matching BambuStudio's decimate ratio. */
  ratio: number
}

export interface SimplifyResult {
  soup: Float32Array
  triangleCount: number
  error: number
}

interface IndexedMesh {
  positions: Float32Array
  indices: Uint32Array
}

const MIN_PRINTABLE_TRIANGLES = 4

/** Whether a soup has no boundary edge, without pulling the boolean engine into this worker. */
function isClosedSoup(soup: Float32Array): boolean {
  const topology = analyzeSoupTopology(soup)
  if (!topology) return false
  for (const count of topology.edgeUses.values()) if (count < 2) return false
  return true
}

/** Convert a reduction percentage to a safe triangle target with BambuStudio reduction semantics. */
export function simplifyTargetTriangleCount(triangleCount: number, ratio: number): number {
  if (triangleCount <= 0) return 0
  const clamped = Math.min(100, Math.max(0, ratio))
  const requested = Math.round(triangleCount * (100 - clamped) / 100)
  return Math.min(triangleCount, Math.max(MIN_PRINTABLE_TRIANGLES, requested))
}

/** Give a soup's triangles shared corners, so that it is one connected surface. */
export function indexTriangleSoup(soup: Float32Array): IndexedMesh {
  if (soup.length % 9 !== 0) throw withText(new Error(), text('editor.simplify.invalid-triangles'))
  const positions: number[] = []
  const indices = new Uint32Array(soup.length / 3)
  const vertexIds = new Map<string, number>()

  for (let corner = 0; corner < soup.length / 3; corner += 1) {
    const offset = corner * 3
    const x = soup[offset]!
    const y = soup[offset + 1]!
    const z = soup[offset + 2]!
    const key = `${Object.is(x, -0) ? 0 : x},${Object.is(y, -0) ? 0 : y},${Object.is(z, -0) ? 0 : z}`
    let vertex = vertexIds.get(key)
    if (vertex === undefined) {
      vertex = positions.length / 3
      positions.push(x, y, z)
      vertexIds.set(key, vertex)
    }
    indices[corner] = vertex
  }

  return { positions: new Float32Array(positions), indices }
}

/** Write an indexed result back out as one corner after another. */
function expandSimplifiedMesh(mesh: IndexedMesh, indices: Uint32Array, error: number): SimplifyResult {
  const soup = new Float32Array(indices.length * 3)
  indices.forEach((vertex, corner) => {
    soup.set(mesh.positions.subarray(vertex * 3, vertex * 3 + 3), corner * 3)
  })
  return { soup, triangleCount: indices.length / 3, error }
}

/** Run meshoptimizer's quadric simplifier with BambuStudio-compatible controls. */
export async function simplifyTriangleSoup(
  soup: Float32Array,
  settings: SimplifySettings
): Promise<SimplifyResult> {
  const { MeshoptSimplifier } = await import('meshoptimizer/simplifier')
  await MeshoptSimplifier.ready
  if (!MeshoptSimplifier.supported) throw withText(new Error(), text('editor.simplify.unsupported-browser'))

  const mesh = indexTriangleSoup(soup)
  const sourceTriangles = mesh.indices.length / 3
  if (sourceTriangles <= MIN_PRINTABLE_TRIANGLES) return expandSimplifiedMesh(mesh, mesh.indices, 0)

  const detail = SIMPLIFY_DETAIL_LEVELS.find((entry) => entry.value === settings.detail)
    ?? SIMPLIFY_DETAIL_LEVELS[2]
  const targetTriangles = settings.mode === 'ratio'
    ? simplifyTargetTriangleCount(sourceTriangles, settings.ratio)
    : MIN_PRINTABLE_TRIANGLES
  const maxError = settings.mode === 'ratio' ? Number.MAX_VALUE : detail.maxError
  const [indices, error] = MeshoptSimplifier.simplify(
    mesh.indices,
    mesh.positions,
    3,
    targetTriangles * 3,
    maxError,
    ['ErrorAbsolute']
  )
  const result = expandSimplifiedMesh(mesh, indices, error)
  if (result.triangleCount < MIN_PRINTABLE_TRIANGLES || (isClosedSoup(soup) && !isClosedSoup(result.soup))) {
    return expandSimplifiedMesh(mesh, mesh.indices, 0)
  }
  return result
}
