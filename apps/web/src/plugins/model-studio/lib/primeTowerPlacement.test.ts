import assert from 'node:assert/strict'
import { test } from 'node:test'
import { convexHull } from './convexHull2d'
import { keepTowerOnBed, nextTowerPlacement, towerBesideModels, type TowerBed, type TowerRecord } from './primeTowerPlacement'

const square = (minX: number, minY: number, side: number) => [
  { x: minX, y: minY }, { x: minX + side, y: minY }, { x: minX + side, y: minY + side }, { x: minX, y: minY + side }
]
const bed = (zones: Array<Array<{ x: number; y: number }>> = []): TowerBed => ({
  minX: 0, maxX: 256, minY: 0, maxY: 256, excludeAreas: zones.map((polygon) => ({ polygon }))
})
const size = { width: 30, depth: 30 }
const models = square(108, 108, 40)

test('a convex outline drops inner and edge points and goes counter-clockwise', () => {
  assert.deepEqual(convexHull([...square(0, 0, 4), { x: 2, y: 2 }, { x: 2, y: 0 }]), square(0, 0, 4))
  assert.equal(convexHull([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }]).length < 3, true)
})

test('the tower sits on the side its printer prefers, clear of the models by its brim and a gap', () => {
  const h3c = towerBesideModels(models, size, bed(), 'H3C')!
  assert.ok(h3c.x > 148 || h3c.y + 30 < 108)
  const a1 = towerBesideModels(models, size, bed(), 'A1')!
  assert.ok(a1.x + 30 < 108 || a1.y > 148)

  // Exactly touching the clearance on the side it left by.
  const gapX = h3c.x - 148
  const gapY = 108 - (h3c.y + 30)
  assert.ok(Math.abs(Math.max(gapX, gapY) - 18) < 1e-6)
})

test('a spot off the bed or on a blocked area is refused, so the tower stays where it is', () => {
  assert.equal(towerBesideModels(square(20, 20, 216), size, bed(), 'H3C'), null)
  const free = towerBesideModels(models, size, bed(), 'H3C')!
  assert.equal(towerBesideModels(models, size, bed([square(free.x, free.y, 10)]), 'H3C'), null)
  assert.equal(towerBesideModels([], size, bed(), 'H3C'), null)
})

test('a tower is pulled back onto the bed, then off a blocked area by the shortest push', () => {
  assert.deepEqual(keepTowerOnBed({ x: 100, y: 100 }, size, bed()), { x: 100, y: 100 })
  assert.deepEqual(keepTowerOnBed({ x: 300, y: -40 }, size, bed()), { x: 211, y: 15 })
  const pushed = keepTowerOnBed({ x: 100, y: 100 }, size, bed([square(125, 60, 100)]))
  assert.deepEqual(pushed, { x: 88, y: 100 }, '7 mm clear of the area for the brim')
})

test('a tower with nowhere to go stays on the bed for the warnings to report', () => {
  assert.deepEqual(keepTowerOnBed({ x: 100, y: 100 }, size, bed([square(0, 0, 256)])), { x: 100, y: 100 })
})

test('the tower lands where BambuStudio puts it, farther out for a wider brim', () => {
  const plateful = square(88, 88, 80)
  const spot = (model: string, brim: number) => {
    const corner = towerBesideModels(plateful, { ...size, brim }, bed(), model)
    return corner && [Number(corner.x.toFixed(1)), Number(corner.y.toFixed(1))]
  }
  // From Studio's `compute_optimal_wipe_tower_min` for an 80 mm square in the middle of the bed.
  assert.deepEqual(spot('X1C', 3), [140.6, 186])
  assert.deepEqual(spot('A1', 3), [55.3, 186])
  assert.deepEqual(spot('X1C', 8), [144.4, 196])
})

test('on two nozzles the tower keeps its margin from the area both of them reach', () => {
  const strip = (minX: number, maxX: number) => ({ polygon: [{ x: minX, y: 0 }, { x: maxX, y: 0 }, { x: maxX, y: 320 }, { x: minX, y: 320 }] })
  const h2d: TowerBed = { minX: 0, maxX: 350, minY: 0, maxY: 320, excludeAreas: [strip(0, 25), strip(325, 350)] }
  assert.deepEqual(keepTowerOnBed({ x: 0, y: 100 }, size, h2d), { x: 40, y: 100 })
  assert.deepEqual(keepTowerOnBed({ x: 340, y: 100 }, size, h2d), { x: 280, y: 100 })
  // A bed blocked from side to side leaves no shared area to speak of; the warnings report that.
  const covered: TowerBed = { ...h2d, excludeAreas: [strip(0, 350)] }
  assert.deepEqual(keepTowerOnBed({ x: 100, y: 100 }, size, covered), { x: 100, y: 100 })
})

/** One look at a plate of an A1 whose project states a corner off the back of the bed. */
const look = (previous: TowerRecord | undefined, changes: Partial<Parameters<typeof nextTowerPlacement>[0]> = {}) =>
  nextTowerPlacement({
    previous, isShown: true, materialCount: 2, corner: { x: 165, y: 250 }, size, isMeasured: changes.models !== null, models, bed: bed(),
    printerModel: 'A1', ...changes
  })

test('a tower that first appears goes beside the models', () => {
  const hidden = look(undefined, { isShown: false, materialCount: 1 })
  assert.equal(hidden.corner, null)
  assert.deepEqual(look(hidden.record).corner, towerBesideModels(models, size, bed(), 'A1'))
  // Out of view there is nothing to measure, so it only comes back onto the bed.
  assert.deepEqual(look(hidden.record, { models: null }).corner, { x: 165, y: 211 })
})

test('a tower the project opened with stays put until its size changes', () => {
  const opened = look(undefined)
  assert.equal(opened.corner, null)
  assert.equal(look(opened.record).corner, null)
  assert.deepEqual(look(opened.record, { size: { width: 40, depth: 40 } }).corner, { x: 165, y: 201 })
  assert.equal(look(opened.record, { size: { width: 40, depth: 40 }, corner: { x: 60, y: 60 } }).corner, null)
})

test('looking at another plate does not move its tower', () => {
  const outOfView = look(undefined, { models: null })
  assert.equal(look(outOfView.record, { size: { width: 40, depth: 40 } }).corner, null)
  // A new material changes every tower, seen or not.
  assert.deepEqual(look(outOfView.record, { models: null, materialCount: 3 }).corner, { x: 165, y: 211 })
})

test('a tower that comes back keeps the place it had, as long as that is on the bed', () => {
  const hiddenAgain = look(look(undefined).record, { isShown: false, materialCount: 1 }).record
  assert.equal(look(hiddenAgain, { corner: { x: 60, y: 60 } }).corner, null)
  assert.deepEqual(look(hiddenAgain).corner, { x: 165, y: 211 })
})
