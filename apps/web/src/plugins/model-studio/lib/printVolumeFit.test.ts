import assert from 'node:assert/strict'
import { test } from 'node:test'
import { printableRectangle } from './printVolumeFit'

const rectangle = (minX: number, minY: number, maxX: number, maxY: number) =>
  [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }]
const bed = (maxX: number, maxY: number, zones: Array<[string | null, ReturnType<typeof rectangle>]>) => ({
  bed: { minX: 0, maxX, minY: 0, maxY, maxZ: 250, excludeAreas: zones.map(([label, polygon]) => ({ label, polygon })) }
})
const LEFT = new Set([1])
const RIGHT = new Set([0])

test('an excluded corner leaves the largest rectangle beside it', () => {
  // The X1 and P1 corner.
  assert.deepEqual(printableRectangle(bed(256, 256, [[null, rectangle(0, 0, 18, 28)]]), [new Set()]), { minX: 18, maxX: 256, minY: 0, maxY: 256 })
  assert.deepEqual(printableRectangle(bed(256, 256, []), [new Set()]), { minX: 0, maxX: 256, minY: 0, maxY: 256 })
})

test('on two nozzles a model keeps to what its own nozzles reach, and to both while that is not known', () => {
  const h2d = bed(350, 320, [['Left nozzle only area', rectangle(0, 0, 25, 320)], ['Right nozzle only area', rectangle(325, 0, 350, 320)]])
  const reach = (...demands: Array<ReadonlySet<number>>) => {
    const { minX, maxX } = printableRectangle(h2d, demands)
    return [minX, maxX]
  }
  assert.deepEqual(reach(LEFT), [0, 325])
  assert.deepEqual(reach(RIGHT), [25, 350])
  assert.deepEqual(reach(LEFT, RIGHT), [25, 325])
  assert.deepEqual(reach(new Set()), [25, 325])
})
