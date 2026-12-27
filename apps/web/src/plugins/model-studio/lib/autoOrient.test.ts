/**
 * Auto-orient against shapes whose answer follows from BambuStudio's scoring by arithmetic, each
 * with the reason. The port was also compared with the engine's own per-candidate log
 * (`--orient 1 --debug 3`); these pin the rules so a change has to argue with a number.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  candidateDownDirections,
  chooseOrientation,
  ORIENT_PARAMS_AREA,
  ORIENT_PARAMS_VOLUME,
  type AutoOrientOptions,
  type OrientCostParameters,
  type Vec3
} from './autoOrient'
import { convexHullMesh } from './autoOrientJob'
import { buildWorldTriangleSoup, weldTriangleSoup } from './autoOrientMesh'
import {
  applyMatrix,
  boxSoup,
  coneSoup,
  joinSoups,
  rodSoup,
  rotationMatrix,
  soupVolume,
  teeSoup,
  transformSoup
} from './autoOrientTestShapes.testkit'

const X: Vec3 = [1, 0, 0]

/** Run the whole choice for a triangle soup. */
function orient(soup: Float32Array, options: AutoOrientOptions = {}) {
  const mesh = weldTriangleSoup(soup)
  const result = chooseOrientation(mesh, convexHullMesh(mesh.vertices), options)
  assert.ok(result)
  return result
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** Assert two unit directions agree to well under a degree. */
function assertDirection(actual: Vec3, expected: Vec3, message: string): void {
  assert.ok(dot(actual, expected) > 0.99999, `${message}: got ${actual.map((value) => value.toFixed(4)).join(', ')}`)
}

test('the test solids are wound outwards', () => {
  // Every expectation below depends on which way faces point, so a builder that winds a face
  // inwards would make a test pass or fail for the wrong reason.
  assert.ok(Math.abs(soupVolume(boxSoup([0, 0, 0], [2, 3, 4])) - 24) < 1e-9)
  assert.ok(Math.abs(soupVolume(teeSoup()) - 6000) < 1e-9)
  assert.ok(soupVolume(rodSoup(1, 60, 32)) > 0)
  assert.ok(Math.abs(soupVolume(coneSoup(10, 20, 64)) - (Math.PI * 100 * 20) / 3) < 5)
})

test('a flat plate standing on its edge is laid on a large face', () => {
  // 40 x 2 x 40: on a 40 x 40 face the bed holds 1600 mm2 (bottom 2400 counting the half-height
  // layer too) for a cost near 20 / 6259 = 0.003. On the 40 x 2 edge it holds 80 mm2 (bottom 120),
  // cost near 20 / 331 = 0.06. Neither pose has an overhang, so bed contact alone decides.
  const result = orient(boxSoup([0, 0, 0], [40, 2, 40]))
  assert.equal(Math.abs(result.up[1]), 1, 'a large face is down')

  const standing = result.candidates[0]!
  assert.ok(Math.abs(standing.bottom - 120) < 1e-3, `on edge the bottom is 80 * 1.5, got ${standing.bottom}`)
  const best = result.candidates.find((candidate) => candidate.up === result.up)!
  assert.ok(Math.abs(best.bottom - 2400) < 1e-2)
  assert.ok(Math.abs(best.bottomHull - 1600) < 1e-2)
  assert.equal(best.overhang, 0)
  assert.ok(Math.abs(best.cost - 20 / (1 + 0.5 * 4 * Math.sqrt(2400) + 2.5 * 2400 + 0.1 * 1600)) < 1e-6)
})

test('a thin tilted rod is always offered its own axis and is laid along its length', () => {
  // A 2 mm round rod 60 long, in 32 strips. Each strip is 11.8 mm2 and each end cap 3.1 mm2, so
  // the caps never reach the ten largest face groups, and tilted like this no fixed direction
  // matches the axis either. Only the principal axes (2.9.1) put "stand on an end" on the list.
  const tilt = rotationMatrix([0.6, 0.8, 0], 0.7)
  const axis = applyMatrix(tilt, [0, 0, 1])
  const soup = transformSoup(rodSoup(1, 60, 32), tilt)
  const mesh = weldTriangleSoup(soup)
  const candidates = candidateDownDirections(mesh, convexHullMesh(mesh.vertices))
  assert.ok(candidates.some((down) => dot(down, axis) > 0.99999), 'one end is a candidate')
  assert.ok(candidates.some((down) => dot(down, axis) < -0.99999), 'the other end is a candidate')

  // Standing on an end holds 3.1 mm2 on the bed: cost near 20 / 17 = 1.15. Lying holds three
  // strips in full and two at half weight, and even with the two strips beside them counted as
  // overhang the cost is about 0.5. So it lies down, with its axis level.
  const result = orient(soup)
  assert.ok(Math.abs(dot(result.up, axis)) < 1e-4, 'the axis is level')
  const onEnd = result.candidates.find((candidate) => Math.abs(dot(candidate.up, axis)) > 0.99999)!
  const chosen = result.candidates.find((candidate) => candidate.up === result.up)!
  assert.ok(onEnd.cost > 1 && onEnd.cost < 1.3, `standing costs about 1.15, got ${onEnd.cost}`)
  assert.ok(chosen.cost < 0.7, `lying costs about 0.5, got ${chosen.cost}`)
})

test('a cone is stood on its base whichever way it starts', () => {
  // The base is the only flat face: 314 mm2 on the bed and nothing overhanging (the side leans
  // 26.6 degrees inwards). Point down it touches the bed at a point, under the 0.1 mm2 minimum,
  // which costs the 100 penalty. On its side one facet touches along a line: far less than the base.
  const cone = coneSoup(10, 20, 64)
  for (const [name, turn] of [
    ['point down', rotationMatrix(X, Math.PI)],
    ['on its side', rotationMatrix(X, Math.PI / 2)],
    ['tilted', rotationMatrix([0.6, 0, 0.8], 2.1)]
  ] as const) {
    const result = orient(transformSoup(cone, turn))
    assertDirection(result.up, applyMatrix(turn, [0, 0, 1]), `${name}: the tip points up`)
  }

  const pointDown = orient(transformSoup(cone, rotationMatrix(X, Math.PI)))
  assert.ok(pointDown.candidates[0]!.cost > 100, 'standing on the tip carries the unstable penalty')
})

test('an upright T is laid on its face, and not flipped onto its bar', () => {
  // Upright, both arms of the bar hang over nothing: 2 x 15 x 10 = 300 mm2 of overhang on a
  // 100 mm2 foot, cost 20 * 31 / 410.5 = 1.51. Flipped onto the bar there is no overhang and
  // 400 mm2 on the bed: 20 / 1590 = 0.0126. Lying on the T-shaped face puts 600 mm2 down with no
  // overhang and a 900 mm2 hull face: 20 / 2400 = 0.0083, the lowest of the three.
  const upright = transformSoup(teeSoup(), rotationMatrix(X, Math.PI / 2))
  const result = orient(upright)
  assert.equal(Math.abs(result.up[1]), 1, 'the T-shaped face is down')

  const standing = result.candidates[0]!
  assert.ok(Math.abs(standing.overhang - 300) < 1e-2, `both arms overhang, got ${standing.overhang}`)
  assert.ok(Math.abs(standing.cost - (20 * 31) / (1 + 2 * Math.sqrt(150) + 375 + 10)) < 1e-4)
  const flipped = result.candidates.find((candidate) => candidate.up[2] === -1)!
  assert.ok(Math.abs(flipped.cost - 20 / (1 + 2 * Math.sqrt(600) + 1500 + 40)) < 1e-5)
  const chosen = result.candidates.find((candidate) => candidate.up === result.up)!
  assert.ok(Math.abs(chosen.cost - 20 / (1 + 2 * Math.sqrt(900) + 2250 + 90)) < 1e-5)
})

test('a steeper support threshold stops counting a 45 degree slope as overhang', () => {
  // The threshold is the process's `support_threshold_angle`, not a constant. A 45 degree
  // underside is overhang at a 50 degree threshold and is not at the default 30.
  const wedge = joinSoups(boxSoup([0, 0, 0], [10, 10, 10]))
  const leaning = transformSoup(wedge, rotationMatrix(X, Math.PI / 4))
  const tilted = (overhangAngle: number) => orient(leaning, { overhangAngle }).candidates[0]!.overhang
  assert.equal(tilted(30), 0)
  assert.ok(Math.abs(tilted(50) - 200) < 1e-2, 'the two faces leaning 45 degrees down')
})

test('an angle bracket lies on one plate, not on the open side between its edges', () => {
  // Two 40 x 40 x 3 plates at a right angle. The largest face of the convex hull is the open
  // diagonal between the two free edges (40 x 52 mm), which is where the previous rule, "largest
  // hull face", put it: balanced on two edges. The scoring measures what actually touches the bed,
  // finds next to nothing there (the unstable penalty), and lays it on a plate instead.
  const bracket = joinSoups(boxSoup([0, 0, 0], [40, 40, 3]), boxSoup([0, 0, 3], [3, 40, 40]))
  const turn = rotationMatrix([0, 1, 0], 0.4)
  const result = orient(transformSoup(bracket, turn))
  const down = [-result.up[0], -result.up[1], -result.up[2]] as const
  const flat = [applyMatrix(turn, [0, 0, -1]), applyMatrix(turn, [-1, 0, 0])]
  assert.ok(flat.some((normal) => dot(normal, down) > 0.99999), 'a plate is flat on the bed')

  const diagonal = applyMatrix(turn, [Math.SQRT1_2, 0, Math.SQRT1_2])
  const onEdges = result.candidates.find((candidate) => dot(candidate.up, diagonal) < -0.9999)
  assert.ok(onEdges, 'the hull diagonal is scored')
  assert.ok(onEdges.cost > 100, 'and is rejected as unstable')
})

test('a pose that scores the same as the best is left alone', () => {
  // Every face of a cube scores the same. Studio's tie rule exists so that pressing the button
  // twice does not flip the object: the current pose wins a tie.
  const cube = orient(boxSoup([0, 0, 0], [10, 10, 10]))
  assert.deepEqual(cube.up, [0, 0, 1])
  assert.equal(cube.yaw, 0)
})

test('the object is turned so its overhang faces the auxiliary fan', () => {
  // A plate with a post, and a 45 degree bracket on the post's +Y side. The plate keeps it
  // upright; the bracket's underside (141 mm2) is the only face in the fan's range. Turning +Y to
  // the left fan at -X is a quarter turn counter-clockwise, and to a right fan a quarter clockwise.
  const bracket = new Float32Array([
    -5, 5, 14, 5, 15, 24, 5, 5, 14,
    -5, 5, 14, -5, 15, 24, 5, 15, 24
  ])
  const model = joinSoups(boxSoup([-20, -20, 0], [20, 20, 4]), boxSoup([-5, -5, 4], [5, 5, 24]), bracket)
  assert.deepEqual(orient(model).up, [0, 0, 1])
  assert.equal(orient(model).yaw, 0, 'no fan, no turn')
  assert.ok(Math.abs(orient(model, { coolingDirection: -1 }).yaw - Math.PI / 2) < 1e-9)
  assert.ok(Math.abs(orient(model, { coolingDirection: 1 }).yaw + Math.PI / 2) < 1e-9)

  // Studio only turns towards the fan in its default mode.
  assert.equal(orient(model, { coolingDirection: -1, optimizeSupportInterfaceArea: false }).yaw, 0)
  // A symmetric model gains nothing from turning.
  assert.equal(orient(coneSoup(10, 20, 64), { coolingDirection: -1 }).yaw, 0)
})

test('a mirrored part is scored with its faces the right way out', () => {
  // A mirror turns every triangle inside out. Unswapped, the T's arms would read as top surfaces
  // and the upright pose would show no overhang at all.
  const upright = transformSoup(teeSoup(), rotationMatrix(X, Math.PI / 2))
  const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const soup = buildWorldTriangleSoup([{ positions: upright, index: null, matrix: mirror }])
  assert.ok(soupVolume(soup) > 0, 'still wound outwards')
  assert.ok(Math.abs(orient(soup).candidates[0]!.overhang - 300) < 1e-2)
})

test('parts are placed by their matrices and welded into shared vertices', () => {
  const index = new Uint16Array([0, 1, 2, 0, 2, 3])
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0])
  const moved = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 10, 0, 5, 1]
  const mesh = weldTriangleSoup(buildWorldTriangleSoup([{ positions, index, matrix: moved }]))
  assert.equal(mesh.vertices.length / 3, 4)
  assert.deepEqual([...mesh.areas], [2, 2])
  assert.deepEqual([...mesh.normals.subarray(0, 3)], [0, 0, 1])
  assert.deepEqual([...mesh.vertices.subarray(0, 3)], [10, 0, 5])

  // A triangle with no area has no normal to score and is dropped.
  const sliver = weldTriangleSoup(new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1]))
  assert.equal(sliver.areas.length, 0)
  assert.equal(chooseOrientation(sliver, sliver), null)
})

/** Read one parameter struct's float members out of `Orient.hpp`. */
function vendoredParameters(header: string, struct: string): Record<string, number> {
  const body = header.slice(header.indexOf(`struct ${struct} {`))
  const values: Record<string, number> = {}
  for (const match of body.slice(0, body.indexOf('};')).matchAll(/float\s+(\w+)\s*=\s*([-\d.e]+)f?\s*;/g)) {
    values[match[1]!] = Number(match[2])
  }
  return values
}

/**
 * The ported tunables are compiled into BambuStudio, so a vendor bump that retunes one would
 * otherwise leave this port scoring with the previous release's numbers and nothing failing.
 * SKIPS when `tmp/bambustudio-src` is absent: it is a developer convenience, not a checked-in
 * dependency (the same arrangement as `flush-volume-calc.test.ts`).
 */
test('the ported parameters still match the vendored BambuStudio source', (t) => {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir) && !(existsSync(join(dir, 'packages')) && existsSync(join(dir, 'apps')))) dir = dirname(dir)
  const headerPath = join(dir, 'tmp/bambustudio-src/src/libslic3r/Orient.hpp')
  if (!existsSync(headerPath)) {
    t.skip('vendored BambuStudio source not present')
    return
  }
  const header = readFileSync(headerPath, 'utf8')
  for (const [struct, ported] of [['OrientParamsArea', ORIENT_PARAMS_AREA], ['OrientParams', ORIENT_PARAMS_VOLUME]] as const) {
    const vendored = vendoredParameters(header, struct)
    for (const key of Object.keys(ported) as Array<keyof OrientCostParameters>) {
      assert.equal(ported[key], vendored[key], `${struct}.${key}`)
    }
  }
})
