/**
 * A plane cut must leave both halves closed wherever the plane falls: through stacked vertices,
 * through or just beside a vertex ring, and at arbitrary offsets on a dense mesh. Closure is judged
 * by `isClosedSoup`, which compares corners bit for bit, as the boolean tools do.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isClosedSoup } from './meshBooleanCore'
import { cutTriangleSoup, type CutAxis } from './meshCut'

/** Expand an indexed mesh into a float32 soup, so shared corners hold identical floats. */
function soupFromIndexed(positions: number[], indices: number[]): Float32Array {
  const rounded = new Float32Array(positions)
  const soup = new Float32Array(indices.length * 3)
  indices.forEach((index, corner) => soup.set(rounded.subarray(index * 3, index * 3 + 3), corner * 3))
  return soup
}

/** A prism over a convex CCW outline, its side walls split at every level in `levels`. */
function prismSoup(outline: Array<[number, number]>, levels: number[]): Float32Array {
  const positions: number[] = []
  const indices: number[] = []
  const n = outline.length
  for (const z of levels) for (const [x, y] of outline) positions.push(x, y, z)
  for (let level = 0; level + 1 < levels.length; level += 1) {
    for (let i = 0; i < n; i += 1) {
      const a = level * n + i, b = level * n + ((i + 1) % n)
      indices.push(a, b, b + n, a, b + n, a + n)
    }
  }
  const top = (levels.length - 1) * n
  for (let i = 1; i + 1 < n; i += 1) {
    indices.push(0, i + 1, i)
    indices.push(top, top + i, top + i + 1)
  }
  return soupFromIndexed(positions, indices)
}

/** A closed UV sphere with single pole vertices and a wrapped seam. */
function sphereSoup(radius: number, rings: number, sectors: number, centre: [number, number, number] = [0, 0, 0]): Float32Array {
  const positions: number[] = [centre[0], centre[1], centre[2] + radius]
  const indices: number[] = []
  for (let ring = 1; ring < rings; ring += 1) {
    const polar = (Math.PI * ring) / rings
    for (let sector = 0; sector < sectors; sector += 1) {
      const turn = (2 * Math.PI * sector) / sectors
      positions.push(
        centre[0] + radius * Math.sin(polar) * Math.cos(turn),
        centre[1] + radius * Math.sin(polar) * Math.sin(turn),
        centre[2] + radius * Math.cos(polar)
      )
    }
  }
  const south = positions.length / 3
  positions.push(centre[0], centre[1], centre[2] - radius)
  const at = (ring: number, sector: number) => 1 + (ring - 1) * sectors + (sector % sectors)
  for (let sector = 0; sector < sectors; sector += 1) {
    indices.push(0, at(1, sector), at(1, sector + 1))
    indices.push(south, at(rings - 1, sector + 1), at(rings - 1, sector))
    for (let ring = 1; ring + 1 < rings; ring += 1) {
      indices.push(at(ring, sector), at(ring + 1, sector), at(ring + 1, sector + 1))
      indices.push(at(ring, sector), at(ring + 1, sector + 1), at(ring, sector + 1))
    }
  }
  return soupFromIndexed(positions, indices)
}

/** A closed torus around the Z axis. */
function torusSoup(major: number, minor: number, around: number, across: number): Float32Array {
  const positions: number[] = []
  const indices: number[] = []
  for (let i = 0; i < around; i += 1) {
    const turn = (2 * Math.PI * i) / around
    for (let j = 0; j < across; j += 1) {
      const tube = (2 * Math.PI * j) / across
      const reach = major + minor * Math.cos(tube)
      positions.push(reach * Math.cos(turn), reach * Math.sin(turn), minor * Math.sin(tube))
    }
  }
  const at = (i: number, j: number) => (i % around) * across + (j % across)
  for (let i = 0; i < around; i += 1) {
    for (let j = 0; j < across; j += 1) {
      indices.push(at(i, j), at(i + 1, j), at(i + 1, j + 1))
      indices.push(at(i, j), at(i + 1, j + 1), at(i, j + 1))
    }
  }
  return soupFromIndexed(positions, indices)
}

/** Signed volume of a soup, measured from its first corner so placement does not cost precision. */
function soupVolume(soup: Float32Array): number {
  let sixVolumes = 0
  for (let t = 0; t < soup.length; t += 9) {
    const at = (offset: number) => soup[t + offset]! - soup[offset % 3]!
    sixVolumes += at(0) * (at(4) * at(8) - at(5) * at(7))
      - at(1) * (at(3) * at(8) - at(5) * at(6))
      + at(2) * (at(3) * at(7) - at(4) * at(6))
  }
  return sixVolumes / 6
}

/** What is wrong with one cut, as text for the failure message; empty when both halves are sound. */
function cutFaults(soup: Float32Array, axis: CutAxis, value: number): string[] {
  const { upper, lower } = cutTriangleSoup(soup, axis, value)
  const faults: string[] = []
  // An empty half is a plane that missed, which is not a fault.
  if (upper.length > 0 && !isClosedSoup(upper)) faults.push(`${axis}=${value}: upper is open`)
  if (lower.length > 0 && !isClosedSoup(lower)) faults.push(`${axis}=${value}: lower is open`)
  const whole = soupVolume(soup)
  const drift = Math.abs(soupVolume(upper) + soupVolume(lower) - whole)
  if (drift > Math.abs(whole) * 1e-4) faults.push(`${axis}=${value}: volume drifts by ${drift}`)
  return faults
}

const AXES: CutAxis[] = ['x', 'y', 'z']

/** Cut `soup` at every offset on every axis and fail with the full list of unsound cuts. */
function assertEveryCutCloses(soup: Float32Array, offsets: number[], axes: CutAxis[] = AXES): void {
  assert.ok(isClosedSoup(soup), 'the fixture itself is closed')
  const faults = axes.flatMap((axis) => offsets.flatMap((value) => cutFaults(soup, axis, value)))
  assert.deepEqual(faults, [])
}

const SQUARE: Array<[number, number]> = [[0, 0], [10, 0], [10, 10], [0, 10]]

test('a cut through two vertices 0.00005 mm apart leaves both halves closed', () => {
  // The pair shares one chaining cell, so the cap used one position where the walls kept two.
  const stacked: Array<[number, number]> = [[0, 0], [10, 0], [10, 10], [5e-5, 10], [0, 10 - 5e-5]]
  // z = 0 passes through the stacked vertices themselves, the rest cross the short wall between them.
  assertEveryCutCloses(prismSoup(stacked, [-5, 0, 5]), [0, 1, -2.5, 2e-5])
})

test('a cut through two close vertices that fall in different chaining cells stays closed', () => {
  const straddling: Array<[number, number]> = [[0, 0], [10, 0], [10, 10], [0.00014, 10], [0, 10 - 0.00002]]
  assertEveryCutCloses(prismSoup(straddling, [-5, 0, 5]), [0, 1, -2.5])
})

test('a vertex ring just above or below the plane does not open the cut face', () => {
  // Up to 0.00001 mm off, the ring counts as on the plane but kept its own height in the walls.
  // Just beyond that it is clipped into chords too short for the cap to chain.
  for (const offset of [1e-6, 5e-6, 1e-5, 2e-5, 5e-5, 1e-3]) {
    assertEveryCutCloses(prismSoup(SQUARE, [-5, offset, 5]), [0], ['z'])
    assertEveryCutCloses(prismSoup(SQUARE, [-5, -offset, 5]), [0], ['z'])
  }
})

test('a sphere cuts closed through its vertex rings, beside them, near its poles and in between', () => {
  const rings = 32
  const sphere = sphereSoup(10, rings, 64)
  const ringHeights: number[] = []
  for (let ring = 1; ring < rings; ring += 1) ringHeights.push(Math.fround(10 * Math.cos((Math.PI * ring) / rings)))
  const beside = ringHeights.filter((_, index) => index % 5 === 0).flatMap((z) => [z + 5e-6, z - 5e-6, z + 2e-5, z - 2e-5])
  const between: number[] = []
  for (let step = -19; step <= 19; step += 1) between.push(step * 0.5 + 0.0137)
  const nearPoles = [10 - 1e-6, 10 - 5e-6, 10 - 2e-5, 10 - 1e-4, 10 - 1e-3, -10 + 2e-5]
  // 2.4137 is an offset the first sweep of this mesh failed at with no vertex ring in sight.
  assertEveryCutCloses(sphere, [...ringHeights, ...beside, ...between, ...nearPoles, 2.4137])
})

test('a sphere placed at plate coordinates cuts closed, where float32 steps are coarser', () => {
  const placed = sphereSoup(10, 32, 64, [128, 128, 10])
  const offsets: number[] = [129.9137, 130.4137]
  for (let step = -9; step <= 9; step += 1) offsets.push(128 + step + 0.0137)
  assertEveryCutCloses(placed, offsets, ['x', 'y'])
  assertEveryCutCloses(placed, [10, 2.5, 17.3137], ['z'])
})

test('a torus cuts closed through its vertex rings and in between', () => {
  const across = 32
  const torus = torusSoup(20, 6, 96, across)
  const tubeHeights: number[] = []
  for (let j = 0; j < across; j += 1) tubeHeights.push(Math.fround(6 * Math.sin((2 * Math.PI * j) / across)))
  const between: number[] = [-19.20438]
  for (let step = -12; step <= 12; step += 1) between.push(step * 2.1 + 0.0137)
  assertEveryCutCloses(torus, [...tubeHeights, ...between])
})
