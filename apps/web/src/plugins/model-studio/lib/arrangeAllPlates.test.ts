import assert from 'node:assert/strict'
import { test } from 'node:test'
import { arrangePlateItems, footprintCellKey, FOOTPRINT_CELL_MM } from './arrange'
import {
  arrangeAllPlates,
  materialsMayShare,
  packBesideTower,
  type PlateArrangeItem,
  type PlateArrangeRules
} from './arrangeAllPlates'

const BED = { minX: 0, maxX: 100, minY: 0, maxY: 100 }

/** A square footprint of `side` mm with its low corner at (x, y). */
function square(x: number, y: number, side: number): number[] {
  const cells: number[] = []
  for (let cx = x / FOOTPRINT_CELL_MM; cx < (x + side) / FOOTPRINT_CELL_MM; cx += 1) {
    for (let cy = y / FOOTPRINT_CELL_MM; cy < (y + side) / FOOTPRINT_CELL_MM; cy += 1) cells.push(footprintCellKey(cx, cy))
  }
  return cells
}

function item(key: string, home: number, cells: number[], materials?: PlateArrangeItem['materials']): PlateArrangeItem {
  return { key, home, cells, ...(materials ? { materials } : {}) }
}

/** Plates without towers on one plain bed. */
function plainRules(overrides: Partial<PlateArrangeRules> = {}): PlateArrangeRules {
  return {
    spacingMm: 6,
    room: () => ({ bed: BED }),
    hasMovableTower: () => false,
    towerSpot: () => null,
    ...overrides
  }
}

test('one plate comes out exactly as Auto-arrange packs it', () => {
  const footprints = { a: square(0, 0, 30), b: square(60, 60, 20), c: square(40, 0, 10), d: square(0, 70, 24) }
  const items = Object.entries(footprints).map(([key, cells]) => item(key, 1, cells))

  const single = arrangePlateItems(items, { bed: BED, spacingMm: 6 })
  const all = arrangeAllPlates({ plates: [{ id: 1, staying: 0, permanent: true }], items, newPlateIds: [9] }, plainRules())

  assert.deepEqual(new Map([...all.placements].map(([key, placement]) => [key, placement.move])), single.moves)
  assert.deepEqual(all.unplaced, single.unplaced)
  assert.deepEqual(all.opened, [])
  assert.deepEqual(all.emptied, [])
})

test('models move to the first plates, and a plate left empty is given up', () => {
  const items = [item('a', 1, square(0, 0, 20)), item('b', 2, square(0, 0, 20)), item('c', 3, square(0, 0, 20))]
  const plates = [{ id: 1, staying: 0, permanent: true }, { id: 2, staying: 0 }, { id: 3, staying: 1 }]

  const result = arrangeAllPlates({ plates, items, newPlateIds: [] }, plainRules())

  assert.deepEqual([...result.placements.values()].map((placement) => placement.plate), [1, 1, 1])
  // Plate 3 keeps a model that takes no part (an unprintable one), so it is not given up.
  assert.deepEqual(result.emptied, [2])
})

test('what does not fit the existing plates goes onto new ones, only as many as needed', () => {
  // Two 60 mm squares cannot share a 100 mm bed with a gap between them.
  const items = ['a', 'b', 'c'].map((key) => item(key, 1, square(0, 0, 60)))

  const result = arrangeAllPlates({ plates: [{ id: 1, staying: 0, permanent: true }], items, newPlateIds: [7, 8, 9] }, plainRules())

  assert.deepEqual([...result.placements.values()].map((placement) => placement.plate).sort(), [1, 7, 8])
  assert.deepEqual(result.opened, [7, 8])
  assert.deepEqual(result.unplaced, [])
})

test('models standing in each other\'s way on a full plate are spread out rather than left stuck', () => {
  // Three models heaped on one spot: none can be placed while the other two still stand there.
  const items = ['a', 'b', 'c'].map((key) => item(key, 1, square(40, 40, 20)))
  const result = arrangeAllPlates({ plates: [{ id: 1, staying: 0, permanent: true }], items, newPlateIds: [9] }, plainRules())
  assert.deepEqual([...result.placements.values()].map((placement) => placement.plate), [1, 1, 1])
  assert.deepEqual(result.unplaced, [])
})

test('a model too big for any plate stays where it is, opens no plate and is never covered', () => {
  const huge = item('huge', 1, square(0, 0, 120))
  const small = item('small', 2, square(0, 0, 20))

  const result = arrangeAllPlates(
    { plates: [{ id: 1, staying: 0, permanent: true }, { id: 2, staying: 0 }], items: [huge, small], newPlateIds: [9] },
    plainRules()
  )

  assert.deepEqual(result.unplaced, ['huge'])
  assert.deepEqual(result.opened, [])
  // The huge model still covers plate 1, so the small one keeps to plate 2 and plate 2 is kept.
  assert.equal(result.placements.get('small')?.plate, 2)
  assert.deepEqual(result.emptied, [])
})

test('no more plates are opened than there are identities for', () => {
  const items = ['a', 'b', 'c'].map((key) => item(key, 1, square(0, 0, 60)))
  const result = arrangeAllPlates({ plates: [{ id: 1, staying: 0, permanent: true }], items, newPlateIds: [7] }, plainRules())
  assert.deepEqual(result.opened, [7])
  // With too few plates to go round, a model only leaves its spot for another one, so the two left
  // over still stand on plate 1 and nothing was placed onto it.
  assert.deepEqual([...result.placements.values()].map((placement) => placement.plate), [7])
  assert.equal(result.unplaced.length, 2)
})

test('the first plate is kept even when nothing ends up on it', () => {
  const result = arrangeAllPlates(
    { plates: [{ id: 1, staying: 0, permanent: true }, { id: 2, staying: 0 }], items: [], newPlateIds: [] },
    plainRules()
  )
  assert.deepEqual(result.emptied, [2])
})

test('high- and low-temperature filaments never share a plate, and a plate takes one TPU', () => {
  const pla = [{ id: 1, type: 'PLA' }]
  const abs = [{ id: 2, type: 'ABS' }]
  assert.equal(materialsMayShare([pla], abs), false)
  assert.equal(materialsMayShare([pla], [{ id: 3, type: 'PETG' }]), true)
  assert.equal(materialsMayShare([pla], [{ id: 4, type: 'PP' }]), true, 'a type in neither list goes with both')
  assert.equal(materialsMayShare([[...pla, ...abs]], abs), true, 'a model mixing both classes goes with either, as in Studio')
  assert.equal(materialsMayShare([[{ id: 5, type: 'PLA-BASIC' }]], abs), false, 'a grade counts as its material')
  assert.equal(materialsMayShare([[{ id: 5, type: 'PLA-S' }]], abs), false, 'and so does a support material')
  assert.equal(materialsMayShare([[{ id: 5, type: 'TPU' }]], [{ id: 6, type: 'TPU' }]), false)
  assert.equal(materialsMayShare([[{ id: 5, type: 'TPU' }]], [{ id: 5, type: 'TPU' }]), true)

  const items = [item('pla', 1, square(0, 0, 30), pla), item('abs', 1, square(40, 40, 20), abs)]
  const result = arrangeAllPlates({ plates: [{ id: 1, staying: 0, permanent: true }], items, newPlateIds: [9] }, plainRules())
  assert.equal(result.placements.get('pla')?.plate, 1)
  assert.equal(result.placements.get('abs')?.plate, 9)
})

test('a tower moves beside the models when there is room, and is packed around when there is not', () => {
  const rooms: boolean[] = []
  const rules = plainRules({
    hasMovableTower: () => true,
    room: (_plate, _items, towerStays) => { rooms.push(towerStays); return { bed: BED } }
  })
  const items = [item('a', 1, square(0, 0, 20))]
  const input = { plates: [{ id: 1, staying: 0, permanent: true }], items, newPlateIds: [] }

  const beside = arrangeAllPlates(input, { ...rules, towerSpot: () => ({ x: 70, y: 70 }) })
  assert.deepEqual(beside.towers.get(1), { x: 70, y: 70 })
  assert.ok(rooms.includes(false) && !rooms.includes(true), 'never packed around the tower')

  rooms.length = 0
  const around = arrangeAllPlates(input, { ...rules, towerSpot: () => null })
  assert.equal(around.towers.size, 0)
  assert.equal(rooms.at(-1), true, 'packed again with the tower holding its place')
})

test('a tower holds its place on a plate that cannot take everything offered', () => {
  const spots: number[] = []
  const rules = plainRules({ hasMovableTower: () => true, towerSpot: (plateId) => { spots.push(plateId); return { x: 70, y: 70 } } })
  const items = ['a', 'b'].map((key) => item(key, 1, square(0, 0, 60)))

  const result = arrangeAllPlates({ plates: [{ id: 1, staying: 0, permanent: true }], items, newPlateIds: [9] }, rules)

  assert.deepEqual([...result.towers.keys()], [9], 'only the plate that took all that was left')
  assert.deepEqual(spots, [9])
})

test('packBesideTower packs once around a tower that cannot move', () => {
  const attempts: boolean[] = []
  const { packing, towerCorner } = packBesideTower(false, (towerStays) => { attempts.push(towerStays); return 'packed' }, () => ({ x: 1, y: 1 }))
  assert.deepEqual([packing, towerCorner, attempts], ['packed', null, [true]])
})

test('turned footprints are measured once however many plates a model is offered to', () => {
  let measured = 0
  const long: PlateArrangeItem = { ...item('long', 1, square(0, 0, 120)), turned: () => { measured += 1; return [] } }
  arrangeAllPlates({ plates: [{ id: 1, staying: 0 }, { id: 2, staying: 0 }], items: [long], newPlateIds: [9] }, plainRules())
  assert.equal(measured, 1)
})

test('a model only joins a plate whose models it goes with, those still standing there included', () => {
  // The new plates have run out, so every model keeps its place until it has another. The ABS model
  // is too large for the bed and stays on plate 1, with room beside it.
  const pla = [{ id: 1, type: 'PLA' }]
  const abs = [{ id: 2, type: 'ABS' }]
  const items = [
    item('huge', 1, square(0, 0, 40).concat(square(0, 40, 40), square(0, 80, 40)), abs),
    item('resident', 1, square(60, 0, 20), pla),
    ...Array.from({ length: 4 }, (_, index) => item(`big${index}`, 2, square(0, 0, 80), pla)),
    item('visitor', 2, square(0, 0, 10), pla)
  ]
  const result = arrangeAllPlates(
    { plates: [{ id: 1, staying: 0, permanent: true }, { id: 2, staying: 0 }], items, newPlateIds: [7] },
    plainRules()
  )
  assert.ok(result.unplaced.includes('huge'))
  assert.notEqual(result.placements.get('visitor')?.plate, 1, 'PLA does not join the ABS model')
  assert.equal(result.placements.get('resident')?.plate, 1, 'a model that shares the plate already may still be moved on it')
})

test('models that take no part hold their place, for the others and for the prime tower', () => {
  // The one that stays covers the whole middle, where the first model would go.
  const off = square(30, 30, 40)
  const huge = item('huge', 1, square(0, 0, 120))
  const standingAtTower: string[][] = []
  const rules = plainRules({
    hasMovableTower: () => true,
    towerSpot: (_plateId, _placed, standing) => { standingAtTower.push(standing.map((entry) => entry.key)); return null }
  })
  const plates = [{ id: 1, staying: 1, stayingCells: [off], permanent: true }]

  const alone = arrangeAllPlates({ plates, items: [item('a', 1, square(0, 0, 20))], newPlateIds: [] }, rules)
  const { move } = alone.placements.get('a')!
  const covered = new Set(square(move.dx, move.dy, 20))
  assert.ok(!off.some((cell) => covered.has(cell)), `put on it, at ${move.dx},${move.dy}`)
  assert.deepEqual(alone.unplaced, [], 'one that takes no part is not reported as left over')

  standingAtTower.length = 0
  arrangeAllPlates({ plates: [{ id: 1, staying: 0, permanent: true }], items: [huge, item('a', 1, square(0, 0, 20))], newPlateIds: [9] }, plainRules({
    ...rules, room: () => ({ bed: { minX: 0, maxX: 300, minY: 0, maxY: 100 } })
  }))
  assert.deepEqual(standingAtTower.at(-1), ['huge'], 'the tower is told what holds its place')
})
